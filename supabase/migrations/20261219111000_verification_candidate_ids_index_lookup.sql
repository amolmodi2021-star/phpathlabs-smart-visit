-- Speed up Result Verification queue membership without changing which
-- registration IDs appear. The previous anti-join used
-- parameter_id IS NOT DISTINCT FROM, so Postgres could not use the
-- (registration_id, test_id, parameter_id) unique index and rechecked
-- sibling parameters on every entered row.
--
-- Equality is equivalent here: a verification candidate must already match
-- test_parameters with parameter_id = ..., and live data has no NULL
-- parameter_id rows. Show older pending, cancelled-bill exclusion, Dr. CBC
-- hold, and outsourced snip rules are unchanged.

CREATE INDEX IF NOT EXISTS idx_patient_results_verification_done
  ON public.patient_results (registration_id, test_id, parameter_id)
  WHERE status IN ('approved', 'dispatched');

CREATE INDEX IF NOT EXISTS idx_patient_results_verification_entered
  ON public.patient_results (registration_id, test_id, parameter_id)
  WHERE status IN ('entered', 'results_entered');

CREATE OR REPLACE FUNCTION public.lims_verification_candidate_ids(
  p_include_older boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(array_agg(DISTINCT registration_id), ARRAY[]::uuid[])
  FROM (
    SELECT pr.registration_id
    FROM public.patient_results pr
    JOIN public.patient_registrations preg ON preg.id = pr.registration_id
    JOIN public.test_parameters tp
      ON tp.test_id = pr.test_id
     AND tp.parameter_id = pr.parameter_id
     AND COALESCE(tp.is_subheader, false) = false
    WHERE pr.status IN ('entered', 'results_entered')
      AND COALESCE(preg.bill_cancelled, false) = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.patient_results done
        WHERE done.registration_id = pr.registration_id
          AND done.test_id = pr.test_id
          AND done.parameter_id = pr.parameter_id
          AND done.status IN ('approved', 'dispatched')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.cbc_smear_reviews r
        WHERE r.registration_id = pr.registration_id
          AND r.test_id = pr.test_id
          AND r.status IN ('sent_to_doctor', 'doctor_saved')
      )
      AND (
        p_include_older
        OR preg.created_at >= public.lims_queue_cutoff_30d()
        OR COALESCE(pr.entered_at, pr.updated_at, pr.created_at) >= public.lims_queue_cutoff_30d()
      )
    UNION
    SELECT os.registration_id
    FROM public.outsourced_test_snips os
    JOIN public.patient_registrations preg ON preg.id = os.registration_id
    WHERE os.outsource_status IN ('results_entered', 'entered')
      AND COALESCE(preg.bill_cancelled, false) = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.patient_results pr
        WHERE pr.registration_id = os.registration_id
          AND pr.test_id = os.test_id
          AND pr.status IN ('verified', 'approved', 'dispatched')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.outsourced_test_snips done
        WHERE done.registration_id = os.registration_id
          AND done.test_id = os.test_id
          AND done.outsource_status IN ('approved', 'dispatched')
      )
      AND (
        p_include_older
        OR preg.created_at >= public.lims_queue_cutoff_30d()
        OR COALESCE(os.entered_at, os.updated_at, os.sent_at) >= public.lims_queue_cutoff_30d()
      )
  ) s
  WHERE registration_id IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.lims_verification_machine_candidate_ids(
  p_instrument text DEFAULT NULL,
  p_include_older boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH machine_tests AS (
    SELECT t.id::text AS test_id
    FROM public.tests t
    WHERE CASE
      WHEN NULLIF(trim(COALESCE(p_instrument, '')), '') IS NULL THEN
        NULLIF(trim(COALESCE(t.instrument_name, '')), '') IS NULL
      ELSE
        trim(COALESCE(t.instrument_name, '')) = trim(p_instrument)
    END
  )
  SELECT COALESCE(array_agg(DISTINCT registration_id), ARRAY[]::uuid[])
  FROM (
    SELECT pr.registration_id
    FROM public.patient_results pr
    JOIN public.patient_registrations preg ON preg.id = pr.registration_id
    JOIN machine_tests mt ON mt.test_id = pr.test_id::text
    JOIN public.test_parameters tp
      ON tp.test_id = pr.test_id
     AND tp.parameter_id = pr.parameter_id
     AND COALESCE(tp.is_subheader, false) = false
    WHERE pr.status IN ('entered', 'results_entered')
      AND COALESCE(preg.bill_cancelled, false) = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.patient_results done
        WHERE done.registration_id = pr.registration_id
          AND done.test_id = pr.test_id
          AND done.parameter_id = pr.parameter_id
          AND done.status IN ('approved', 'dispatched')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.cbc_smear_reviews r
        WHERE r.registration_id = pr.registration_id
          AND r.test_id = pr.test_id
          AND r.status IN ('sent_to_doctor', 'doctor_saved')
      )
      AND (
        p_include_older
        OR preg.created_at >= public.lims_queue_cutoff_30d()
        OR COALESCE(pr.entered_at, pr.updated_at, pr.created_at) >= public.lims_queue_cutoff_30d()
      )
    UNION
    SELECT os.registration_id
    FROM public.outsourced_test_snips os
    JOIN public.patient_registrations preg ON preg.id = os.registration_id
    JOIN machine_tests mt ON mt.test_id = os.test_id::text
    WHERE os.outsource_status IN ('results_entered', 'entered')
      AND COALESCE(preg.bill_cancelled, false) = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.patient_results pr
        WHERE pr.registration_id = os.registration_id
          AND pr.test_id = os.test_id
          AND pr.status IN ('verified', 'approved', 'dispatched')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.outsourced_test_snips done
        WHERE done.registration_id = os.registration_id
          AND done.test_id = os.test_id
          AND done.outsource_status IN ('approved', 'dispatched')
      )
      AND (
        p_include_older
        OR preg.created_at >= public.lims_queue_cutoff_30d()
        OR COALESCE(os.entered_at, os.updated_at, os.sent_at) >= public.lims_queue_cutoff_30d()
      )
  ) s
  WHERE registration_id IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.lims_verification_candidate_ids(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_verification_candidate_ids(boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.lims_verification_machine_candidate_ids(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_verification_machine_candidate_ids(text, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.lims_verification_candidate_ids(boolean) IS
  'Verification queue registration IDs. Uses indexed parameter equality; result set matches the previous IS NOT DISTINCT FROM form.';

COMMENT ON FUNCTION public.lims_verification_machine_candidate_ids(text, boolean) IS
  'Verification Machine Wise: registration IDs with pending entered results/snips for the given instrument (NULL/blank = Others).';
