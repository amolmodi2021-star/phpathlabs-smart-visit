/**
 * Derive Processing-tab interface lifecycle for a tube at its current machine.
 *
 * waiting          → accepted / order ready, machine has not queried yet
 * processing       → machine requested tests via interface (query_tests / in_progress)
 * results_arrived  → analyzer posted values (still pending Results Entry)
 * results_entered  → values past pending (manual Save & Verify or auto-enter)
 */

import { isResultPastPending, resolveResultForResultsEntry } from "@/lib/patientResultLookup";
import {
  normalizeMachineKey,
  resolveHierarchyMachine,
} from "@/lib/processingHierarchy";

export type ProcessingInterfaceStatus =
  | "waiting"
  | "processing"
  | "results_arrived"
  | "results_entered";

export type LimsOrderLike = {
  id?: string;
  sample_id?: string | null;
  status?: string | null;
  tests?: Array<{
    code?: string;
    name?: string;
    machine_id?: string | null;
    status?: string | null;
  }> | null;
};

export type InterfaceLogLike = {
  sample_id?: string | null;
  machine_id?: string | null;
  direction?: string | null;
  event_type?: string | null;
  created_at?: string | null;
};

const SYSTEM_ENTERED_BY = new Set(["INTERFACE", "ADMINISTRATOR", "AUTO-CALC", ""]);

function machineMatchesHierarchy(
  rawMachine: string | null | undefined,
  hierarchyLabel: string,
  hierarchy: string[],
): boolean {
  const raw = String(rawMachine || "").trim();
  if (!raw) return false;
  if (normalizeMachineKey(raw) === normalizeMachineKey(hierarchyLabel)) return true;
  return resolveHierarchyMachine(raw, hierarchy) === hierarchyLabel;
}

function hasValuedResult(row: any | undefined): boolean {
  if (!row) return false;
  return row.result_value != null && String(row.result_value).trim() !== "";
}

/**
 * Inspect pending tests for the current hierarchy machine and decide lifecycle status.
 */
export function resolveProcessingInterfaceStatus(opts: {
  sampleId: string;
  currentMachine: string;
  hierarchy: string[];
  registrationId: string;
  pendingTestIds: string[];
  testParamsMap: Record<string, any[]>;
  patientResults: any[];
  orders?: LimsOrderLike[];
  interfaceLogs?: InterfaceLogLike[];
}): ProcessingInterfaceStatus {
  const {
    sampleId,
    currentMachine,
    hierarchy,
    registrationId,
    pendingTestIds,
    testParamsMap,
    patientResults,
    orders = [],
    interfaceLogs = [],
  } = opts;

  if (!pendingTestIds.length) return "waiting";

  let anyInterfacePendingValue = false;
  let anyEntered = false;
  let anyStillOpen = false;

  for (const testId of pendingTestIds) {
    const params = (testParamsMap[testId] || []).filter(
      (tp: any) => !tp.is_subheader && tp.report_test_parameters?.id,
    );
    if (params.length === 0) {
      anyStillOpen = true;
      continue;
    }
    for (const tp of params) {
      const p = tp.report_test_parameters;
      if (!p?.id || p.is_calculated) continue;
      const { covered, row } = resolveResultForResultsEntry(
        patientResults,
        registrationId,
        testId,
        p.id,
      );
      if (covered || isResultPastPending(row?.status)) {
        anyEntered = true;
        continue;
      }
      anyStillOpen = true;
      const fromInterface =
        !!row?.is_from_interface ||
        String(row?.entered_by || "").toUpperCase() === "INTERFACE";
      if (hasValuedResult(row) && fromInterface) {
        anyInterfacePendingValue = true;
      }
    }
  }

  // Most advanced open state for the queue card
  if (anyInterfacePendingValue) return "results_arrived";
  if (!anyStillOpen && anyEntered) return "results_entered";

  const sampleOrders = orders.filter(
    (o) => String(o.sample_id || "").trim() === String(sampleId).trim(),
  );
  const sampleLogs = interfaceLogs.filter(
    (l) => String(l.sample_id || "").trim() === String(sampleId).trim(),
  );

  const queried = sampleLogs.some(
    (l) =>
      String(l.event_type || "") === "query_tests" &&
      machineMatchesHierarchy(l.machine_id, currentMachine, hierarchy),
  );

  const resultsPostedLog = sampleLogs.some(
    (l) =>
      String(l.event_type || "") === "submit_results" &&
      machineMatchesHierarchy(l.machine_id, currentMachine, hierarchy),
  );
  if (resultsPostedLog) return "results_arrived";

  let orderInProgressForMachine = false;
  let orderHasCompletedTestForMachine = false;
  for (const ord of sampleOrders) {
    const ordStatus = String(ord.status || "");
    const tests = Array.isArray(ord.tests) ? ord.tests : [];
    const machineTests = tests.filter((t) =>
      machineMatchesHierarchy(t.machine_id, currentMachine, hierarchy),
    );
    if (machineTests.length === 0) continue;
    if (machineTests.some((t) => String(t.status || "") === "completed")) {
      orderHasCompletedTestForMachine = true;
    }
    if (
      ordStatus === "in_progress" ||
      machineTests.some((t) => String(t.status || "") === "in_progress")
    ) {
      orderInProgressForMachine = true;
    }
  }

  if (orderHasCompletedTestForMachine) return "results_arrived";
  if (queried || orderInProgressForMachine) return "processing";

  return "waiting";
}

/** How the previous machine finished — for “Collect from …” hint. */
export function resolveLastProcessedOutcome(opts: {
  registrationId: string;
  completedTestIds: string[];
  testParamsMap: Record<string, any[]>;
  patientResults: any[];
}): "results_entered" | "results_arrived" | null {
  const { registrationId, completedTestIds, testParamsMap, patientResults } = opts;
  if (!completedTestIds.length) return null;

  let sawEntered = false;
  let sawInterfaceValue = false;
  let sawManualEntered = false;

  for (const testId of completedTestIds) {
    const params = (testParamsMap[testId] || []).filter(
      (tp: any) => !tp.is_subheader && tp.report_test_parameters?.id,
    );
    for (const tp of params) {
      const p = tp.report_test_parameters;
      if (!p?.id || p.is_calculated) continue;
      const { row } = resolveResultForResultsEntry(
        patientResults,
        registrationId,
        testId,
        p.id,
      );
      if (!row) continue;
      if (isResultPastPending(row.status)) {
        sawEntered = true;
        const by = String(row.entered_by || "").trim().toUpperCase();
        if (!SYSTEM_ENTERED_BY.has(by)) sawManualEntered = true;
        if (row.is_from_interface || by === "INTERFACE") sawInterfaceValue = true;
      } else if (hasValuedResult(row) && row.is_from_interface) {
        sawInterfaceValue = true;
      }
    }
  }

  if (sawManualEntered || sawEntered) return "results_entered";
  if (sawInterfaceValue) return "results_arrived";
  return "results_entered";
}

export function processingStatusLabel(
  status: ProcessingInterfaceStatus,
  machineName: string,
): string {
  switch (status) {
    case "processing":
      return `Processing in ${machineName}`;
    case "results_arrived":
      return "Results arrived";
    case "results_entered":
      return "Results entered";
    default:
      return "Waiting for machine";
  }
}
