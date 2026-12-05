/**
 * Data loading for the LIMS Processing tab (tube → machine routing).
 * Reuses Results Entry candidate IDs; does not alter Workflow pipeline.
 */
import { supabase } from "@/integrations/supabase/client";
import { fetchAllByIds } from "@/lib/fetchAllRows";
import { PATIENT_RESULTS_SELECT_RESULTS } from "@/lib/patientResultsSelect";
import {
  fetchResultsEntryCandidateIds,
  fetchFilteredSortedIds,
} from "@/lib/limsPendingCandidates";
import {
  addDaysToDayString,
  localDayString,
} from "@/lib/workflowWorksheet";
import {
  buildProcessingBoard,
  type ProcessingBoard,
} from "@/lib/processingBoard";
import {
  DEFAULT_PROCESSING_MACHINE_HIERARCHY,
  parseProcessingHierarchy,
  PROCESSING_HIERARCHY_SETTING_KEY,
  serializeProcessingHierarchy,
} from "@/lib/processingHierarchy";
import {
  WORKFLOW_CANDIDATE_CAP,
  WORKFLOW_PARAM_SELECT,
  WORKFLOW_REG_SELECT,
  WORKFLOW_SNIP_SELECT,
  WORKFLOW_TEST_SELECT,
} from "@/lib/workflowFetch";
import { sampleIdForTube } from "@/lib/limsOrderGeneration";

export const PROCESSING_TUBE_SELECT =
  "id, registration_id, status, accepted_at, suffix, sample_type, tube_type, tube_color, sample_uid, test_ids, test_names";

export { WORKFLOW_CANDIDATE_CAP as PROCESSING_CANDIDATE_CAP };

export type ProcessingBundle = {
  registrations: any[];
  tubes: any[];
  patientResults: any[];
  testsMap: Record<string, any>;
  testParamsMap: Record<string, any[]>;
  snips: any[];
  hierarchy: string[];
  orders: any[];
  interfaceLogs: any[];
};

export async function fetchProcessingHierarchy(): Promise<string[]> {
  const { data, error } = await supabase
    .from("app_settings")
    .select("setting_value")
    .eq("setting_key", PROCESSING_HIERARCHY_SETTING_KEY)
    .maybeSingle();
  if (error) {
    console.warn("[processing] hierarchy load failed", error.message);
    return [...DEFAULT_PROCESSING_MACHINE_HIERARCHY];
  }
  return parseProcessingHierarchy(data?.setting_value);
}

export async function saveProcessingHierarchy(names: string[]): Promise<void> {
  const value = serializeProcessingHierarchy(names);
  const { data: existing } = await supabase
    .from("app_settings")
    .select("id")
    .eq("setting_key", PROCESSING_HIERARCHY_SETTING_KEY)
    .maybeSingle();
  if (existing?.id) {
    const { error } = await supabase
      .from("app_settings")
      .update({ setting_value: value, updated_at: new Date().toISOString() } as any)
      .eq("setting_key", PROCESSING_HIERARCHY_SETTING_KEY);
    if (error) throw error;
  } else {
    const { error } = await supabase.from("app_settings").insert({
      setting_key: PROCESSING_HIERARCHY_SETTING_KEY,
      setting_value: value,
    } as any);
    if (error) throw error;
  }
}

/** Distinct instrument names from tests master (for settings merge). */
export async function fetchDiscoveredInstrumentNames(): Promise<string[]> {
  const { data, error } = await supabase
    .from("tests")
    .select("instrument_name")
    .not("instrument_name", "is", null);
  if (error) throw error;
  const set = new Set<string>();
  for (const row of data || []) {
    const n = String((row as any).instrument_name || "").trim();
    if (n) set.add(n);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export async function fetchProcessingBundle(regIds: string[]): Promise<ProcessingBundle> {
  const hierarchy = await fetchProcessingHierarchy();
  if (!regIds.length) {
    return {
      registrations: [],
      tubes: [],
      patientResults: [],
      testsMap: {},
      testParamsMap: {},
      snips: [],
      hierarchy,
      orders: [],
      interfaceLogs: [],
    };
  }

  const [registrations, tubes, patientResults, snips] = await Promise.all([
    fetchAllByIds<any>("patient_registrations", WORKFLOW_REG_SELECT, "id", regIds),
    fetchAllByIds<any>("sample_tubes", PROCESSING_TUBE_SELECT, "registration_id", regIds, {
      eq: { status: "accepted" },
    }),
    fetchAllByIds<any>(
      "patient_results",
      PATIENT_RESULTS_SELECT_RESULTS,
      "registration_id",
      regIds,
    ),
    fetchAllByIds<any>("outsourced_test_snips", WORKFLOW_SNIP_SELECT, "registration_id", regIds),
  ]);

  // Interface orders + query/result logs keyed by analyzer sample_id (invoice ± suffix)
  const sampleIds = new Set<string>();
  const regsById = new Map(registrations.map((r) => [r.id, r]));
  for (const tube of tubes) {
    const reg = regsById.get(tube.registration_id);
    if (!reg) continue;
    const invoice = String(reg.invoice_number || "").trim();
    if (!invoice) continue;
    sampleIds.add(sampleIdForTube(invoice, tube.suffix));
    // Also include bare invoice — some machines query without suffix
    sampleIds.add(invoice);
  }
  const sampleIdList = [...sampleIds];
  const [orders, interfaceLogs] = sampleIdList.length
    ? await Promise.all([
        fetchAllByIds<any>(
          "lims_test_orders",
          "id, sample_id, status, tests, updated_at",
          "sample_id",
          sampleIdList,
        ),
        fetchAllByIds<any>(
          "lims_interface_logs",
          "id, sample_id, machine_id, direction, event_type, created_at",
          "sample_id",
          sampleIdList,
        ),
      ])
    : [[], []];

  const testIdSet = new Set<string>();
  for (const tube of tubes) {
    for (const id of Array.isArray(tube.test_ids) ? tube.test_ids : []) {
      if (id) testIdSet.add(String(id));
    }
  }
  const testIds = [...testIdSet];

  const testsRows =
    testIds.length > 0
      ? await fetchAllByIds<any>("tests", WORKFLOW_TEST_SELECT, "id", testIds)
      : [];
  const testsMap: Record<string, any> = {};
  for (const t of testsRows) testsMap[t.id] = t;

  const testParamsMap: Record<string, any[]> = {};
  if (testIds.length > 0) {
    const tpRows = await fetchAllByIds<any>(
      "test_parameters",
      WORKFLOW_PARAM_SELECT,
      "test_id",
      testIds,
    );
    for (const tp of tpRows) {
      if (!testParamsMap[tp.test_id]) testParamsMap[tp.test_id] = [];
      testParamsMap[tp.test_id].push(tp);
    }
    for (const id of Object.keys(testParamsMap)) {
      testParamsMap[id].sort(
        (a, b) => (a.display_order ?? 9999) - (b.display_order ?? 9999),
      );
    }
  }

  return {
    registrations,
    tubes,
    patientResults,
    testsMap,
    testParamsMap,
    snips,
    hierarchy,
    orders,
    interfaceLogs,
  };
}

export async function fetchProcessingBoardForIds(
  regIds: string[],
  opts: {
    acceptedFromDay?: string | null;
    acceptedToDay?: string | null;
    includeRepeat?: boolean;
  } = {},
): Promise<{
  board: ProcessingBoard;
  bundle: ProcessingBundle;
  capped: boolean;
  totalCandidates: number;
}> {
  const totalCandidates = regIds.length;
  const capped = regIds.length > WORKFLOW_CANDIDATE_CAP;
  const ids = capped ? regIds.slice(0, WORKFLOW_CANDIDATE_CAP) : regIds;
  const bundle = await fetchProcessingBundle(ids);
  const board = buildProcessingBoard({
    ...bundle,
    acceptedFromDay: opts.acceptedFromDay,
    acceptedToDay: opts.acceptedToDay,
    includeRepeat: opts.includeRepeat ?? false,
  });
  return { board, bundle, capped, totalCandidates };
}

/** Tube count for LIMS Processing tab badge. */
export async function fetchProcessingTubeCount(
  opts: {
    acceptedFromDay?: string | null;
    acceptedToDay?: string | null;
    includeRepeat?: boolean;
  } = {},
): Promise<number> {
  const from = opts.acceptedFromDay ?? addDaysToDayString(localDayString(), -1);
  const to = opts.acceptedToDay ?? localDayString();
  const candidates = await fetchResultsEntryCandidateIds();
  let ids = await fetchFilteredSortedIds(candidates, "");
  if (ids.length > WORKFLOW_CANDIDATE_CAP) {
    ids = ids.slice(0, WORKFLOW_CANDIDATE_CAP);
  }
  const { board } = await fetchProcessingBoardForIds(ids, {
    acceptedFromDay: from,
    acceptedToDay: to,
    includeRepeat: opts.includeRepeat ?? false,
  });
  return board.totalTubes;
}
