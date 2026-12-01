-- Auto-send reports that sit in Dispatch "All Approved" for 30 minutes.
-- Only registrations whose every active test is approved or already dispatched,
-- with at least one still approved, and whose latest still-approved test was
-- approved between 30 minutes and 8 hours ago. Older unsent bills stay for staff
-- so this does not blast a historical backlog on deploy.

CREATE TABLE IF NOT EXISTS public.dispatch_send_lock (
  registration_id uuid PRIMARY KEY REFERENCES public.patient_registrations(id) ON DELETE CASCADE,
  ready_since timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  locked_at timestamptz NOT NULL DEFAULT now(),
  locked_by text
);

ALTER TABLE public.dispatch_send_lock ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS anon_all_dispatch_send_lock ON public.dispatch_send_lock;
CREATE POLICY anon_all_dispatch_send_lock ON public.dispatch_send_lock
  FOR ALL TO anon USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS staff_all_dispatch_send_lock ON public.dispatch_send_lock;
CREATE POLICY staff_all_dispatch_send_lock ON public.dispatch_send_lock
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_all_dispatch_send_lock ON public.dispatch_send_lock;
CREATE POLICY service_all_dispatch_send_lock ON public.dispatch_send_lock
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.lims_dispatch_notify (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lims_dispatch_notify_created
  ON public.lims_dispatch_notify (created_at DESC);

ALTER TABLE public.lims_dispatch_notify ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS anon_all_lims_dispatch_notify ON public.lims_dispatch_notify;
CREATE POLICY anon_all_lims_dispatch_notify ON public.lims_dispatch_notify
  FOR ALL TO anon USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS staff_all_lims_dispatch_notify ON public.lims_dispatch_notify;
CREATE POLICY staff_all_lims_dispatch_notify ON public.lims_dispatch_notify
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_all_lims_dispatch_notify ON public.lims_dispatch_notify;
CREATE POLICY service_all_lims_dispatch_notify ON public.lims_dispatch_notify
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.lims_dispatch_notify;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.lims_auto_dispatch_due()
RETURNS TABLE (
  registration_id uuid,
  ready_since timestamptz,
  mobile_number text,
  patient_name text,
  title text,
  gender text,
  invoice_number text,
  due_amount numeric,
  pickup_point_id uuid,
  visit_type text,
  created_at timestamptz,
  hv_charge_only boolean,
  approved_test_ids uuid[],
  reportable_test_ids uuid[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_ready timestamptz;
  v_approved uuid[];
  v_reportable uuid[];
  v_count int := 0;
BEGIN
  DELETE FROM public.lims_dispatch_notify
  WHERE lims_dispatch_notify.created_at < now() - interval '2 days';

  FOR v_id IN
    SELECT x
    FROM unnest(public.lims_dispatch_filter_ids(
      'all_approved',
      NULL,
      now() - interval '21 days',
      NULL
    )) AS x
  LOOP
    EXIT WHEN v_count >= 15;

    SELECT COALESCE(array_agg(DISTINCT tid), ARRAY[]::uuid[])
    INTO v_approved
    FROM unnest(public.lims_reg_dispatch_leaf_test_ids(v_id)) AS tid
    WHERE public.lims_reg_test_is_approved_ready(v_id, tid);

    IF cardinality(v_approved) = 0 THEN
      CONTINUE;
    END IF;

    SELECT MAX(ts)
    INTO v_ready
    FROM (
      SELECT COALESCE(r.approved_at, r.updated_at) AS ts
      FROM public.patient_results r
      WHERE r.registration_id = v_id
        AND r.test_id = ANY (v_approved)
        AND r.status = 'approved'
      UNION ALL
      SELECT COALESCE(s.updated_at, s.created_at) AS ts
      FROM public.outsourced_test_snips s
      WHERE s.registration_id = v_id
        AND s.test_id = ANY (v_approved)
        AND s.outsource_status = 'approved'
    ) stamps;

    IF v_ready IS NULL THEN
      CONTINUE;
    END IF;
    IF v_ready > now() - interval '30 minutes' THEN
      CONTINUE;
    END IF;
    IF v_ready < now() - interval '8 hours' THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(array_agg(DISTINCT tid), ARRAY[]::uuid[])
    INTO v_reportable
    FROM unnest(public.lims_reg_dispatch_leaf_test_ids(v_id)) AS tid
    WHERE public.lims_reg_test_is_approved_ready(v_id, tid)
       OR public.lims_reg_test_is_dispatched(v_id, tid);

    registration_id := v_id;
    ready_since := v_ready;
    approved_test_ids := v_approved;
    reportable_test_ids := v_reportable;
    SELECT
      pr.mobile_number,
      pr.patient_name,
      pr.title,
      pr.gender,
      pr.invoice_number,
      pr.due_amount,
      pr.pickup_point_id,
      pr.visit_type,
      pr.created_at,
      COALESCE(pr.hv_charge_only, false)
    INTO
      mobile_number,
      patient_name,
      title,
      gender,
      invoice_number,
      due_amount,
      pickup_point_id,
      visit_type,
      created_at,
      hv_charge_only
    FROM public.patient_registrations pr
    WHERE pr.id = v_id;

    v_count := v_count + 1;
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.lims_claim_dispatch_send(
  p_registration_id uuid,
  p_ready_since timestamptz,
  p_actor text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.dispatch_send_lock (registration_id, ready_since, status, locked_at, locked_by)
  VALUES (p_registration_id, p_ready_since, 'sending', now(), left(COALESCE(p_actor, ''), 80))
  ON CONFLICT (registration_id) DO UPDATE
    SET ready_since = EXCLUDED.ready_since,
        status = 'sending',
        locked_at = now(),
        locked_by = EXCLUDED.locked_by
    WHERE public.dispatch_send_lock.status = 'failed'
       OR public.dispatch_send_lock.ready_since IS DISTINCT FROM EXCLUDED.ready_since
       OR (
         public.dispatch_send_lock.status = 'sending'
         AND public.dispatch_send_lock.locked_at < now() - interval '20 minutes'
       )
  RETURNING registration_id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.lims_finish_dispatch_send(
  p_registration_id uuid,
  p_ok boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.dispatch_send_lock
  SET status = CASE WHEN p_ok THEN 'sent' ELSE 'failed' END,
      locked_at = now()
  WHERE registration_id = p_registration_id;
END;
$$;

REVOKE ALL ON FUNCTION public.lims_auto_dispatch_due() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lims_claim_dispatch_send(uuid, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lims_finish_dispatch_send(uuid, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.lims_auto_dispatch_due() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lims_claim_dispatch_send(uuid, timestamptz, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lims_finish_dispatch_send(uuid, boolean) TO anon, authenticated, service_role;
