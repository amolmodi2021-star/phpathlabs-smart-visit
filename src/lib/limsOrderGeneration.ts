import type { SupabaseClient } from "@supabase/supabase-js";

export type LimsOrderTest = {
  code: string;
  name: string;
  unit: string;
  machine_id: string;
  status: "pending";
};

export type TestParamInterfaceInfo = {
  params: Array<{ code: string; name: string; machine_id: string; unit: string }>;
  hasAnyParam: boolean;
};

export type TubeForOrder = {
  suffix?: string | null;
  test_ids?: string[] | null;
};

/** Build analyzer-facing tests for one tube from master maps. */
export function buildOrderTestsForTube(
  testIds: string[],
  testsMap: Record<string, { test_code?: string; test_name?: string; machine_id?: string | null }>,
  testParamData: Record<string, TestParamInterfaceInfo>,
  cancelledIds: Set<string> = new Set()
): LimsOrderTest[] {
  const orderTests: LimsOrderTest[] = [];
  const activeTestIds = (testIds || []).filter((id) => id && !cancelledIds.has(id));

  for (const testId of activeTestIds) {
    const testInfo = testsMap[testId] || {};
    const paramData = testParamData[testId];
    if (paramData && paramData.params.length > 0) {
      for (const p of paramData.params) {
        orderTests.push({
          code: p.code,
          name: p.name,
          unit: p.unit,
          machine_id: p.machine_id || testInfo.machine_id || "",
          status: "pending",
        });
      }
    } else if (paramData && paramData.hasAnyParam) {
      // Parameters exist but none are interface-flagged — skip (manual/calculated only).
      continue;
    } else {
      orderTests.push({
        code: testInfo.test_code || "",
        name: testInfo.test_name || "",
        unit: "",
        machine_id: testInfo.machine_id || "",
        status: "pending",
      });
    }
  }

  return orderTests;
}

export function sampleIdForTube(invoiceNumber: string, suffix?: string | null): string {
  const s = (suffix || "").trim();
  return s ? `${invoiceNumber}${s}` : String(invoiceNumber);
}

function cancelledIdSet(cancelledTests: unknown): Set<string> {
  const list = Array.isArray(cancelledTests) ? cancelledTests : [];
  return new Set(
    list
      .map((item: any) => (typeof item === "string" ? item : item?.test_id))
      .filter(Boolean)
  );
}

async function getSupabase() {
  const { supabase } = await import("@/integrations/supabase/client");
  return supabase as SupabaseClient;
}

/** Load test + interface-parameter maps for the given test IDs (avoids stale UI cache / 1000-row caps). */
export async function loadInterfaceMapsForTests(testIds: string[]): Promise<{
  testsMap: Record<string, any>;
  testParamData: Record<string, TestParamInterfaceInfo>;
}> {
  const unique = [...new Set(testIds.filter(Boolean))];
  const testsMap: Record<string, any> = {};
  const testParamData: Record<string, TestParamInterfaceInfo> = {};
  if (unique.length === 0) return { testsMap, testParamData };

  const supabase = await getSupabase();
  const { data: tests, error: testsErr } = await supabase
    .from("tests")
    .select("id, test_name, test_code, machine_id")
    .in("id", unique);
  if (testsErr) throw testsErr;
  for (const t of tests || []) testsMap[t.id] = t;

  const { data: params, error: paramsErr } = await supabase
    .from("test_parameters")
    .select("test_id, parameter_id, report_test_parameters(param_code, parameter_name, send_for_interface, machine_id, unit)")
    .in("test_id", unique);
  if (paramsErr) throw paramsErr;

  for (const tp of params || []) {
    const p = (tp as any).report_test_parameters;
    if (!p || !tp.test_id) continue;
    if (!testParamData[tp.test_id]) testParamData[tp.test_id] = { params: [], hasAnyParam: false };
    testParamData[tp.test_id].hasAnyParam = true;
    if (p.send_for_interface) {
      testParamData[tp.test_id].params.push({
        code: p.param_code,
        name: p.parameter_name,
        machine_id: p.machine_id || "",
        unit: p.unit || "",
      });
    }
  }

  return { testsMap, testParamData };
}

export type CreateLimsOrdersResult = {
  created: number;
  updated: number;
  sampleIds: string[];
  skipped: number;
  addedTests: number;
};

function orderTestKey(t: { code?: string; machine_id?: string }): string {
  return `${String(t.code || "")}||${String(t.machine_id || "")}`;
}

/** Merge incoming analyzer tests into an existing order row without wiping result statuses. */
export function mergeOrderTests(
  existingTests: Array<Record<string, unknown>>,
  incoming: LimsOrderTest[],
): { tests: Array<Record<string, unknown>>; added: number } {
  const merged = Array.isArray(existingTests) ? [...existingTests] : [];
  const seen = new Set(
    merged.map((t) => orderTestKey(t as { code?: string; machine_id?: string })),
  );
  let added = 0;
  for (const t of incoming) {
    const key = orderTestKey(t);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...t });
    added += 1;
  }
  return { tests: merged, added };
}

/**
 * Insert or merge lims_test_orders for accepted tubes. Fetches fresh master data so
 * acceptance does not depend on Sample Acceptance React Query caches.
 *
 * - Multiple tubes that share the same sample_id (invoice sticker, no suffix) are
 *   merged into one analyzer order.
 * - If a pending/in_progress order already exists for that sample_id, append any
 *   missing interface tests (PLAIN after EDTA, urine after chemistry, etc.).
 * - Does not create a second order for the same sample_id while one is open.
 */
export async function createLimsOrdersForAcceptedTubes(args: {
  invoiceNumber: string;
  patientName: string;
  cancelledTests?: unknown;
  tubes: TubeForOrder[];
}): Promise<CreateLimsOrdersResult> {
  const invoiceNumber = String(args.invoiceNumber || "").trim();
  if (!invoiceNumber) {
    throw new Error("Cannot create interface orders without invoice number");
  }

  const allTestIds = args.tubes.flatMap((t) => t.test_ids || []);
  const { testsMap, testParamData } = await loadInterfaceMapsForTests(allTestIds);
  const cancelledIds = cancelledIdSet(args.cancelledTests);
  const supabase = await getSupabase();

  // Merge tubes that resolve to the same analyzer barcode / sample_id.
  const bySampleId = new Map<string, LimsOrderTest[]>();
  for (const tube of args.tubes) {
    const orderTests = buildOrderTestsForTube(
      tube.test_ids || [],
      testsMap,
      testParamData,
      cancelledIds,
    );
    if (orderTests.length === 0) continue;
    const sampleId = sampleIdForTube(invoiceNumber, tube.suffix);
    const existing = bySampleId.get(sampleId) || [];
    const seen = new Set(existing.map((t) => orderTestKey(t)));
    for (const t of orderTests) {
      const key = orderTestKey(t);
      if (seen.has(key)) continue;
      seen.add(key);
      existing.push(t);
    }
    bySampleId.set(sampleId, existing);
  }

  const sampleIds: string[] = [];
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let addedTests = 0;

  for (const [sampleId, orderTests] of bySampleId) {
    if (orderTests.length === 0) continue;

    const { data: existingOrders, error: existingErr } = await supabase
      .from("lims_test_orders")
      .select("id, tests, status")
      .eq("sample_id", sampleId)
      .order("created_at", { ascending: false })
      .limit(10);
    if (existingErr) throw existingErr;

    const openOrder = (existingOrders || []).find(
      (o: any) => o.status === "pending" || o.status === "in_progress",
    ) as { id: string; tests: Array<Record<string, unknown>> | null } | undefined;

    if (openOrder) {
      const { tests: mergedTests, added } = mergeOrderTests(openOrder.tests || [], orderTests);
      if (added === 0) {
        skipped += 1;
        continue;
      }
      const { error } = await supabase
        .from("lims_test_orders")
        .update({ tests: mergedTests })
        .eq("id", openOrder.id);
      if (error) throw error;
      updated += 1;
      addedTests += added;
      sampleIds.push(sampleId);
      continue;
    }

    // Do not open a second order when this sample_id already finished on the analyzer.
    if ((existingOrders || []).some((o: any) => o.status === "completed")) {
      skipped += 1;
      continue;
    }

    const { error } = await supabase.from("lims_test_orders").insert({
      sample_id: sampleId,
      patient_name: args.patientName,
      tests: orderTests,
      status: "pending",
    });
    if (error) throw error;
    created += 1;
    addedTests += orderTests.length;
    sampleIds.push(sampleId);
  }

  return { created, updated, sampleIds, skipped, addedTests };
}
