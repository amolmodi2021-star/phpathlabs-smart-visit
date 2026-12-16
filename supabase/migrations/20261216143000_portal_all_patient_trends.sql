-- Tracking-page charts: every analytics parameter this patient already has
-- on an approved report up to this visit. Report PDFs stay on the current visit.

CREATE OR REPLACE FUNCTION public.portal_historical_trends(p_token text)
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
  v_reg_ids uuid[];
  v_param_ids text[];
  v_as_of timestamptz;
  v_frozen jsonb;
  v_rows jsonb;
  v_params jsonb;
  v_ranges jsonb;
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
  IF v_reg.umr_number IS NULL OR btrim(v_reg.umr_number) = '' THEN
    RETURN NULL;
  END IF;

  v_day_start := date_trunc('day', v_reg.created_at);
  v_day_end := v_day_start + interval '1 day';

  SELECT COALESCE(array_agg(s.id), ARRAY[v_reg.id]::uuid[])
  INTO v_reg_ids
  FROM (
    SELECT id
    FROM public.patient_registrations
    WHERE umr_number = v_reg.umr_number
      AND created_at >= v_day_start
      AND created_at < v_day_end
      AND COALESCE(bill_cancelled, false) = false
  ) s;

  IF NOT (v_reg.id = ANY (v_reg_ids)) THEN
    v_reg_ids := array_append(v_reg_ids, v_reg.id);
  END IF;

  SELECT max(COALESCE(ar.sample_collection_date, ar.approval_date, ar.registration_date, ar.created_at))
  INTO v_as_of
  FROM public.approved_reports ar
  WHERE ar.registration_id = ANY (v_reg_ids);

  -- Current-visit charts keep their report order. Older charts for this patient follow by name.
  SELECT COALESCE(array_agg(pid ORDER BY on_visit DESC, visit_ord ASC NULLS LAST, parameter_name ASC, pid ASC), ARRAY[]::text[])
  INTO v_param_ids
  FROM (
    SELECT
      lines.pid,
      bool_or(lines.on_visit) AS on_visit,
      min(lines.ord) FILTER (WHERE lines.on_visit) AS visit_ord,
      min(p.parameter_name) AS parameter_name
    FROM (
      SELECT
        NULLIF(btrim(elem->>'parameter_id'), '') AS pid,
        (ar.registration_id = ANY (v_reg_ids)) AS on_visit,
        ordinality AS ord,
        COALESCE(ar.sample_collection_date, ar.approval_date, ar.registration_date, ar.created_at) AS seen_at
      FROM public.approved_reports ar
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(ar.test_results) = 'array' THEN ar.test_results ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS elems(elem, ordinality)
      WHERE ar.umr_number = v_reg.umr_number
    ) lines
    JOIN public.report_test_parameters p
      ON p.id::text = lines.pid
     AND p.store_for_analytics IS TRUE
    WHERE lines.pid IS NOT NULL
      AND (
        lines.on_visit
        OR lines.seen_at <= COALESCE(v_as_of, v_reg.created_at)
      )
    GROUP BY lines.pid
  ) ordered;

  SELECT COALESCE(ar.historical_trends, '[]'::jsonb)
  INTO v_frozen
  FROM public.approved_reports ar
  WHERE ar.registration_id = ANY (v_reg_ids)
    AND ar.historical_trends IS NOT NULL
    AND jsonb_typeof(ar.historical_trends) = 'array'
    AND jsonb_array_length(ar.historical_trends) > 0
  ORDER BY (ar.registration_id = v_reg.id) DESC, ar.approval_date DESC NULLS LAST
  LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'registration_id', ar.registration_id,
    'approval_date', ar.approval_date,
    'sample_collection_date', ar.sample_collection_date,
    'registration_date', ar.registration_date,
    'created_at', ar.created_at,
    'test_results', CASE WHEN jsonb_typeof(ar.test_results) = 'array' THEN ar.test_results ELSE '[]'::jsonb END
  )), '[]'::jsonb)
  INTO v_rows
  FROM public.approved_reports ar
  WHERE ar.umr_number = v_reg.umr_number;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'param_code', p.param_code,
    'parameter_name', p.parameter_name,
    'unit', p.unit,
    'normal_range_low', p.normal_range_low,
    'normal_range_high', p.normal_range_high,
    'normal_range_text', p.normal_range_text,
    'trend_display_low', p.trend_display_low,
    'trend_display_high', p.trend_display_high,
    'trend_display_label', p.trend_display_label,
    'store_for_analytics', p.store_for_analytics
  )), '[]'::jsonb)
  INTO v_params
  FROM public.report_test_parameters p
  WHERE p.store_for_analytics IS TRUE
    AND p.id::text = ANY (v_param_ids);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'parameter_id', r.parameter_id,
    'gender', r.gender,
    'age_min', r.age_min,
    'age_max', r.age_max,
    'range_type', r.range_type,
    'normal_range_text', r.normal_range_text,
    'normal_range_low', r.normal_range_low,
    'normal_range_high', r.normal_range_high
  )), '[]'::jsonb)
  INTO v_ranges
  FROM public.parameter_normal_ranges r
  WHERE r.parameter_id::text = ANY (v_param_ids);

  RETURN jsonb_build_object(
    'registration_id', v_reg.id,
    'umr_number', v_reg.umr_number,
    'gender', v_reg.gender,
    'dob', v_reg.dob,
    'as_of', COALESCE(v_as_of, v_reg.created_at),
    'parameter_ids', to_jsonb(v_param_ids),
    'frozen_trends', COALESCE(v_frozen, '[]'::jsonb),
    'approved_rows', COALESCE(v_rows, '[]'::jsonb),
    'analytics_params', COALESCE(v_params, '[]'::jsonb),
    'range_rows', COALESCE(v_ranges, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.portal_historical_trends(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.portal_historical_trends(text) TO anon, authenticated, service_role;
