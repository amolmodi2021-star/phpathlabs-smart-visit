-- Speed up Results Entry and Machine Wise queue membership without changing
-- which registration IDs appear. The previous functions scanned every accepted
-- tube, every cancelled-test JSON row, and DISTINCT covered parameters from
-- the whole patient_results table, then applied the 30-day window last.
--
-- This rewrite starts from accepted tubes, applies the same 30-day window
-- unless Show older pending is on, and looks up covered parameters, outsourced
-- snips, and cancelled tests only for those candidate registrations. Coverage
-- rules stay the same: non-subheader, non-calculated parameters, tests with no
-- enterable parameters, tracked outsourced snips, cancelled tests, and
-- cancelled bills.

CREATE OR REPLACE FUNCTION public.lims_results_entry_candidate_ids(
  p_include_older boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET plan_cache_mode = force_custom_plan
AS $$
  WITH accepted_tubes AS (
    SELECT
      st.registration_id,
      st.test_ids,
      st.accepted_at,
      st.created_at AS tube_created_at
    FROM public.sample_tubes st
    JOIN public.patient_registrations preg ON preg.id = st.registration_id
    WHERE st.status = 'accepted'
      AND COALESCE(preg.bill_cancelled, false) = false
      AND (
        p_include_older
        OR preg.created_at >= public.lims_queue_cutoff_30d()
        OR COALESCE(st.accepted_at, st.created_at) >= public.lims_queue_cutoff_30d()
      )
  ),
  accepted AS (
    SELECT
      t.registration_id,
      jsonb_array_elements_text(COALESCE(t.test_ids, '[]'::jsonb)) AS test_id,
      t.accepted_at,
      t.tube_created_at
    FROM accepted_tubes t
  ),
  cancelled AS (
    SELECT
      pr.id AS registration_id,
      COALESCE(x.elem->>'test_id', x.elem->>'id') AS test_id
    FROM public.patient_registrations pr
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pr.cancelled_tests, '[]'::jsonb)) AS x(elem)
    WHERE pr.id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted))
  ),
  test_params AS (
    SELECT DISTINCT
      a.registration_id,
      a.test_id,
      tp.parameter_id,
      a.accepted_at,
      a.tube_created_at
    FROM accepted a
    JOIN public.test_parameters tp
      ON tp.test_id::text = a.test_id
    JOIN public.report_test_parameters rtp
      ON rtp.id = tp.parameter_id
    WHERE COALESCE(tp.is_subheader, false) = false
      AND COALESCE(rtp.is_calculated, false) = false
      AND tp.parameter_id IS NOT NULL
  ),
  covered_params AS (
    SELECT DISTINCT
      pr.registration_id,
      pr.parameter_id
    FROM public.patient_results pr
    WHERE pr.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted))
      AND pr.status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
  ),
  tracked_snips AS (
    SELECT DISTINCT os.registration_id, os.test_id::text AS test_id
    FROM public.outsourced_test_snips os
    WHERE os.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted))
      AND os.outsource_status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
  ),
  uncovered AS (
    SELECT DISTINCT tp.registration_id, tp.test_id, tp.accepted_at, tp.tube_created_at
    FROM test_params tp
    LEFT JOIN covered_params cp
      ON cp.registration_id = tp.registration_id
     AND cp.parameter_id = tp.parameter_id
    LEFT JOIN tracked_snips ts
      ON ts.registration_id = tp.registration_id
     AND ts.test_id = tp.test_id
    WHERE ts.test_id IS NULL
      AND cp.parameter_id IS NULL
  ),
  accepted_no_params AS (
    SELECT DISTINCT a.registration_id, a.test_id, a.accepted_at, a.tube_created_at
    FROM accepted a
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.test_parameters tp
      JOIN public.report_test_parameters rtp ON rtp.id = tp.parameter_id
      WHERE tp.test_id::text = a.test_id
        AND COALESCE(tp.is_subheader, false) = false
        AND COALESCE(rtp.is_calculated, false) = false
        AND tp.parameter_id IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1
      FROM tracked_snips ts
      WHERE ts.registration_id = a.registration_id
        AND ts.test_id = a.test_id
    )
  )
  SELECT COALESCE(array_agg(DISTINCT x.registration_id), ARRAY[]::uuid[])
  FROM (
    SELECT u.registration_id, u.test_id, u.accepted_at, u.tube_created_at FROM uncovered u
    UNION
    SELECT a.registration_id, a.test_id, a.accepted_at, a.tube_created_at FROM accepted_no_params a
  ) x
  LEFT JOIN cancelled c
    ON c.registration_id = x.registration_id
   AND c.test_id = x.test_id
  WHERE c.test_id IS NULL
    AND x.test_id IS NOT NULL
    AND x.test_id <> '';
$$;

CREATE OR REPLACE FUNCTION public.lims_results_entry_machine_candidate_ids(
  p_instrument text DEFAULT NULL,
  p_include_older boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET plan_cache_mode = force_custom_plan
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
  ),
  accepted_tubes AS (
    SELECT
      st.registration_id,
      st.test_ids,
      st.accepted_at,
      st.created_at AS tube_created_at
    FROM public.sample_tubes st
    JOIN public.patient_registrations preg ON preg.id = st.registration_id
    WHERE st.status = 'accepted'
      AND COALESCE(preg.bill_cancelled, false) = false
      AND (
        p_include_older
        OR preg.created_at >= public.lims_queue_cutoff_30d()
        OR COALESCE(st.accepted_at, st.created_at) >= public.lims_queue_cutoff_30d()
      )
  ),
  accepted AS (
    SELECT
      t.registration_id,
      jsonb_array_elements_text(COALESCE(t.test_ids, '[]'::jsonb)) AS test_id,
      t.accepted_at,
      t.tube_created_at
    FROM accepted_tubes t
  ),
  accepted_machine AS (
    SELECT a.registration_id, a.test_id, a.accepted_at, a.tube_created_at
    FROM accepted a
    JOIN machine_tests mt ON mt.test_id = a.test_id
  ),
  cancelled AS (
    SELECT
      pr.id AS registration_id,
      COALESCE(x.elem->>'test_id', x.elem->>'id') AS test_id
    FROM public.patient_registrations pr
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pr.cancelled_tests, '[]'::jsonb)) AS x(elem)
    WHERE pr.id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted_machine))
  ),
  test_params AS (
    SELECT DISTINCT
      a.registration_id,
      a.test_id,
      tp.parameter_id,
      a.accepted_at,
      a.tube_created_at
    FROM accepted_machine a
    JOIN public.test_parameters tp
      ON tp.test_id::text = a.test_id
    JOIN public.report_test_parameters rtp
      ON rtp.id = tp.parameter_id
    WHERE COALESCE(tp.is_subheader, false) = false
      AND COALESCE(rtp.is_calculated, false) = false
      AND tp.parameter_id IS NOT NULL
  ),
  covered_params AS (
    SELECT DISTINCT
      pr.registration_id,
      pr.parameter_id
    FROM public.patient_results pr
    WHERE pr.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted_machine))
      AND pr.status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
  ),
  tracked_snips AS (
    SELECT DISTINCT os.registration_id, os.test_id::text AS test_id
    FROM public.outsourced_test_snips os
    WHERE os.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted_machine))
      AND os.outsource_status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
  ),
  uncovered AS (
    SELECT DISTINCT tp.registration_id, tp.test_id, tp.accepted_at, tp.tube_created_at
    FROM test_params tp
    LEFT JOIN covered_params cp
      ON cp.registration_id = tp.registration_id
     AND cp.parameter_id = tp.parameter_id
    LEFT JOIN tracked_snips ts
      ON ts.registration_id = tp.registration_id
     AND ts.test_id = tp.test_id
    WHERE ts.test_id IS NULL
      AND cp.parameter_id IS NULL
  ),
  accepted_no_params AS (
    SELECT DISTINCT a.registration_id, a.test_id, a.accepted_at, a.tube_created_at
    FROM accepted_machine a
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.test_parameters tp
      JOIN public.report_test_parameters rtp ON rtp.id = tp.parameter_id
      WHERE tp.test_id::text = a.test_id
        AND COALESCE(tp.is_subheader, false) = false
        AND COALESCE(rtp.is_calculated, false) = false
        AND tp.parameter_id IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1
      FROM tracked_snips ts
      WHERE ts.registration_id = a.registration_id
        AND ts.test_id = a.test_id
    )
  )
  SELECT COALESCE(array_agg(DISTINCT x.registration_id), ARRAY[]::uuid[])
  FROM (
    SELECT u.registration_id, u.test_id, u.accepted_at, u.tube_created_at FROM uncovered u
    UNION
    SELECT a.registration_id, a.test_id, a.accepted_at, a.tube_created_at FROM accepted_no_params a
  ) x
  LEFT JOIN cancelled c
    ON c.registration_id = x.registration_id
   AND c.test_id = x.test_id
  WHERE c.test_id IS NULL
    AND x.test_id IS NOT NULL
    AND x.test_id <> '';
$$;

REVOKE ALL ON FUNCTION public.lims_results_entry_candidate_ids(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lims_results_entry_machine_candidate_ids(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_results_entry_candidate_ids(boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lims_results_entry_machine_candidate_ids(text, boolean) TO authenticated, service_role;