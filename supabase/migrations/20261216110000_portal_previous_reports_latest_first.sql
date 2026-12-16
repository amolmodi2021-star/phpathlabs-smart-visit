-- Previous reports on the tracking page: keep the latest visit per registration,
-- then return the newest report dates first.

CREATE OR REPLACE FUNCTION public.portal_bundle(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.report_share_links%ROWTYPE;
  v_reg public.patient_registrations%ROWTYPE;
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_siblings jsonb;
  v_reg_ids uuid[];
  v_results jsonb;
  v_tubes jsonb;
  v_snips jsonb;
  v_previous jsonb;
  v_tests jsonb;
  v_depts jsonb;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_link FROM public.report_share_links WHERE token = btrim(p_token) LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_link.expires_at IS NOT NULL AND v_link.expires_at < now() THEN RETURN NULL; END IF;

  SELECT * INTO v_reg FROM public.patient_registrations
  WHERE id = v_link.registration_id AND COALESCE(bill_cancelled, false) = false
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_day_start := date_trunc('day', v_reg.created_at);
  v_day_end := v_day_start + interval '1 day';

  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.created_at), '[]'::jsonb),
         COALESCE(array_agg(s.id), ARRAY[v_reg.id]::uuid[])
  INTO v_siblings, v_reg_ids
  FROM (
    SELECT id, invoice_number, patient_name, mobile_number, umr_number, dob,
           due_amount, paid_amount, final_amount, created_at, tests, cancelled_tests,
           status, bill_cancelled
    FROM public.patient_registrations
    WHERE umr_number IS NOT NULL
      AND umr_number = v_reg.umr_number
      AND created_at >= v_day_start
      AND created_at < v_day_end
      AND COALESCE(bill_cancelled, false) = false
    ORDER BY created_at
  ) s;

  IF NOT (v_reg.id = ANY (v_reg_ids)) THEN
    v_reg_ids := array_append(v_reg_ids, v_reg.id);
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO v_results
  FROM public.patient_results r
  WHERE r.registration_id = ANY (v_reg_ids);

  SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_tubes
  FROM public.sample_tubes t
  WHERE t.registration_id = ANY (v_reg_ids);

  SELECT COALESCE(jsonb_agg(to_jsonb(o)), '[]'::jsonb) INTO v_snips
  FROM public.outsourced_test_snips o
  WHERE o.registration_id = ANY (v_reg_ids);

  SELECT COALESCE(
    jsonb_agg((to_jsonb(a) - 'report_on') ORDER BY a.report_on DESC NULLS LAST),
    '[]'::jsonb
  ) INTO v_previous
  FROM (
    SELECT *
    FROM (
      SELECT DISTINCT ON (registration_id)
        id, registration_id, invoice_number, patient_name, registration_date, approval_date, test_results,
        COALESCE(registration_date, approval_date) AS report_on
      FROM public.approved_reports
      WHERE umr_number IS NOT NULL
        AND umr_number = v_reg.umr_number
        AND NOT (registration_id = ANY (v_reg_ids))
      ORDER BY registration_id, COALESCE(registration_date, approval_date) DESC NULLS LAST, approval_date DESC NULLS LAST
    ) latest_per_visit
    ORDER BY report_on DESC NULLS LAST
    LIMIT 20
  ) a;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'test_name', test_name, 'department_id', department_id)), '[]'::jsonb)
  INTO v_tests FROM public.tests WHERE is_active IS DISTINCT FROM false;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'department_name', department_name, 'display_order', display_order)), '[]'::jsonb)
  INTO v_depts FROM public.report_departments;

  RETURN jsonb_build_object(
    'aggregated', COALESCE(v_siblings, '[]'::jsonb),
    'results', COALESCE(v_results, '[]'::jsonb),
    'tubes', COALESCE(v_tubes, '[]'::jsonb),
    'snips', COALESCE(v_snips, '[]'::jsonb),
    'previous', COALESCE(v_previous, '[]'::jsonb),
    'tests', COALESCE(v_tests, '[]'::jsonb),
    'departments', COALESCE(v_depts, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.portal_bundle(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.portal_bundle(text) TO anon, authenticated, service_role;
