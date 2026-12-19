-- Cut remaining PHPL Micro load without changing LIMS queues, search, or workflow.
-- 1. Drop unused high-churn tables from supabase_realtime. Current screens still
--    subscribe to notify/settings/WhatsApp/home-visit/estimate/test/template tables.
-- 2. Rewrite Outsourced and Dispatch queue RPCs as set lookups. Returned IDs stay
--    the same, including Dispatch sort order and All Approved awaiting-collection rules.
-- 3. Keep the 30-day Results Entry plan, and use indexed coverage checks plus
--    extra work_mem only for Show older pending.
-- 4. Add trigram indexes so partial mobile / WhatsApp ILIKE search stays the same
--    and no longer seq-scans patient_master.

DO $$
DECLARE
  t text;
  tables_to_drop text[] := ARRAY[
    'patient_results',
    'patient_registrations',
    'sample_tubes',
    'approved_reports',
    'outsourced_test_snips'
  ];
BEGIN
  FOREACH t IN ARRAY tables_to_drop LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_pm_mobile_trgm
  ON public.patient_master USING gin (mobile_number gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_pr_mobile_trgm
  ON public.patient_registrations USING gin (mobile_number gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_estimates_whatsapp_trgm
  ON public.estimates USING gin (whatsapp_number gin_trgm_ops);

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
  active_snip_regs AS (
    SELECT DISTINCT registration_id
    FROM public.outsourced_test_snips
    WHERE outsource_status IN ('pending', 'sent', 'results_saved')
      AND registration_id IS NOT NULL
  ),
  accepted_outsourced AS (
    SELECT DISTINCT st.registration_id, tid
    FROM public.sample_tubes st
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(st.test_ids, '[]'::jsonb)) AS tid
    INNER JOIN outsourced_tests ot ON ot.test_id = tid
    WHERE st.status = 'accepted'
      AND tid IS NOT NULL
      AND tid <> ''
      AND st.registration_id IS NOT NULL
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
    SELECT DISTINCT registration_id, test_id::text AS test_id
    FROM public.patient_results
    WHERE registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted_outsourced))
      AND status IN (
        'entered', 'results_entered', 'verified', 'approved', 'dispatched'
      )
      AND test_id IS NOT NULL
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

  IF v_mode = 'all' THEN
    RETURN COALESCE(
      (
        SELECT array_agg(pr.id ORDER BY pr.is_stat DESC NULLS LAST, pr.invoice_number DESC)
        FROM public.patient_registrations pr
        WHERE (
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
      ),
      ARRAY[]::uuid[]
    );
  END IF;

  RETURN COALESCE(
    (
      WITH filtered AS (
        SELECT pr.id, pr.is_stat, pr.invoice_number, pr.status, pr.cancelled_tests
        FROM public.patient_registrations pr
        WHERE COALESCE(pr.bill_cancelled, false) = false
          AND COALESCE(pr.status, '') IS DISTINCT FROM 'cancelled'
          AND COALESCE(pr.status, '') IS DISTINCT FROM 'dispatched'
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
      ),
      filtered_ids AS (
        SELECT ARRAY(SELECT id FROM filtered) AS ids
      ),
      cancelled AS (
        SELECT DISTINCT f.id AS registration_id,
          NULLIF(BTRIM(COALESCE(e->>'test_id', e->>'id', e#>>'{}')), '')::uuid AS tid
        FROM filtered f
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(f.cancelled_tests, '[]'::jsonb)) e
      ),
      leafs AS (
        SELECT DISTINCT x.registration_id, x.tid
        FROM (
          SELECT st.registration_id, NULLIF(BTRIM(tid_txt), '')::uuid AS tid
          FROM public.sample_tubes st
          CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(st.test_ids, '[]'::jsonb)) AS tid_txt
          WHERE st.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])

          UNION

          SELECT r.registration_id, r.test_id AS tid
          FROM public.patient_results r
          WHERE r.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
            AND r.test_id IS NOT NULL

          UNION

          SELECT s.registration_id, s.test_id AS tid
          FROM public.outsourced_test_snips s
          WHERE s.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
            AND s.test_id IS NOT NULL
        ) x
        WHERE x.tid IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM cancelled c
            WHERE c.registration_id = x.registration_id
              AND c.tid = x.tid
          )
      ),
      dispatched AS (
        SELECT DISTINCT r.registration_id, r.test_id AS tid
        FROM public.patient_results r
        WHERE r.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
          AND r.status = 'dispatched'
          AND r.test_id IS NOT NULL
        UNION
        SELECT DISTINCT s.registration_id, s.test_id
        FROM public.outsourced_test_snips s
        WHERE s.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
          AND s.outsource_status = 'dispatched'
          AND s.test_id IS NOT NULL
      ),
      approved_ready AS (
        SELECT l.registration_id, l.tid
        FROM leafs l
        WHERE NOT EXISTS (
            SELECT 1 FROM dispatched d
            WHERE d.registration_id = l.registration_id AND d.tid = l.tid
          )
          AND (
            EXISTS (
              SELECT 1 FROM public.patient_results r
              WHERE r.registration_id = l.registration_id
                AND r.test_id = l.tid
                AND r.status = 'approved'
            )
            OR EXISTS (
              SELECT 1 FROM public.outsourced_test_snips s
              WHERE s.registration_id = l.registration_id
                AND s.test_id = l.tid
                AND s.outsource_status = 'approved'
            )
          )
      ),
      progressed_results AS (
        SELECT DISTINCT r.registration_id, r.test_id AS tid
        FROM public.patient_results r
        WHERE r.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
          AND r.test_id IS NOT NULL
          AND r.status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
      ),
      progressed_snips AS (
        SELECT DISTINCT s.registration_id, s.test_id AS tid
        FROM public.outsourced_test_snips s
        WHERE s.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
          AND s.test_id IS NOT NULL
          AND COALESCE(s.outsource_status, '') IN (
            'sent', 'results_entered', 'results_saved', 'verified', 'approved', 'dispatched'
          )
      ),
      collected_tubes AS (
        SELECT DISTINCT st.registration_id, NULLIF(BTRIM(tid_txt), '')::uuid AS tid
        FROM public.sample_tubes st
        CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(st.test_ids, '[]'::jsonb)) AS tid_txt
        WHERE st.registration_id = ANY ((SELECT ids FROM filtered_ids)::uuid[])
          AND st.status IN ('collected', 'accepted')
      ),
      awaits_collection AS (
        SELECT l.registration_id, l.tid
        FROM leafs l
        WHERE NOT EXISTS (
            SELECT 1 FROM approved_ready ar
            WHERE ar.registration_id = l.registration_id AND ar.tid = l.tid
          )
          AND NOT EXISTS (
            SELECT 1 FROM dispatched d
            WHERE d.registration_id = l.registration_id AND d.tid = l.tid
          )
          AND NOT EXISTS (
            SELECT 1 FROM progressed_results pr
            WHERE pr.registration_id = l.registration_id AND pr.tid = l.tid
          )
          AND NOT EXISTS (
            SELECT 1 FROM progressed_snips ps
            WHERE ps.registration_id = l.registration_id AND ps.tid = l.tid
          )
          AND NOT EXISTS (
            SELECT 1 FROM collected_tubes ct
            WHERE ct.registration_id = l.registration_id AND ct.tid = l.tid
          )
      )
      SELECT array_agg(f.id ORDER BY f.is_stat DESC NULLS LAST, f.invoice_number DESC)
      FROM filtered f
      WHERE (
          v_mode = 'pending_dispatch'
          AND EXISTS (SELECT 1 FROM leafs l WHERE l.registration_id = f.id)
          AND EXISTS (
            SELECT 1 FROM leafs l
            WHERE l.registration_id = f.id
              AND NOT EXISTS (
                SELECT 1 FROM dispatched d
                WHERE d.registration_id = l.registration_id AND d.tid = l.tid
              )
          )
        )
        OR (
          v_mode = 'all_approved'
          AND EXISTS (SELECT 1 FROM leafs l WHERE l.registration_id = f.id)
          AND EXISTS (SELECT 1 FROM approved_ready ar WHERE ar.registration_id = f.id)
          AND NOT EXISTS (
            SELECT 1 FROM leafs l
            WHERE l.registration_id = f.id
              AND NOT EXISTS (
                SELECT 1 FROM approved_ready ar
                WHERE ar.registration_id = l.registration_id AND ar.tid = l.tid
              )
              AND NOT EXISTS (
                SELECT 1 FROM dispatched d
                WHERE d.registration_id = l.registration_id AND d.tid = l.tid
              )
              AND NOT EXISTS (
                SELECT 1 FROM awaits_collection ac
                WHERE ac.registration_id = l.registration_id AND ac.tid = l.tid
              )
          )
        )
        OR (
          v_mode = 'partially_approved'
          AND EXISTS (SELECT 1 FROM approved_ready ar WHERE ar.registration_id = f.id)
          AND EXISTS (
            SELECT 1 FROM leafs l
            WHERE l.registration_id = f.id
              AND NOT EXISTS (
                SELECT 1 FROM approved_ready ar
                WHERE ar.registration_id = l.registration_id AND ar.tid = l.tid
              )
              AND NOT EXISTS (
                SELECT 1 FROM dispatched d
                WHERE d.registration_id = l.registration_id AND d.tid = l.tid
              )
              AND NOT EXISTS (
                SELECT 1 FROM awaits_collection ac
                WHERE ac.registration_id = l.registration_id AND ac.tid = l.tid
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

REVOKE ALL ON FUNCTION public.lims_dispatch_filter_ids(text, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_dispatch_filter_ids(text, text, timestamptz, timestamptz) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.lims_results_entry_candidate_ids(
  p_include_older boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(p_include_older, false) THEN
    PERFORM set_config('work_mem', '8MB', true);
    RETURN (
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
      tracked_snips AS (
        SELECT DISTINCT os.registration_id, os.test_id::text AS test_id
        FROM public.outsourced_test_snips os
        WHERE os.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted))
          AND os.outsource_status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
      ),
      uncovered AS (
        SELECT DISTINCT tp.registration_id, tp.test_id, tp.accepted_at, tp.tube_created_at
        FROM test_params tp
        WHERE NOT EXISTS (
            SELECT 1
            FROM tracked_snips ts
            WHERE ts.registration_id = tp.registration_id
              AND ts.test_id = tp.test_id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.patient_results pr
            WHERE pr.registration_id = tp.registration_id
              AND pr.parameter_id = tp.parameter_id
              AND pr.status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
          )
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
        AND x.test_id <> ''
    );
  END IF;

  RETURN (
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
          preg.created_at >= public.lims_queue_cutoff_30d()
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
      AND x.test_id <> ''
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.lims_results_entry_machine_candidate_ids(
  p_instrument text DEFAULT NULL,
  p_include_older boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(p_include_older, false) THEN
    PERFORM set_config('work_mem', '8MB', true);
    RETURN (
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
      tracked_snips AS (
        SELECT DISTINCT os.registration_id, os.test_id::text AS test_id
        FROM public.outsourced_test_snips os
        WHERE os.registration_id = ANY (ARRAY(SELECT DISTINCT registration_id FROM accepted_machine))
          AND os.outsource_status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
      ),
      uncovered AS (
        SELECT DISTINCT tp.registration_id, tp.test_id, tp.accepted_at, tp.tube_created_at
        FROM test_params tp
        WHERE NOT EXISTS (
            SELECT 1
            FROM tracked_snips ts
            WHERE ts.registration_id = tp.registration_id
              AND ts.test_id = tp.test_id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.patient_results pr
            WHERE pr.registration_id = tp.registration_id
              AND pr.parameter_id = tp.parameter_id
              AND pr.status IN ('entered', 'results_entered', 'verified', 'approved', 'dispatched')
          )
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
        AND x.test_id <> ''
    );
  END IF;

  RETURN (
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
          preg.created_at >= public.lims_queue_cutoff_30d()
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
      AND x.test_id <> ''
  );
END;
$$;

REVOKE ALL ON FUNCTION public.lims_results_entry_candidate_ids(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lims_results_entry_machine_candidate_ids(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lims_results_entry_candidate_ids(boolean) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lims_results_entry_machine_candidate_ids(text, boolean) TO anon, authenticated, service_role;
