-- Slim report-analytics list. Counts stay in the database so the page does not
-- download event rows, timelines, sessions, or user agents.

CREATE OR REPLACE FUNCTION public.report_analytics_list(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
  patient_name text,
  invoice_number text,
  sent_at timestamptz,
  opens bigint,
  last_open timestamptz,
  downloads bigint,
  due_amount numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH links AS (
    SELECT
      l.token,
      COALESCE(NULLIF(btrim(l.invoice_number), ''), NULLIF(btrim(pr.invoice_number), '')) AS invoice_number,
      l.created_at AS sent_at,
      COALESCE(NULLIF(btrim(pr.patient_name), ''), '—') AS patient_name,
      GREATEST(COALESCE(pr.due_amount, 0), 0) AS due_amount
    FROM public.report_share_links l
    LEFT JOIN public.patient_registrations pr ON pr.id = l.registration_id
    WHERE l.created_at >= p_from
      AND l.created_at <= p_to
      AND p_to >= p_from
      AND p_to - p_from <= interval '93 days'
    ORDER BY l.created_at DESC
    LIMIT 1000
  ),
  counts AS (
    SELECT
      e.token,
      count(*) FILTER (WHERE e.event_type = 'opened') AS opens,
      max(e.occurred_at) FILTER (WHERE e.event_type = 'opened') AS last_open,
      count(*) FILTER (WHERE e.event_type = 'downloaded') AS downloads
    FROM public.report_link_events e
    WHERE e.token IN (SELECT token FROM links)
      AND e.event_type IN ('opened', 'downloaded')
    GROUP BY e.token
  )
  SELECT
    links.patient_name,
    links.invoice_number,
    links.sent_at,
    COALESCE(counts.opens, 0) AS opens,
    counts.last_open,
    COALESCE(counts.downloads, 0) AS downloads,
    links.due_amount
  FROM links
  LEFT JOIN counts ON counts.token = links.token
  ORDER BY links.invoice_number DESC NULLS LAST, links.sent_at DESC;
$$;

REVOKE ALL ON FUNCTION public.report_analytics_list(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.report_analytics_list(timestamptz, timestamptz) TO anon, authenticated, service_role;
