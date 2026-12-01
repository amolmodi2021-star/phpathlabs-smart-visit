-- Estimate upsell: which tests were ever abnormal, and only the latest abnormal visit for one test.
-- Result values stay in the database until a test row is opened.

CREATE OR REPLACE FUNCTION public.estimate_result_is_abnormal(p_flag text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_flag IS NULL OR btrim(p_flag) = '' THEN false
    WHEN upper(btrim(p_flag)) IN ('N', 'NORMAL') THEN false
    WHEN upper(btrim(p_flag)) IN ('H', 'L', 'A', 'X', 'HIGH', 'LOW') THEN true
    WHEN upper(btrim(p_flag)) LIKE '%HH%'
      OR upper(btrim(p_flag)) LIKE '%LL%'
      OR upper(btrim(p_flag)) LIKE '%CRIT%' THEN true
    ELSE false
  END;
$$;

CREATE OR REPLACE FUNCTION public.estimate_umr_abnormal_test_ids(p_umr text)
RETURNS TABLE (test_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT NULLIF(btrim(elem->>'test_id'), '')
  FROM public.approved_reports ar
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(ar.test_results) = 'array' THEN ar.test_results ELSE '[]'::jsonb END
  ) AS elem
  WHERE upper(btrim(COALESCE(ar.umr_number, ''))) = upper(btrim(COALESCE(p_umr, '')))
    AND public.estimate_result_is_abnormal(elem->>'flag');
$$;

CREATE OR REPLACE FUNCTION public.estimate_test_last_abnormal(p_umr text, p_test_id text)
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
  ),
  deduped AS (
    SELECT * FROM ranked WHERE rn = 1
  ),
  last_visit AS (
    SELECT registration_id
    FROM deduped
    WHERE public.estimate_result_is_abnormal(flag)
    ORDER BY registered_on DESC NULLS LAST, registration_id DESC
    LIMIT 1
  )
  SELECT
    d.registered_on,
    d.test_name,
    d.parameter_name,
    d.result_value,
    d.unit,
    d.reference_range,
    d.flag
  FROM deduped d
  WHERE d.registration_id = (SELECT last_visit.registration_id FROM last_visit)
    AND public.estimate_result_is_abnormal(d.flag)
  ORDER BY d.parameter_name NULLS LAST, d.result_value;
$$;

GRANT EXECUTE ON FUNCTION public.estimate_result_is_abnormal(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.estimate_umr_abnormal_test_ids(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.estimate_test_last_abnormal(text, text) TO anon, authenticated, service_role;
