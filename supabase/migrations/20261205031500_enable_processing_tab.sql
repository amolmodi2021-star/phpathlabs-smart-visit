-- Enable Processing LIMS section for roles that already have Workflow or Results.
DO $$
DECLARE
  r RECORD;
  tabs jsonb;
  lims jsonb;
  sections jsonb;
  new_sections jsonb;
  i int;
  found_anchor boolean;
  found_processing boolean;
  item text;
  inserted boolean;
BEGIN
  FOR r IN SELECT id, permissions FROM public.app_roles LOOP
    tabs := COALESCE(r.permissions->'tabs', '{}'::jsonb);
    lims := tabs->'/lims';
    IF lims IS NULL OR jsonb_typeof(lims) <> 'object' THEN
      CONTINUE;
    END IF;
    sections := lims->'sections';
    IF sections IS NULL OR jsonb_typeof(sections) <> 'array' THEN
      CONTINUE;
    END IF;

    found_anchor := false;
    found_processing := false;
    FOR i IN 0 .. jsonb_array_length(sections) - 1 LOOP
      item := sections->>i;
      IF item = 'workflow' OR item = 'results' THEN
        found_anchor := true;
      END IF;
      IF item = 'processing' THEN
        found_processing := true;
      END IF;
    END LOOP;

    IF found_anchor AND NOT found_processing THEN
      new_sections := '[]'::jsonb;
      inserted := false;
      FOR i IN 0 .. jsonb_array_length(sections) - 1 LOOP
        item := sections->>i;
        new_sections := new_sections || to_jsonb(item);
        IF item = 'workflow' THEN
          new_sections := new_sections || '"processing"'::jsonb;
          inserted := true;
        END IF;
      END LOOP;

      IF NOT inserted THEN
        new_sections := '[]'::jsonb;
        FOR i IN 0 .. jsonb_array_length(sections) - 1 LOOP
          item := sections->>i;
          new_sections := new_sections || to_jsonb(item);
          IF item = 'results' AND NOT inserted THEN
            new_sections := new_sections || '"processing"'::jsonb;
            inserted := true;
          END IF;
        END LOOP;
      END IF;

      IF NOT inserted THEN
        new_sections := sections || '"processing"'::jsonb;
      END IF;

      lims := jsonb_set(lims, '{sections}', new_sections, true);
      tabs := jsonb_set(tabs, '{/lims}', lims, true);
      UPDATE public.app_roles
      SET permissions = jsonb_set(COALESCE(permissions, '{}'::jsonb), '{tabs}', tabs, true)
      WHERE id = r.id;
    END IF;
  END LOOP;
END $$;

-- Seed default processing machine hierarchy if missing.
INSERT INTO public.app_settings (setting_key, setting_value, updated_at)
VALUES (
  'processing_machine_hierarchy',
  '["Thermo Scientific","Snibe Maglumi","Sysmex XP-300","BioRad D-10","B&E CBS-400","Erba ECL 105","Urisys 1100","Others"]',
  now()
)
ON CONFLICT (setting_key) DO NOTHING;
