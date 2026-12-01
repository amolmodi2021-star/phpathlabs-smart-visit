-- A second screen must not send a report that is already dispatched or still being sent.
-- The lock stays "sending" until this screen finishes. A later approval can claim again.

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
  v_unsent boolean;
BEGIN
  SELECT
    EXISTS (
      SELECT 1
      FROM public.patient_results r
      WHERE r.registration_id = p_registration_id
        AND r.status = 'approved'
    )
    OR EXISTS (
      SELECT 1
      FROM public.outsourced_test_snips s
      WHERE s.registration_id = p_registration_id
        AND s.outsource_status = 'approved'
    )
  INTO v_unsent;

  IF NOT v_unsent THEN
    RETURN false;
  END IF;

  INSERT INTO public.dispatch_send_lock (registration_id, ready_since, status, locked_at, locked_by)
  VALUES (p_registration_id, p_ready_since, 'sending', now(), left(COALESCE(p_actor, ''), 80))
  ON CONFLICT (registration_id) DO UPDATE
    SET ready_since = EXCLUDED.ready_since,
        status = 'sending',
        locked_at = now(),
        locked_by = EXCLUDED.locked_by
    WHERE public.dispatch_send_lock.status = 'failed'
       OR public.dispatch_send_lock.status = 'sent'
       OR (
         public.dispatch_send_lock.status = 'sending'
         AND public.dispatch_send_lock.locked_at < now() - interval '20 minutes'
       )
  RETURNING registration_id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$$;
