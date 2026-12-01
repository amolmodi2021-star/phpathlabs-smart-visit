-- Drop the 8-hour ceiling. An All Approved report still waits 30 minutes, then sends
-- once, however long staff have left it. Registrations older than 21 days stay out
-- so a deploy cannot message years of history. One browser scan at a time.

ALTER TABLE public.lims_dispatch_notify
  ADD COLUMN IF NOT EXISTS fully_sent boolean NOT NULL DEFAULT false;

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
  -- Several signed-in screens call this every minute. Only one of them scans.
  IF NOT pg_try_advisory_xact_lock(hashtext('lims_auto_dispatch_due')) THEN
    RETURN;
  END IF;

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

    IF v_ready IS NULL OR v_ready > now() - interval '30 minutes' THEN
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
