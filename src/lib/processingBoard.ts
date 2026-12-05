/**
 * Processing board: accepted tubes routed by machine hierarchy.
 * A tube is listed under every machine that still has pending work for it
 * (including Others for blank/unknown instruments), so no pending test is hidden.
 * lastProcessedMachine / nextMachines still reflect hierarchy around that section.
 */

import { sampleIdForTube } from "@/lib/limsOrderGeneration";
import { isResultPastPending, resolveResultForResultsEntry } from "@/lib/patientResultLookup";
import { formatAgeGender } from "@/lib/ageGender";
import { patientDisplayName } from "@/lib/patientDisplayName";
import { sampleTypeKey, tubeTypeColor } from "@/lib/sampleAcceptanceScan";
import {
  DEFAULT_PROCESSING_MACHINE_HIERARCHY,
  hierarchyIndex,
  OTHERS_MACHINE_LABEL,
  resolveHierarchyMachine,
} from "@/lib/processingHierarchy";
import { collectCalcDependencyIds } from "@/lib/workflowWorksheet";
import {
  processingStatusLabel,
  resolveLastProcessedOutcome,
  resolveProcessingInterfaceStatus,
  type InterfaceLogLike,
  type LimsOrderLike,
  type ProcessingInterfaceStatus,
} from "@/lib/processingInterfaceStatus";

export type { ProcessingInterfaceStatus };

export type ProcessingPendingTest = {
  testId: string;
  testName: string;
  instrumentName: string;
};

export type ProcessingTubeCard = {
  tubeId: string;
  registrationId: string;
  invoiceNumber: string;
  patientLabel: string;
  ageGender: string;
  sampleId: string;
  sampleUid: string;
  tubeType: string;
  tubeColor: string | null;
  tubeColorName: string | null;
  sampleType: string;
  acceptedAt: string | null;
  isRepeat: boolean;
  /** Machine this tube is currently waiting at (hierarchy label). */
  currentMachine: string;
  /** Previous machine that finished — where staff should collect the tube from. */
  lastProcessedMachine: string | null;
  /** How the previous machine finished (entered vs arrived). */
  lastProcessedOutcome: "results_entered" | "results_arrived" | null;
  /** Interface lifecycle for the current machine. */
  interfaceStatus: ProcessingInterfaceStatus;
  /** Human label for interfaceStatus. */
  interfaceStatusLabel: string;
  /** Pending tests for the current machine only. */
  pendingTests: ProcessingPendingTest[];
  /** Full remaining machine route after current (hierarchy labels). */
  nextMachines: string[];
};

export type ProcessingMachineSection = {
  machineName: string;
  tubes: ProcessingTubeCard[];
};

export type ProcessingOutsourcedLine = {
  tubeId: string;
  registrationId: string;
  invoiceNumber: string;
  patientLabel: string;
  ageGender: string;
  sampleId: string;
  tubeType: string;
  tubeColor: string | null;
  testId: string;
  testName: string;
  labName: string;
  outsourceStatus: string;
  acceptedAt: string | null;
  isRepeat: boolean;
};

export type ProcessingBoard = {
  machines: ProcessingMachineSection[];
  outsourced: ProcessingOutsourcedLine[];
  totalTubes: number;
  totalOutsourced: number;
  totalMachinesWithWork: number;
};

export type ProcessingBuildInput = {
  registrations: any[];
  tubes: any[];
  patientResults: any[];
  testsMap: Record<string, any>;
  testParamsMap: Record<string, any[]>;
  snips?: any[];
  hierarchy?: string[];
  acceptedFromDay?: string | null;
  acceptedToDay?: string | null;
  includeRepeat?: boolean;
  orders?: LimsOrderLike[];
  interfaceLogs?: InterfaceLogLike[];
};

function dayKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function inAcceptedRange(
  acceptedAt: string | null | undefined,
  fromDay?: string | null,
  toDay?: string | null,
): boolean {
  if (!fromDay && !toDay) return true;
  const key = dayKey(acceptedAt);
  if (!key) return !fromDay && !toDay;
  if (fromDay && key < fromDay) return false;
  if (toDay && key > toDay) return false;
  return true;
}

function snipPastEntry(status: string | null | undefined): boolean {
  return ["results_entered", "verified", "approved", "dispatched"].includes(String(status || ""));
}

function isSnipOnly(snip: any): boolean {
  if (!snip) return false;
  const mode = String(snip.result_mode || "").toLowerCase();
  if (mode === "snip" || mode === "image") return true;
  return Array.isArray(snip.snip_image_urls) && snip.snip_image_urls.length > 0;
}

/** True when this test still has at least one pending (non-calculated) parameter. */
export function testHasPendingResults(opts: {
  registrationId: string;
  testId: string;
  testsMap: Record<string, any>;
  testParamsMap: Record<string, any[]>;
  patientResults: any[];
  snip?: any;
}): boolean {
  const { registrationId, testId, testsMap, testParamsMap, patientResults, snip } = opts;
  const testInfo = testsMap[testId] || {};
  const isOutsourcedTest = !!testInfo.is_outsourced;

  if (isOutsourcedTest || snip) {
    const params = (testParamsMap[testId] || []).filter(
      (tp: any) => !tp.is_subheader && tp.report_test_parameters,
    );
    if (snip && snipPastEntry(snip.outsource_status) && (isSnipOnly(snip) || params.length === 0)) {
      return false;
    }
    if (params.length > 0 && !isSnipOnly(snip)) {
      const allDone = params.every((tp: any) => {
        const p = tp.report_test_parameters;
        if (!p || p.is_calculated) return true;
        const { covered, row } = resolveResultForResultsEntry(
          patientResults,
          registrationId,
          testId,
          p.id,
        );
        return covered || isResultPastPending(row?.status);
      });
      return !allDone;
    }
    // Outsourced with no params / snip-only still pending until snip past entry
    if (snip) return !snipPastEntry(snip.outsource_status);
    return true;
  }

  const params = testParamsMap[testId] || [];
  const formulaByParamId: Record<string, unknown> = {};
  const isCalculatedByParamId: Record<string, boolean> = {};
  const paramMetaById: Record<string, { tp: any; p: any }> = {};

  for (const tp of params) {
    if (tp.is_subheader) continue;
    const p = tp.report_test_parameters;
    if (!p?.id) continue;
    paramMetaById[p.id] = { tp, p };
    isCalculatedByParamId[p.id] = !!p.is_calculated;
    formulaByParamId[p.id] = p.calculation_formula || [];
  }

  // No parameters configured — treat as pending until a result row exists for the test
  if (Object.keys(paramMetaById).length === 0) {
    const anyPast = (patientResults || []).some(
      (r: any) =>
        r.registration_id === registrationId &&
        r.test_id === testId &&
        isResultPastPending(r.status),
    );
    return !anyPast;
  }

  for (const [paramId, meta] of Object.entries(paramMetaById)) {
    const { p } = meta;
    if (p.is_calculated) {
      // Pending if any non-calculated dependency is still open
      for (const depId of collectCalcDependencyIds(
        paramId,
        formulaByParamId,
        isCalculatedByParamId,
      )) {
        const depMeta = paramMetaById[depId];
        if (!depMeta || depMeta.p.is_calculated) continue;
        const depResolved = resolveResultForResultsEntry(
          patientResults,
          registrationId,
          testId,
          depId,
        );
        if (!depResolved.covered && !isResultPastPending(depResolved.row?.status)) {
          return true;
        }
      }
      continue;
    }
    const { covered, row } = resolveResultForResultsEntry(
      patientResults,
      registrationId,
      testId,
      paramId,
    );
    if (!covered && !isResultPastPending(row?.status)) return true;
  }
  return false;
}

type MachineBucket = {
  label: string;
  pending: ProcessingPendingTest[];
  completedTestIds: string[];
  completed: boolean;
};

/**
 * Build machine → tubes board. Each tube is listed under every hierarchy
 * machine that still has pending work (Others for unmatched instruments).
 */
export function buildProcessingBoard(input: ProcessingBuildInput): ProcessingBoard {
  const {
    registrations,
    tubes,
    patientResults,
    testsMap,
    testParamsMap,
    snips = [],
    hierarchy = DEFAULT_PROCESSING_MACHINE_HIERARCHY,
    acceptedFromDay,
    acceptedToDay,
    includeRepeat = false,
    orders = [],
    interfaceLogs = [],
  } = input;

  const hier = hierarchy.length ? hierarchy : DEFAULT_PROCESSING_MACHINE_HIERARCHY;
  const regsById = new Map(registrations.map((r) => [r.id, r]));
  const snipsByRegTest = new Map<string, any>();
  for (const s of snips) {
    snipsByRegTest.set(`${s.registration_id}||${s.test_id}`, s);
  }

  const byMachine = new Map<string, ProcessingTubeCard[]>();
  for (const label of hier) {
    byMachine.set(label, []);
  }
  const outsourced: ProcessingOutsourcedLine[] = [];
  const outsourcedKeys = new Set<string>();

  for (const tube of tubes) {
    if (String(tube.status || "") !== "accepted") continue;
    if (!inAcceptedRange(tube.accepted_at, acceptedFromDay, acceptedToDay)) continue;

    const reg = regsById.get(tube.registration_id);
    if (!reg || reg.bill_cancelled) continue;

    const cancelledIds = new Set(
      ((reg.cancelled_tests || []) as any[])
        .map((t: any) => (typeof t === "string" ? t : t?.test_id))
        .filter(Boolean),
    );
    const repeatIds = new Set(
      ((reg.repeat_tests || []) as any[])
        .map((t: any) => (typeof t === "string" ? t : t?.test_id))
        .filter(Boolean),
    );
    const regIsRepeat =
      String(reg.status || "") === "repeat_collection" || repeatIds.size > 0;

    const invoice = String(reg.invoice_number || "");
    const sampleId = sampleIdForTube(invoice, tube.suffix);
    const testIds = (Array.isArray(tube.test_ids) ? tube.test_ids : []).filter(Boolean);
    const colorName = tubeTypeColor(tube);

    const buckets = new Map<string, MachineBucket>();

    for (const testId of testIds) {
      if (cancelledIds.has(testId)) continue;
      const testIsRepeat = regIsRepeat && (repeatIds.size === 0 || repeatIds.has(testId));
      if (testIsRepeat && !includeRepeat) continue;

      const testInfo = testsMap[testId] || {};
      const snip = snipsByRegTest.get(`${reg.id}||${testId}`);
      // Master outsourced OR manually transferred (snip) → Outsourced section, not machines
      const isOutsourced = !!testInfo.is_outsourced || !!snip;
      if (isOutsourced) {
        const pending = testHasPendingResults({
          registrationId: reg.id,
          testId,
          testsMap,
          testParamsMap,
          patientResults,
          snip,
        });
        if (!pending) continue;
        const snipKey = `${reg.id}||${testId}||${sampleId}`;
        if (outsourcedKeys.has(snipKey)) continue;
        outsourcedKeys.add(snipKey);
        outsourced.push({
          tubeId: String(tube.id),
          registrationId: reg.id,
          invoiceNumber: invoice,
          patientLabel: patientDisplayName(reg),
          ageGender: formatAgeGender(reg.dob, reg.gender, reg.age_text),
          sampleId,
          tubeType: sampleTypeKey(tube),
          tubeColor: colorName,
          testId,
          testName: String(testInfo.test_name || testId),
          labName: String(
            snip?.outsourced_lab_name || testInfo.outsourced_caption || "Outsourced",
          ),
          outsourceStatus: String(snip?.outsource_status || "pending"),
          acceptedAt: tube.accepted_at || null,
          isRepeat: testIsRepeat,
        });
        continue;
      }

      const instrumentRaw = String(testInfo.instrument_name || "").trim();
      const label = resolveHierarchyMachine(instrumentRaw, hier);
      const pending = testHasPendingResults({
        registrationId: reg.id,
        testId,
        testsMap,
        testParamsMap,
        patientResults,
        snip,
      });

      let bucket = buckets.get(label);
      if (!bucket) {
        bucket = { label, pending: [], completedTestIds: [], completed: true };
        buckets.set(label, bucket);
      }

      if (pending) {
        bucket.completed = false;
        bucket.pending.push({
          testId,
          testName: String(testInfo.test_name || testId),
          instrumentName: instrumentRaw || label,
        });
      } else {
        bucket.completedTestIds.push(testId);
      }
    }

    const pendingLabels = [...buckets.values()]
      .filter((b) => b.pending.length > 0)
      .map((b) => b.label)
      .sort((a, b) => hierarchyIndex(a, hier) - hierarchyIndex(b, hier));

    if (pendingLabels.length === 0) continue;

    // List under every pending machine so blank/unknown instruments (Others)
    // and lower-priority benches are never hidden behind higher ones.
    for (let i = 0; i < pendingLabels.length; i++) {
      const currentMachine = pendingLabels[i];
      const currentIdx = hierarchyIndex(currentMachine, hier);

      const completedBefore = [...buckets.values()]
        .filter((b) => b.completed && hierarchyIndex(b.label, hier) < currentIdx)
        .sort((a, b) => hierarchyIndex(b.label, hier) - hierarchyIndex(a.label, hier));

      const lastProcessedMachine = completedBefore[0]?.label ?? null;
      const lastCompletedIds = completedBefore[0]?.completedTestIds || [];
      const lastProcessedOutcome = lastProcessedMachine
        ? resolveLastProcessedOutcome({
            registrationId: reg.id,
            completedTestIds: lastCompletedIds,
            testParamsMap,
            patientResults,
          })
        : null;
      const nextMachines = pendingLabels.slice(i + 1);
      const pendingTests = buckets.get(currentMachine)?.pending || [];
      const interfaceStatus = resolveProcessingInterfaceStatus({
        sampleId,
        currentMachine,
        hierarchy: hier,
        registrationId: reg.id,
        pendingTestIds: pendingTests.map((t) => t.testId),
        testParamsMap,
        patientResults,
        orders,
        interfaceLogs,
      });

      const card: ProcessingTubeCard = {
        tubeId: String(tube.id),
        registrationId: reg.id,
        invoiceNumber: invoice,
        patientLabel: patientDisplayName(reg),
        ageGender: formatAgeGender(reg.dob, reg.gender, reg.age_text),
        sampleId,
        sampleUid: String(tube.sample_uid || ""),
        tubeType: sampleTypeKey(tube),
        tubeColor: colorName,
        tubeColorName: colorName,
        sampleType: String(tube.sample_type || "").trim(),
        acceptedAt: tube.accepted_at || null,
        isRepeat: regIsRepeat,
        currentMachine,
        lastProcessedMachine,
        lastProcessedOutcome,
        interfaceStatus,
        interfaceStatusLabel: processingStatusLabel(interfaceStatus, currentMachine),
        pendingTests,
        nextMachines,
      };

      if (!byMachine.has(currentMachine)) {
        byMachine.set(currentMachine, []);
      }
      byMachine.get(currentMachine)!.push(card);
    }
  }

  // Older invoices first (invoice numbers ascend chronologically for PHPL)
  const byInvoiceAsc = <T extends { invoiceNumber: string; sampleId?: string }>(a: T, b: T) => {
    const inv = a.invoiceNumber.localeCompare(b.invoiceNumber);
    if (inv !== 0) return inv;
    return String(a.sampleId || "").localeCompare(String(b.sampleId || ""));
  };

  for (const list of byMachine.values()) {
    list.sort(byInvoiceAsc);
  }
  outsourced.sort((a, b) => {
    const inv = byInvoiceAsc(a, b);
    if (inv !== 0) return inv;
    return a.testName.localeCompare(b.testName);
  });

  // Emit sections in hierarchy order; show only machines with work.
  const machines: ProcessingMachineSection[] = [];
  const seen = new Set<string>();
  for (const label of hier) {
    seen.add(label);
    const tubesFor = byMachine.get(label) || [];
    if (tubesFor.length === 0) continue;
    machines.push({ machineName: label, tubes: tubesFor });
  }
  for (const [label, tubesFor] of byMachine) {
    if (seen.has(label) || tubesFor.length === 0) continue;
    machines.push({ machineName: label, tubes: tubesFor });
  }

  const uniqueTubeIds = new Set<string>();
  for (const m of machines) {
    for (const t of m.tubes) uniqueTubeIds.add(t.tubeId);
  }
  return {
    machines,
    outsourced,
    totalTubes: uniqueTubeIds.size,
    totalOutsourced: outsourced.length,
    totalMachinesWithWork: machines.length,
  };
}
