-- All Approved ignores tests whose sample is not collected yet, including collect later.
-- Those tests stay off the report. A collected test that is not approved still blocks the filter.

CREATE OR REPLACE FUNCTION public.lims_reg_test_awaits_collection(p_reg_id uuid, p_test_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    NOT public.lims_reg_test_is_approved_ready(p_reg_id, p_test_id)
    AND NOT public.lims_reg_test_is_dispatched(p_reg_id, p_test_id)
    AND NOT EXISTS (
      SELECT 1
      FROM public.patient_results r
      WHERE r.registration_id = p_reg_id
        AND r.test_id = p_test_id
        AND r.status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.outsourced_test_snips s
      WHERE s.registration_id = p_reg_id
        AND s.test_id = p_test_id
        AND COALESCE(s.outsource_status, '') IN (
          'sent', 'results_entered', 'results_saved', 'verified', 'approved', 'dispatched'
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.sample_tubes st
      CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(st.test_ids, '[]'::jsonb)) AS tid
      WHERE st.registration_id = p_reg_id
        AND tid = p_test_id::text
        AND st.status IN ('collected', 'accepted')
    );
$$;

REVOKE ALL ON FUNCTION public.lims_reg_test_awaits_collection(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_reg_test_awaits_collection(uuid, uuid) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.lims_dispatch_filter_ids(
  p_mode text,
  p_search text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL
)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode text := lower(btrim(COALESCE(p_mode, 'all')));
BEGIN
  IF v_mode NOT IN ('all', 'pending_dispatch', 'all_approved', 'partially_approved') THEN
    v_mode := 'all';
  END IF;

  RETURN COALESCE(
    (
      SELECT array_agg(pr.id ORDER BY pr.is_stat DESC NULLS LAST, pr.invoice_number DESC)
      FROM public.patient_registrations pr
      WHERE (
          v_mode = 'all'
          OR (
            COALESCE(pr.bill_cancelled, false) = false
            AND COALESCE(pr.status, '') IS DISTINCT FROM 'cancelled'
          )
        )
        AND (
          (p_search IS NOT NULL AND btrim(p_search) <> '')
          OR (
            (p_date_from IS NULL OR pr.created_at >= p_date_from)
            AND (p_date_to IS NULL OR pr.created_at <= p_date_to)
          )
        )
        AND (
          p_search IS NULL OR btrim(p_search) = '' OR
          pr.patient_name ILIKE '%' || btrim(p_search) || '%' OR
          pr.mobile_number ILIKE '%' || btrim(p_search) || '%' OR
          pr.invoice_number ILIKE '%' || btrim(p_search) || '%' OR
          pr.umr_number ILIKE '%' || btrim(p_search) || '%'
        )
        AND (
          v_mode = 'all'
          OR (
            v_mode = 'pending_dispatch'
            AND COALESCE(pr.status, '') IS DISTINCT FROM 'dispatched'
            AND cardinality(public.lims_reg_dispatch_leaf_test_ids(pr.id)) > 0
            AND EXISTS (
              SELECT 1
              FROM unnest(public.lims_reg_dispatch_leaf_test_ids(pr.id)) AS tid
              WHERE NOT public.lims_reg_test_is_dispatched(pr.id, tid)
            )
          )
          OR (
            v_mode = 'all_approved'
            AND COALESCE(pr.status, '') IS DISTINCT FROM 'dispatched'
            AND cardinality(public.lims_reg_dispatch_leaf_test_ids(pr.id)) > 0
            AND EXISTS (
              SELECT 1
              FROM unnest(public.lims_reg_dispatch_leaf_test_ids(pr.id)) AS tid
              WHERE public.lims_reg_test_is_approved_ready(pr.id, tid)
            )
            AND NOT EXISTS (
              SELECT 1
              FROM unnest(public.lims_reg_dispatch_leaf_test_ids(pr.id)) AS tid
              WHERE NOT public.lims_reg_test_is_approved_ready(pr.id, tid)
                AND NOT public.lims_reg_test_is_dispatched(pr.id, tid)
                AND NOT public.lims_reg_test_awaits_collection(pr.id, tid)
            )
          )
          OR (
            v_mode = 'partially_approved'
            AND COALESCE(pr.status, '') IS DISTINCT FROM 'dispatched'
            AND EXISTS (
              SELECT 1
              FROM unnest(public.lims_reg_dispatch_leaf_test_ids(pr.id)) AS tid
              WHERE public.lims_reg_test_is_approved_ready(pr.id, tid)
            )
            AND EXISTS (
              SELECT 1
              FROM unnest(public.lims_reg_dispatch_leaf_test_ids(pr.id)) AS tid
              WHERE NOT public.lims_reg_test_is_approved_ready(pr.id, tid)
                AND NOT public.lims_reg_test_is_dispatched(pr.id, tid)
                AND NOT public.lims_reg_test_awaits_collection(pr.id, tid)
            )
          )
        )
    ),
    ARRAY[]::uuid[]
  );
END;
$$;

COMMENT ON FUNCTION public.lims_dispatch_filter_ids(text, text, timestamptz, timestamptz) IS
  'Dispatch list filters. All Approved allows tests still awaiting collection, including collect later.';
