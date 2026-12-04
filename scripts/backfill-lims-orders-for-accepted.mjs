/**
 * One-shot: ensure lims_test_orders contain interface tests for accepted sample_tubes.
 * Usage: node scripts/backfill-lims-orders-for-accepted.mjs [--since ISO] [--dry-run]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const envText = fs.readFileSync(path.join(root, ".env.production"), "utf8");
const url = (envText.match(/^VITE_SUPABASE_URL=(.*)$/m) || [])[1]?.trim();
const key = (envText.match(/^VITE_SUPABASE_PUBLISHABLE_KEY=(.*)$/m) || [])[1]?.trim();
if (!url || !key) {
  console.error("Missing VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY");
  process.exit(1);
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const sinceIdx = args.indexOf("--since");
const since =
  sinceIdx >= 0 && args[sinceIdx + 1]
    ? args[sinceIdx + 1]
    : new Date(Date.now() - 36 * 3600 * 1000).toISOString();

const supabase = createClient(url, key);

function sampleIdForTube(invoiceNumber, suffix) {
  const s = String(suffix || "").trim();
  return s ? `${invoiceNumber}${s}` : String(invoiceNumber);
}

function orderTestKey(t) {
  return `${String(t.code || "")}||${String(t.machine_id || "")}`;
}

function buildOrderTestsForTube(testIds, testsMap, testParamData, cancelledIds) {
  const orderTests = [];
  for (const testId of (testIds || []).filter((id) => id && !cancelledIds.has(id))) {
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

async function loadInterfaceMapsForTests(testIds) {
  const unique = [...new Set(testIds.filter(Boolean))];
  const testsMap = {};
  const testParamData = {};
  if (!unique.length) return { testsMap, testParamData };

  const { data: tests, error: testsErr } = await supabase
    .from("tests")
    .select("id, test_name, test_code, machine_id")
    .in("id", unique);
  if (testsErr) throw testsErr;
  for (const t of tests || []) testsMap[t.id] = t;

  const { data: params, error: paramsErr } = await supabase
    .from("test_parameters")
    .select(
      "test_id, parameter_id, report_test_parameters(param_code, parameter_name, send_for_interface, machine_id, unit)",
    )
    .in("test_id", unique);
  if (paramsErr) throw paramsErr;

  for (const tp of params || []) {
    const p = tp.report_test_parameters;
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

async function ensureOrdersForReg(reg, tubes) {
  const cancelledIds = new Set(
    (Array.isArray(reg.cancelled_tests) ? reg.cancelled_tests : [])
      .map((item) => (typeof item === "string" ? item : item?.test_id))
      .filter(Boolean),
  );
  const allTestIds = tubes.flatMap((t) => t.test_ids || []);
  const { testsMap, testParamData } = await loadInterfaceMapsForTests(allTestIds);

  const bySampleId = new Map();
  for (const tube of tubes) {
    const orderTests = buildOrderTestsForTube(
      tube.test_ids || [],
      testsMap,
      testParamData,
      cancelledIds,
    );
    if (!orderTests.length) continue;
    const sampleId = sampleIdForTube(reg.invoice_number, tube.suffix);
    const existing = bySampleId.get(sampleId) || [];
    const seen = new Set(existing.map(orderTestKey));
    for (const t of orderTests) {
      const key = orderTestKey(t);
      if (seen.has(key)) continue;
      seen.add(key);
      existing.push(t);
    }
    bySampleId.set(sampleId, existing);
  }

  const summary = { created: 0, updated: 0, skipped: 0, addedTests: 0, sampleIds: [] };

  for (const [sampleId, orderTests] of bySampleId) {
    const { data: existingOrders, error: existingErr } = await supabase
      .from("lims_test_orders")
      .select("id, tests, status")
      .eq("sample_id", sampleId)
      .order("created_at", { ascending: false })
      .limit(10);
    if (existingErr) throw existingErr;

    const openOrder = (existingOrders || []).find(
      (o) => o.status === "pending" || o.status === "in_progress",
    );

    if (openOrder) {
      const merged = Array.isArray(openOrder.tests) ? [...openOrder.tests] : [];
      const seen = new Set(merged.map(orderTestKey));
      let added = 0;
      for (const t of orderTests) {
        const key = orderTestKey(t);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(t);
        added += 1;
      }
      if (added === 0) {
        summary.skipped += 1;
        continue;
      }
      if (!dryRun) {
        const { error } = await supabase
          .from("lims_test_orders")
          .update({ tests: merged })
          .eq("id", openOrder.id);
        if (error) throw error;
      }
      summary.updated += 1;
      summary.addedTests += added;
      summary.sampleIds.push(sampleId);
      continue;
    }

    if ((existingOrders || []).some((o) => o.status === "completed")) {
      summary.skipped += 1;
      continue;
    }

    if (!dryRun) {
      const { error } = await supabase.from("lims_test_orders").insert({
        sample_id: sampleId,
        patient_name: reg.patient_name,
        tests: orderTests,
        status: "pending",
      });
      if (error) throw error;
    }
    summary.created += 1;
    summary.addedTests += orderTests.length;
    summary.sampleIds.push(sampleId);
  }

  return summary;
}

const { data: tubes, error: tubesErr } = await supabase
  .from("sample_tubes")
  .select("id, registration_id, suffix, test_ids, test_names, tube_type, accepted_at")
  .eq("status", "accepted")
  .gte("accepted_at", since)
  .order("accepted_at", { ascending: true })
  .limit(2000);
if (tubesErr) throw tubesErr;

const byReg = new Map();
for (const t of tubes || []) {
  if (!byReg.has(t.registration_id)) byReg.set(t.registration_id, []);
  byReg.get(t.registration_id).push(t);
}

const regIds = [...byReg.keys()];
console.log(`Accepted tubes since ${since}: ${tubes?.length || 0} across ${regIds.length} bills${dryRun ? " (dry-run)" : ""}`);

let totals = { created: 0, updated: 0, skipped: 0, addedTests: 0 };
for (const regId of regIds) {
  const { data: reg, error: regErr } = await supabase
    .from("patient_registrations")
    .select("id, invoice_number, patient_name, cancelled_tests")
    .eq("id", regId)
    .maybeSingle();
  if (regErr) throw regErr;
  if (!reg?.invoice_number) {
    console.warn("skip reg without invoice", regId);
    continue;
  }
  const summary = await ensureOrdersForReg(reg, byReg.get(regId));
  if (summary.created || summary.updated) {
    console.log(
      `${reg.invoice_number} ${reg.patient_name}: created=${summary.created} updated=${summary.updated} addedTests=${summary.addedTests} samples=${summary.sampleIds.join(",")}`,
    );
  }
  totals.created += summary.created;
  totals.updated += summary.updated;
  totals.skipped += summary.skipped;
  totals.addedTests += summary.addedTests;
}

console.log("TOTALS", totals);
