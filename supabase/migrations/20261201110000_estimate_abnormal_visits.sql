-- Which visits had an abnormal result, so a selected date is highlighted only for that visit.

CREATE OR REPLACE FUNCTION public.estimate_umr_abnormal_visits(p_umr text)
RETURNS TABLE (registration_id text, test_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT
    ar.registration_id::text,
    NULLIF(btrim(elem->>'test_id'), '')
  FROM public.approved_reports ar
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(ar.test_results) = 'array' THEN ar.test_results ELSE '[]'::jsonb END
  ) AS elem
  WHERE upper(btrim(COALESCE(ar.umr_number, ''))) = upper(btrim(COALESCE(p_umr, '')))
    AND public.estimate_result_is_abnormal(elem->>'flag')
    AND NULLIF(btrim(elem->>'test_id'), '') IS NOT NULL;
$$;

GRANT EXECUTE ON FUNCTION public.estimate_umr_abnormal_visits(text) TO anon, authenticated, service_role;
