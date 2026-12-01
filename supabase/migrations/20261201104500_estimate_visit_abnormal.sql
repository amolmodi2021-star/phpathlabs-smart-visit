-- Abnormal parameters for one test on the visit the receptionist has selected.

CREATE OR REPLACE FUNCTION public.estimate_test_visit_abnormal(
  p_umr text,
  p_test_id text,
  p_registration_id text
)
RETURNS TABLE (
  registered_on timestamptz,
  test_name text,
  parameter_name text,
  result_value text,
  unit text,
  reference_range text,
  flag text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH lines AS (
    SELECT
      ar.registration_id,
      COALESCE(pr.created_at, ar.registration_date::timestamptz) AS registered_on,
      COALESCE(ar.approval_date, ar.created_at) AS approved_on,
      NULLIF(btrim(elem->>'test_name'), '') AS test_name,
      NULLIF(btrim(elem->>'parameter_name'), '') AS parameter_name,
      NULLIF(btrim(elem->>'result_value'), '') AS result_value,
      NULLIF(btrim(elem->>'unit'), '') AS unit,
      NULLIF(btrim(elem->>'reference_range'), '') AS reference_range,
      NULLIF(btrim(elem->>'flag'), '') AS flag
    FROM public.approved_reports ar
    LEFT JOIN public.patient_registrations pr ON pr.id = ar.registration_id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(ar.test_results) = 'array' THEN ar.test_results ELSE '[]'::jsonb END
    ) AS elem
    WHERE upper(btrim(COALESCE(ar.umr_number, ''))) = upper(btrim(COALESCE(p_umr, '')))
      AND ar.registration_id::text = btrim(COALESCE(p_registration_id, ''))
      AND btrim(COALESCE(elem->>'test_id', '')) = btrim(COALESCE(p_test_id, ''))
      AND NULLIF(btrim(elem->>'result_value'), '') IS NOT NULL
  ),
  ranked AS (
    SELECT
      lines.*,
      row_number() OVER (
        PARTITION BY registration_id, lower(COALESCE(parameter_name, result_value))
        ORDER BY approved_on DESC NULLS LAST
      ) AS rn
    FROM lines
  )
  SELECT
    d.registered_on,
    d.test_name,
    d.parameter_name,
    d.result_value,
    d.unit,
    d.reference_range,
    d.flag
  FROM ranked d
  WHERE d.rn = 1
    AND public.estimate_result_is_abnormal(d.flag)
  ORDER BY d.parameter_name NULLS LAST, d.result_value;
$$;

GRANT EXECUTE ON FUNCTION public.estimate_test_visit_abnormal(text, text, text) TO anon, authenticated, service_role;
