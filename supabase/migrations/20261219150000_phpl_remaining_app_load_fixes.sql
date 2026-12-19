-- Remaining PH PathLabs load cuts. Queue IDs, WhatsApp contact rows, COMBO99
-- totals, abnormal sync rows, search, and workflow stay the same.

-- 1. WhatsApp: store the 10-digit mobile once, then index it.
ALTER TABLE public.webhook_messages
  ADD COLUMN IF NOT EXISTS mobile10 text
  GENERATED ALWAYS AS (RIGHT(REGEXP_REPLACE(COALESCE(sender_number, ''), '\D', '', 'g'), 10)) STORED;

CREATE INDEX IF NOT EXISTS idx_webhook_messages_mobile10_created
  ON public.webhook_messages (mobile10, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_messages_mobile10_unread
  ON public.webhook_messages (mobile10)
  WHERE direction = 'inbound' AND is_read = false;

CREATE OR REPLACE FUNCTION public.get_wa_contacts_paginated(
  p_search text DEFAULT ''::text,
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 30,
  p_unread_only boolean DEFAULT false
)
RETURNS TABLE(
  mobile text,
  contact_name text,
  profile_name text,
  last_message text,
  last_time timestamp with time zone,
  unread_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  WITH params AS (
    SELECT COALESCE(p_search, '') AS search
  ),
  msgs AS (
    SELECT mobile10, direction, message, created_at, sender_name, is_read
    FROM public.webhook_messages
    WHERE COALESCE(mobile10, '') <> ''
  ),
  all_mobiles AS (
    SELECT DISTINCT mobile10 FROM msgs
  ),
  unread_counts AS (
    SELECT mobile10, COUNT(*) AS cnt
    FROM msgs
    WHERE direction = 'inbound' AND is_read = false
    GROUP BY 1
  ),
  latest_webhook AS (
    SELECT DISTINCT ON (mobile10)
      mobile10,
      CASE WHEN direction = 'inbound' THEN message ELSE 'You: ' || COALESCE(message, '') END AS msg,
      created_at AS ts,
      sender_name
    FROM msgs
    ORDER BY mobile10, created_at DESC
  ),
  combined AS (
    SELECT
      am.mobile10 AS mobile,
      COALESCE(lw.sender_name, '') AS contact_name,
      COALESCE(lw.sender_name, '') AS profile_name,
      COALESCE(lw.msg, '') AS last_message,
      lw.ts AS last_time,
      COALESCE(uc.cnt, 0)::bigint AS unread_count
    FROM all_mobiles am
    LEFT JOIN unread_counts uc ON uc.mobile10 = am.mobile10
    LEFT JOIN latest_webhook lw ON lw.mobile10 = am.mobile10
  )
  SELECT c.mobile, c.contact_name, c.profile_name, c.last_message, c.last_time, c.unread_count
  FROM combined c, params p
  WHERE
    (NOT p_unread_only OR c.unread_count > 0)
    AND (
      p.search = ''
      OR c.mobile ILIKE '%' || p.search || '%'
      OR c.contact_name ILIKE '%' || p.search || '%'
      OR c.profile_name ILIKE '%' || p.search || '%'
    )
  ORDER BY c.last_time DESC NULLS LAST
  LIMIT p_limit OFFSET p_offset;
$function$;

CREATE OR REPLACE FUNCTION public.get_wa_chat_messages(
  p_mobile_10 text,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS TABLE(
  id uuid,
  source text,
  direction text,
  message text,
  message_type text,
  media_url text,
  location_lat numeric,
  location_lng numeric,
  delivery_status text,
  error_info jsonb,
  message_id text,
  ts timestamp with time zone
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    wm.id,
    'webhook'::text AS source,
    wm.direction,
    wm.message,
    wm.message_type,
    wm.media_url,
    wm.location_lat,
    wm.location_lng,
    wm.delivery_status,
    wm.error_info,
    wm.message_id,
    wm.created_at AS ts
  FROM public.webhook_messages wm
  WHERE wm.mobile10 = p_mobile_10
  ORDER BY wm.created_at DESC
  LIMIT p_limit OFFSET p_offset;
$function$;

REVOKE ALL ON FUNCTION public.get_wa_contacts_paginated(text, integer, integer, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_wa_chat_messages(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_wa_contacts_paginated(text, integer, integer, boolean) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_wa_chat_messages(text, integer, integer) TO anon, authenticated, service_role;

-- 2. Outsourced: skip accepted tubes that cannot contain an outsourced test.
CREATE OR REPLACE FUNCTION public.lims_outsourced_candidate_ids()
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH outsourced_tests AS (
    SELECT id::text AS test_id
    FROM public.tests
    WHERE COALESCE(is_outsourced, false) = true
  ),
  outsourced_ids AS (
    SELECT COALESCE(array_agg(test_id), ARRAY[]::text[]) AS ids
    FROM outsourced_tests
  ),
  active_snip_regs AS (
    SELECT DISTINCT registration_id
    FROM public.outsourced_test_snips
    WHERE outsource_status IN ('pending', 'sent', 'results_saved')
      AND registration_id IS NOT NULL
  ),
  accepted_outsourced AS (
    SELECT DISTINCT st.registration_id, tid
    FROM public.sample_tubes st
    CROSS JOIN outsourced_ids oi
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(st.test_ids, '[]'::jsonb)) AS tid
    INNER JOIN outsourced_tests ot ON ot.test_id = tid
    WHERE st.status = 'accepted'
      AND st.registration_id IS NOT NULL
      AND tid IS NOT NULL
      AND tid <> ''
      AND st.test_ids ?| oi.ids
  ),
  candidate_regs AS (
    SELECT registration_id FROM accepted_outsourced
    UNION
    SELECT registration_id FROM active_snip_regs
  ),
  done_snip AS (
    SELECT DISTINCT registration_id, test_id::text AS test_id
    FROM public.outsourced_test_snips
    WHERE registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM candidate_regs))
      AND outsource_status IN (
        'entered', 'results_entered', 'verified', 'approved', 'dispatched'
      )
  ),
  done_results AS (
    SELECT DISTINCT pr.registration_id, pr.test_id::text AS test_id
    FROM public.patient_results pr
    WHERE pr.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted_outsourced))
      AND pr.status IN (
        'entered', 'results_entered', 'verified', 'approved', 'dispatched'
      )
      AND pr.test_id IS NOT NULL
      AND pr.test_id::text = ANY (ARRAY(SELECT test_id FROM outsourced_tests))
  ),
  accepted_natural_pending AS (
    SELECT DISTINCT a.registration_id
    FROM accepted_outsourced a
    LEFT JOIN done_snip ds
      ON ds.registration_id = a.registration_id
     AND ds.test_id = a.tid
    LEFT JOIN done_results dr
      ON dr.registration_id = a.registration_id
     AND dr.test_id = a.tid
    WHERE ds.test_id IS NULL
      AND dr.test_id IS NULL
  )
  SELECT COALESCE(array_agg(DISTINCT registration_id), ARRAY[]::uuid[])
  FROM (
    SELECT registration_id FROM active_snip_regs
    UNION
    SELECT registration_id FROM accepted_natural_pending
  ) s;
$$;

REVOKE ALL ON FUNCTION public.lims_outsourced_candidate_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_outsourced_candidate_ids() TO anon, authenticated, service_role;

-- 3. COMBO99: detect combo lines from JSON keys instead of tests::text ILIKE.
CREATE OR REPLACE FUNCTION public.dashboard_combo99_lifetime()
RETURNS TABLE (
  lifetime_revenue numeric,
  unique_patients bigint,
  lifetime_bills bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH
  combo_ids AS (
    SELECT c.id::text AS id
    FROM public.combos c
    WHERE regexp_replace(lower(COALESCE(c.combo_name, '')), '[^a-z0-9]', '', 'g') = 'combo99'
       OR regexp_replace(lower(COALESCE(c.display_name, '')), '[^a-z0-9]', '', 'g') = 'combo99'
  ),
  live AS (
    SELECT
      pr.id,
      NULLIF(upper(trim(COALESCE(pr.umr_number, ''))), '') AS umr_key,
      GREATEST(
        0,
        COALESCE(pr.final_amount, 0) - COALESCE(pr.home_visit_charges, 0)
      ) AS bill_amount,
      COALESCE(pr.tests, '[]'::jsonb) AS tests,
      COALESCE(pr.cancelled_tests, '[]'::jsonb) AS cancelled_tests
    FROM public.patient_registrations pr
    WHERE COALESCE(pr.bill_cancelled, false) = false
  ),
  combo_candidates AS (
    SELECT l.*
    FROM live l
    WHERE EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.tests) = 'array' THEN l.tests ELSE '[]'::jsonb END
      ) AS elem
      WHERE NULLIF(trim(COALESCE(elem->>'test_id', '')), '') IN (SELECT combo_ids.id FROM combo_ids)
         OR regexp_replace(lower(COALESCE(elem->>'test_name', '')), '[^a-z0-9]', '', 'g') = 'combo99'
    )
  ),
  candidate_cancelled AS (
    SELECT
      r.id AS registration_id,
      CASE
        WHEN jsonb_typeof(elem) = 'string' THEN NULLIF(trim(both '"' from elem::text), '')
        ELSE NULLIF(trim(COALESCE(elem->>'test_id', elem->>'id', '')), '')
      END AS cancel_id
    FROM combo_candidates r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.cancelled_tests) = 'array' THEN r.cancelled_tests ELSE '[]'::jsonb END
    ) AS elem
  ),
  candidate_lines AS (
    SELECT
      r.id AS registration_id,
      NULLIF(trim(COALESCE(elem->>'test_id', '')), '') AS line_id,
      COALESCE(NULLIF(trim(COALESCE(elem->>'test_name', '')), ''), '') AS line_name
    FROM combo_candidates r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.tests) = 'array' THEN r.tests ELSE '[]'::jsonb END
    ) AS elem
    WHERE NULLIF(trim(COALESCE(elem->>'test_id', '')), '') IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM candidate_cancelled c
        WHERE c.registration_id = r.id
          AND c.cancel_id = NULLIF(trim(COALESCE(elem->>'test_id', '')), '')
      )
  ),
  combo_regs AS (
    SELECT l.registration_id
    FROM candidate_lines l
    WHERE l.line_id IN (SELECT combo_ids.id FROM combo_ids)
       OR regexp_replace(lower(l.line_name), '[^a-z0-9]', '', 'g') = 'combo99'
    GROUP BY l.registration_id
  ),
  ever_umr AS (
    SELECT DISTINCT live.umr_key
    FROM combo_regs c
    JOIN live ON live.id = c.registration_id
    WHERE live.umr_key IS NOT NULL
  ),
  umr_totals AS (
    SELECT
      COALESCE(SUM(l.bill_amount), 0) AS revenue,
      COUNT(DISTINCT l.umr_key) AS patients,
      COUNT(*) AS bills
    FROM live l
    JOIN ever_umr e ON e.umr_key = l.umr_key
  ),
  no_umr AS (
    SELECT
      COALESCE(SUM(l.bill_amount), 0) AS revenue,
      COUNT(*) AS patients,
      COUNT(*) AS bills
    FROM combo_regs c
    JOIN live l ON l.id = c.registration_id
    WHERE l.umr_key IS NULL
  )
  SELECT
    ROUND(u.revenue + n.revenue, 2),
    (u.patients + n.patients)::bigint,
    (u.bills + n.bills)::bigint
  FROM umr_totals u
  CROSS JOIN no_umr n;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.dashboard_combo99_bills(
  p_from timestamptz,
  p_to timestamptz
)
RETURNS TABLE (
  registration_id text,
  invoice_number text,
  patient_name text,
  title text,
  umr_number text,
  created_at text,
  booked_on text,
  combo_qty bigint,
  other_test_count bigint,
  bill_amount numeric,
  lifetime_bill numeric,
  lifetime_visits bigint,
  combo_amount numeric,
  is_return boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
#variable_conflict use_column
BEGIN
  IF p_from IS NULL OR p_to IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH
  combo_ids AS (
    SELECT c.id::text AS id
    FROM public.combos c
    WHERE regexp_replace(lower(COALESCE(c.combo_name, '')), '[^a-z0-9]', '', 'g') = 'combo99'
       OR regexp_replace(lower(COALESCE(c.display_name, '')), '[^a-z0-9]', '', 'g') = 'combo99'
  ),
  live AS (
    SELECT
      pr.id,
      NULLIF(upper(trim(COALESCE(pr.umr_number, ''))), '') AS umr_key,
      pr.invoice_number,
      pr.patient_name,
      pr.title,
      pr.created_at,
      GREATEST(
        0,
        COALESCE(pr.final_amount, 0) - COALESCE(pr.home_visit_charges, 0)
      ) AS bill_amount,
      COALESCE(pr.tests, '[]'::jsonb) AS tests,
      COALESCE(pr.cancelled_tests, '[]'::jsonb) AS cancelled_tests
    FROM public.patient_registrations pr
    WHERE COALESCE(pr.bill_cancelled, false) = false
  ),
  combo_candidates AS (
    SELECT l.*
    FROM live l
    WHERE EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.tests) = 'array' THEN l.tests ELSE '[]'::jsonb END
      ) AS elem
      WHERE NULLIF(trim(COALESCE(elem->>'test_id', '')), '') IN (SELECT combo_ids.id FROM combo_ids)
         OR regexp_replace(lower(COALESCE(elem->>'test_name', '')), '[^a-z0-9]', '', 'g') = 'combo99'
    )
  ),
  candidate_cancelled AS (
    SELECT
      r.id AS registration_id,
      CASE
        WHEN jsonb_typeof(elem) = 'string' THEN NULLIF(trim(both '"' from elem::text), '')
        ELSE NULLIF(trim(COALESCE(elem->>'test_id', elem->>'id', '')), '')
      END AS cancel_id
    FROM combo_candidates r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.cancelled_tests) = 'array' THEN r.cancelled_tests ELSE '[]'::jsonb END
    ) AS elem
  ),
  candidate_lines AS (
    SELECT
      r.id AS registration_id,
      NULLIF(trim(COALESCE(elem->>'test_id', '')), '') AS line_id,
      COALESCE(NULLIF(trim(COALESCE(elem->>'test_name', '')), ''), '') AS line_name
    FROM combo_candidates r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.tests) = 'array' THEN r.tests ELSE '[]'::jsonb END
    ) AS elem
    WHERE NULLIF(trim(COALESCE(elem->>'test_id', '')), '') IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM candidate_cancelled c
        WHERE c.registration_id = r.id
          AND c.cancel_id = NULLIF(trim(COALESCE(elem->>'test_id', '')), '')
      )
  ),
  candidate_marked AS (
    SELECT
      l.registration_id,
      (
        l.line_id IN (SELECT combo_ids.id FROM combo_ids)
        OR regexp_replace(lower(l.line_name), '[^a-z0-9]', '', 'g') = 'combo99'
      ) AS is_combo99
    FROM candidate_lines l
  ),
  combo_regs AS (
    SELECT
      m.registration_id,
      COUNT(*) FILTER (WHERE m.is_combo99) AS combo_qty
    FROM candidate_marked m
    GROUP BY m.registration_id
    HAVING COUNT(*) FILTER (WHERE m.is_combo99) > 0
  ),
  ever_umr AS (
    SELECT DISTINCT l.umr_key
    FROM combo_regs c
    JOIN live l ON l.id = c.registration_id
    WHERE l.umr_key IS NOT NULL
  ),
  lifetime AS (
    SELECT
      l.umr_key,
      ROUND(SUM(l.bill_amount), 2) AS lifetime_bill,
      COUNT(*)::bigint AS lifetime_visits
    FROM live l
    JOIN ever_umr e ON e.umr_key = l.umr_key
    GROUP BY l.umr_key
  ),
  range_regs AS (
    SELECT l.*
    FROM live l
    WHERE l.created_at >= p_from
      AND l.created_at <= p_to
      AND (
        l.umr_key IN (SELECT ever_umr.umr_key FROM ever_umr)
        OR l.id IN (SELECT combo_regs.registration_id FROM combo_regs)
      )
  ),
  range_cancelled AS (
    SELECT
      r.id AS registration_id,
      CASE
        WHEN jsonb_typeof(elem) = 'string' THEN NULLIF(trim(both '"' from elem::text), '')
        ELSE NULLIF(trim(COALESCE(elem->>'test_id', elem->>'id', '')), '')
      END AS cancel_id
    FROM range_regs r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.cancelled_tests) = 'array' THEN r.cancelled_tests ELSE '[]'::jsonb END
    ) AS elem
  ),
  range_lines AS (
    SELECT
      r.id AS registration_id,
      NULLIF(trim(COALESCE(elem->>'test_id', '')), '') AS line_id,
      COALESCE(NULLIF(trim(COALESCE(elem->>'test_name', '')), ''), '') AS line_name,
      CASE
        WHEN elem ? 'discounted_price'
          AND NULLIF(trim(COALESCE(elem->>'discounted_price', '')), '') IS NOT NULL
          THEN COALESCE((elem->>'discounted_price')::numeric, 0)
        ELSE GREATEST(
          0,
          COALESCE((elem->>'price')::numeric, 0) - COALESCE((elem->>'discount')::numeric, 0)
        )
      END AS line_net
    FROM range_regs r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.tests) = 'array' THEN r.tests ELSE '[]'::jsonb END
    ) AS elem
    WHERE NULLIF(trim(COALESCE(elem->>'test_id', '')), '') IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM range_cancelled c
        WHERE c.registration_id = r.id
          AND c.cancel_id = NULLIF(trim(COALESCE(elem->>'test_id', '')), '')
      )
  ),
  range_marked AS (
    SELECT
      l.registration_id,
      l.line_net,
      (
        l.line_id IN (SELECT combo_ids.id FROM combo_ids)
        OR regexp_replace(lower(l.line_name), '[^a-z0-9]', '', 'g') = 'combo99'
      ) AS is_combo99
    FROM range_lines l
  ),
  range_counts AS (
    SELECT
      m.registration_id,
      COUNT(*) FILTER (WHERE m.is_combo99) AS combo_qty,
      COUNT(*) FILTER (WHERE NOT m.is_combo99) AS other_test_count,
      COALESCE(SUM(m.line_net) FILTER (WHERE m.is_combo99), 0) AS combo_amount
    FROM range_marked m
    GROUP BY m.registration_id
  )
  SELECT
    r.id::text,
    COALESCE(NULLIF(trim(r.invoice_number), ''), '?'),
    COALESCE(NULLIF(trim(r.patient_name), ''), '?'),
    r.title,
    COALESCE(r.umr_key, ''),
    r.created_at::text,
    to_char((r.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
    COALESCE(rc.combo_qty, 0),
    COALESCE(rc.other_test_count, 0),
    ROUND(r.bill_amount, 2),
    CASE
      WHEN r.umr_key IS NULL THEN ROUND(r.bill_amount, 2)
      ELSE COALESCE(lt.lifetime_bill, ROUND(r.bill_amount, 2))
    END,
    CASE
      WHEN r.umr_key IS NULL THEN 1::bigint
      ELSE COALESCE(lt.lifetime_visits, 1)
    END,
    LEAST(
      GREATEST(COALESCE(rc.combo_amount, 0), 0),
      GREATEST(ROUND(r.bill_amount, 2), 0)
    ),
    EXISTS (
      SELECT 1
      FROM live earlier
      WHERE r.umr_key IS NOT NULL
        AND earlier.umr_key = r.umr_key
        AND (
          earlier.created_at < r.created_at
          OR (earlier.created_at = r.created_at AND earlier.id < r.id)
        )
    )
  FROM range_regs r
  LEFT JOIN range_counts rc ON rc.registration_id = r.id
  LEFT JOIN lifetime lt ON lt.umr_key = r.umr_key
  WHERE COALESCE(rc.combo_qty, 0) > 0 OR r.umr_key IS NOT NULL
  ORDER BY r.created_at;
END;
$fn$;

REVOKE ALL ON FUNCTION public.dashboard_combo99_lifetime() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dashboard_combo99_bills(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dashboard_combo99_lifetime() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dashboard_combo99_bills(timestamptz, timestamptz) TO anon, authenticated, service_role;

-- 4. Abnormal sync reads a stored extract instead of unpacking every report JSON.
CREATE TABLE IF NOT EXISTS public.approved_report_abnormal_results (
  id bigserial PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES public.approved_reports(id) ON DELETE CASCADE,
  registration_id uuid,
  invoice_number text,
  umr_number text,
  mobile_number text,
  visit_type text,
  is_held boolean,
  parameter_name text NOT NULL,
  result_value text,
  reference_range text,
  result_date timestamptz
);

CREATE INDEX IF NOT EXISTS idx_ar_abnormal_invoice
  ON public.approved_report_abnormal_results (invoice_number);
CREATE INDEX IF NOT EXISTS idx_ar_abnormal_report
  ON public.approved_report_abnormal_results (report_id);
CREATE INDEX IF NOT EXISTS idx_ar_abnormal_param
  ON public.approved_report_abnormal_results (lower(btrim(parameter_name)));

ALTER TABLE public.approved_report_abnormal_results ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_all_approved_report_abnormal_results ON public.approved_report_abnormal_results;
CREATE POLICY staff_all_approved_report_abnormal_results
  ON public.approved_report_abnormal_results
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS anon_all_approved_report_abnormal_results ON public.approved_report_abnormal_results;
CREATE POLICY anon_all_approved_report_abnormal_results
  ON public.approved_report_abnormal_results
  FOR ALL TO anon USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.refresh_approved_report_abnormal_results()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.approved_report_abnormal_results WHERE report_id = NEW.id;
  INSERT INTO public.approved_report_abnormal_results (
    report_id, registration_id, invoice_number, umr_number, mobile_number,
    visit_type, is_held, parameter_name, result_value, reference_range, result_date
  )
  SELECT
    NEW.id,
    NEW.registration_id,
    NEW.invoice_number,
    NEW.umr_number,
    NEW.mobile_number,
    NEW.visit_type,
    NEW.is_held,
    trim(elem->>'parameter_name'),
    COALESCE(elem->>'result_value', ''),
    COALESCE(elem->>'reference_range', ''),
    COALESCE(NEW.approval_date, NEW.test_date, NEW.sample_collection_date)
  FROM jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(COALESCE(NEW.test_results, '[]'::jsonb)) = 'array'
        THEN COALESCE(NEW.test_results, '[]'::jsonb)
      ELSE '[]'::jsonb
    END
  ) AS elem
  WHERE NULLIF(trim(COALESCE(elem->>'parameter_name', '')), '') IS NOT NULL
    AND lower(trim(COALESCE(elem->>'flag', ''))) IN ('h', 'l', 'a', 'x', 'high', 'low');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_refresh_approved_report_abnormal_results ON public.approved_reports;
CREATE TRIGGER trg_refresh_approved_report_abnormal_results
AFTER INSERT OR UPDATE OF test_results, is_held, visit_type, umr_number, mobile_number, invoice_number, approval_date, test_date, sample_collection_date, registration_id
ON public.approved_reports
FOR EACH ROW
EXECUTE FUNCTION public.refresh_approved_report_abnormal_results();

INSERT INTO public.approved_report_abnormal_results (
  report_id, registration_id, invoice_number, umr_number, mobile_number,
  visit_type, is_held, parameter_name, result_value, reference_range, result_date
)
SELECT
  r.id,
  r.registration_id,
  r.invoice_number,
  r.umr_number,
  r.mobile_number,
  r.visit_type,
  r.is_held,
  trim(elem->>'parameter_name'),
  COALESCE(elem->>'result_value', ''),
  COALESCE(elem->>'reference_range', ''),
  COALESCE(r.approval_date, r.test_date, r.sample_collection_date)
FROM public.approved_reports r
CROSS JOIN LATERAL jsonb_array_elements(
  CASE
    WHEN jsonb_typeof(COALESCE(r.test_results, '[]'::jsonb)) = 'array'
      THEN COALESCE(r.test_results, '[]'::jsonb)
    ELSE '[]'::jsonb
  END
) AS elem
WHERE NULLIF(trim(COALESCE(elem->>'parameter_name', '')), '') IS NOT NULL
  AND lower(trim(COALESCE(elem->>'flag', ''))) IN ('h', 'l', 'a', 'x', 'high', 'low')
  AND NOT EXISTS (
    SELECT 1 FROM public.approved_report_abnormal_results x WHERE x.report_id = r.id
  );

CREATE OR REPLACE FUNCTION public.desktop_abnormal_results(
  p_names text[],
  p_from timestamptz,
  p_after_invoice text
)
RETURNS TABLE (
  umr_number text,
  mobile_number text,
  parameter_name text,
  result_value text,
  reference_range text,
  result_date timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    r.umr_number,
    r.mobile_number,
    trim(r.parameter_name),
    COALESCE(r.result_value, ''),
    COALESCE(r.reference_range, ''),
    r.result_date
  FROM public.approved_report_abnormal_results r
  WHERE COALESCE(r.is_held, false) = false
    AND COALESCE(r.invoice_number, '') > COALESCE(p_after_invoice, '2608100018')
    AND (p_from IS NULL OR r.result_date >= p_from)
    AND lower(trim(COALESCE(r.visit_type, ''))) <> 'pickup_point'
    AND COALESCE(trim(r.umr_number), '') <> ''
    AND lower(trim(r.parameter_name)) IN (
      SELECT lower(trim(n)) FROM unnest(COALESCE(p_names, ARRAY[]::text[])) AS n
      WHERE trim(n) <> ''
    );
$$;

REVOKE ALL ON FUNCTION public.desktop_abnormal_results(text[], timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.desktop_abnormal_results(text[], timestamptz, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.desktop_abnormal_results(text[], timestamptz, text) TO service_role;

-- 5. Drop duplicate nightly cleanup jobs. Jobs 6 and 7 already do the same work.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule('estimates-abandoned-cleanup');
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    BEGIN
      PERFORM cron.unschedule('lims-test-orders-retention');
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;
END $$;
