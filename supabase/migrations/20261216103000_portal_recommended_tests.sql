-- Token-scoped lifetime abnormal tests for the public tracking page.
-- Same tests registration shows as lifetime abnormals, except any test
-- booked for that UMR in the last 20 days. Empty when the token is invalid.

CREATE OR REPLACE FUNCTION public.portal_recommended_tests(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RETURN '[]'::jsonb;
  END IF;

  WITH link AS (
    SELECT upper(btrim(COALESCE(pr.umr_number, ''))) AS umr
    FROM public.report_share_links l
    JOIN public.patient_registrations pr ON pr.id = l.registration_id
    WHERE l.token = btrim(p_token)
      AND (l.expires_at IS NULL OR l.expires_at >= now())
      AND COALESCE(pr.bill_cancelled, false) = false
    LIMIT 1
  ),
  abnormal AS (
    SELECT DISTINCT NULLIF(btrim(elem->>'test_id'), '') AS test_id
    FROM public.approved_reports ar
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(ar.test_results) = 'array' THEN ar.test_results ELSE '[]'::jsonb END
    ) AS elem
    WHERE (SELECT umr FROM link) <> ''
      AND upper(btrim(COALESCE(ar.umr_number, ''))) = (SELECT umr FROM link)
      AND public.estimate_result_is_abnormal(elem->>'flag')
      AND NULLIF(btrim(elem->>'test_id'), '') IS NOT NULL
  ),
  regs AS (
    SELECT pr.id, pr.created_at, pr.tests, pr.cancelled_tests
    FROM public.patient_registrations pr
    WHERE (SELECT umr FROM link) <> ''
      AND upper(btrim(COALESCE(pr.umr_number, ''))) = (SELECT umr FROM link)
      AND COALESCE(pr.bill_cancelled, false) = false
      AND pr.created_at IS NOT NULL
  ),
  booked AS (
    SELECT
      r.id AS registration_id,
      r.created_at,
      NULLIF(btrim(item->>'test_id'), '') AS booked_id,
      NULLIF(btrim(item->>'test_name'), '') AS booked_name
    FROM regs r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.tests) = 'array' THEN r.tests ELSE '[]'::jsonb END
    ) AS item
    WHERE NULLIF(btrim(item->>'test_id'), '') IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(r.cancelled_tests) = 'array' THEN r.cancelled_tests ELSE '[]'::jsonb END
        ) AS cancelled
        WHERE NULLIF(btrim(item->>'test_id'), '') = COALESCE(
          NULLIF(btrim(cancelled->>'test_id'), ''),
          NULLIF(btrim(cancelled->>'id'), ''),
          CASE WHEN jsonb_typeof(cancelled) = 'string' THEN NULLIF(btrim(cancelled #>> '{}'), '') ELSE NULL END
        )
      )
  ),
  package_leaves AS (
    SELECT DISTINCT src.package_id, src.test_id
    FROM (
      SELECT hct.health_checkup_id::text AS package_id, hct.test_id::text AS test_id
      FROM public.health_checkup_tests hct
      WHERE hct.test_id IS NOT NULL
      UNION
      SELECT hcp.health_checkup_id::text, bpt.test_id::text
      FROM public.health_checkup_profiles hcp
      JOIN public.billing_profile_tests bpt ON bpt.profile_id = hcp.profile_id
      WHERE bpt.test_id IS NOT NULL
    ) src
    JOIN booked b ON b.booked_id = src.package_id
    WHERE src.test_id IS NOT NULL AND src.test_id <> ''
  ),
  leaf_events AS (
    SELECT b.registration_id, b.created_at, b.booked_id AS test_id, b.booked_name
    FROM booked b
    WHERE NOT EXISTS (SELECT 1 FROM package_leaves pl WHERE pl.package_id = b.booked_id)
    UNION ALL
    SELECT b.registration_id, b.created_at, pl.test_id, NULL::text
    FROM booked b
    JOIN package_leaves pl ON pl.package_id = b.booked_id
  ),
  leaf_stats AS (
    SELECT
      e.test_id,
      count(DISTINCT e.registration_id)::int AS times_booked,
      max(e.created_at) AS last_booked_on,
      (array_agg(e.booked_name ORDER BY e.created_at DESC) FILTER (WHERE e.booked_name IS NOT NULL AND e.booked_name <> ''))[1] AS booked_name
    FROM leaf_events e
    WHERE e.test_id IS NOT NULL AND e.test_id <> ''
    GROUP BY e.test_id
  ),
  package_stats AS (
    SELECT
      b.booked_id AS package_id,
      count(DISTINCT b.registration_id)::int AS times_booked,
      max(b.created_at) AS last_booked_on,
      (array_agg(b.booked_name ORDER BY b.created_at DESC) FILTER (WHERE b.booked_name IS NOT NULL AND b.booked_name <> ''))[1] AS booked_name
    FROM booked b
    WHERE EXISTS (SELECT 1 FROM package_leaves pl WHERE pl.package_id = b.booked_id)
    GROUP BY b.booked_id
  ),
  recent AS (
    SELECT ls.test_id
    FROM leaf_stats ls
    WHERE ls.last_booked_on >= now() - interval '20 days'
  ),
  package_members AS (
    SELECT
      ps.package_id,
      COALESCE(ps.booked_name, NULLIF(hc.display_name, ''), hc.health_checkup_name, 'Package') AS package_name,
      ps.last_booked_on,
      ps.times_booked,
      pl.test_id,
      COALESCE(NULLIF(t.display_name, ''), NULLIF(t.test_name, ''), ls.booked_name, 'Test') AS test_name,
      ls.last_booked_on AS member_last,
      COALESCE(ls.times_booked, 0) AS member_times
    FROM package_stats ps
    JOIN package_leaves pl ON pl.package_id = ps.package_id
    JOIN abnormal a ON a.test_id = pl.test_id
    LEFT JOIN leaf_stats ls ON ls.test_id = pl.test_id
    LEFT JOIN public.tests t ON t.id::text = pl.test_id
    LEFT JOIN public.health_checkups hc ON hc.id::text = ps.package_id
    WHERE NOT EXISTS (SELECT 1 FROM recent r WHERE r.test_id = pl.test_id)
      AND (ls.last_booked_on IS NULL OR ls.last_booked_on < now() - interval '20 days')
  ),
  shown_under_package AS (
    SELECT DISTINCT pm.test_id FROM package_members pm
  ),
  package_rows AS (
    SELECT
      pm.package_id AS test_id,
      pm.package_name AS test_name,
      pm.last_booked_on,
      pm.times_booked,
      true AS is_package,
      jsonb_agg(
        jsonb_build_object(
          'test_id', pm.test_id,
          'test_name', pm.test_name,
          'last_booked_on', pm.member_last,
          'times_booked', pm.member_times
        )
        ORDER BY pm.test_name
      ) AS included
    FROM package_members pm
    GROUP BY pm.package_id, pm.package_name, pm.last_booked_on, pm.times_booked
  ),
  leaf_rows AS (
    SELECT
      a.test_id,
      COALESCE(NULLIF(ls.booked_name, ''), NULLIF(t.display_name, ''), NULLIF(t.test_name, ''), 'Test') AS test_name,
      ls.last_booked_on,
      COALESCE(ls.times_booked, 0) AS times_booked,
      false AS is_package,
      '[]'::jsonb AS included
    FROM abnormal a
    LEFT JOIN leaf_stats ls ON ls.test_id = a.test_id
    LEFT JOIN public.tests t ON t.id::text = a.test_id
    WHERE NOT EXISTS (SELECT 1 FROM shown_under_package s WHERE s.test_id = a.test_id)
      AND NOT EXISTS (SELECT 1 FROM recent r WHERE r.test_id = a.test_id)
      AND NOT EXISTS (SELECT 1 FROM package_leaves pl WHERE pl.package_id = a.test_id)
      AND (ls.last_booked_on IS NULL OR ls.last_booked_on < now() - interval '20 days')
  ),
  rows AS (
    SELECT test_name, last_booked_on, jsonb_build_object(
      'test_id', test_id,
      'test_name', test_name,
      'last_booked_on', last_booked_on,
      'times_booked', times_booked,
      'is_package', is_package,
      'included', included
    ) AS item
    FROM package_rows
    UNION ALL
    SELECT test_name, last_booked_on, jsonb_build_object(
      'test_id', test_id,
      'test_name', test_name,
      'last_booked_on', last_booked_on,
      'times_booked', times_booked,
      'is_package', is_package,
      'included', included
    )
    FROM leaf_rows
  )
  SELECT COALESCE(jsonb_agg(item ORDER BY last_booked_on DESC NULLS LAST, test_name), '[]'::jsonb)
  INTO v_result
  FROM rows;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.portal_recommended_tests(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.portal_recommended_tests(text) TO anon, authenticated, service_role;
