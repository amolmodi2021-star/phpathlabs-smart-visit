/** Patient tracking-page labels and visit due used to lock report open/download. */

export type PortalTubeLike = {
  status?: string | null;
  test_ids?: string[] | null;
  collected_at?: string | null;
  accepted_at?: string | null;
};

/** True only when the patient enters the registered 10-digit mobile number. */
export function portalMobileMatches(registered: string | null | undefined, input: string): boolean {
  const entered = String(input || "").replace(/\D/g, "");
  if (entered.length !== 10) return false;
  const stored = String(registered || "").replace(/\D/g, "");
  if (stored.length < 10) return false;
  return stored.slice(-10) === entered;
}

export function sumVisitDue(
  rows: Array<{ due_amount?: number | null }> | null | undefined,
  fallback = 0,
): number {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return Math.max(0, Number(fallback) || 0);
  return list.reduce((sum, row) => sum + Math.max(0, Number(row?.due_amount) || 0), 0);
}

/**
 * Tracking-page charts plot approved snapshots only.
 * While this visit still has a due, its approved values stay off the graph.
 */
export function portalTrendApprovedRows<T extends { registration_id?: string | null }>(
  rows: T[] | null | undefined,
  hideCurrentVisit: boolean,
  currentVisitIds: string[],
): T[] {
  const list = Array.isArray(rows) ? rows : [];
  if (!hideCurrentVisit) return list;
  const hide = new Set(currentVisitIds.map((id) => String(id || "").trim()).filter(Boolean));
  if (hide.size === 0) return list;
  return list.filter((row) => !hide.has(String(row.registration_id || "")));
}

function tubesForTest(tubes: PortalTubeLike[], testId: string): PortalTubeLike[] {
  return tubes.filter((tb) => Array.isArray(tb.test_ids) && tb.test_ids.includes(testId));
}

function isDeferredTube(tb: PortalTubeLike): boolean {
  return String(tb.status || "") === "deferred";
}

function isPendingTube(tb: PortalTubeLike): boolean {
  const status = String(tb.status || "");
  if (status === "pending") return true;
  if (status === "deferred" || status === "collected" || status === "accepted") return false;
  return !tb.collected_at && !tb.accepted_at;
}

function isAcceptedTube(tb: PortalTubeLike): boolean {
  return String(tb.status || "") === "accepted" || !!tb.accepted_at;
}

function isCollectedTube(tb: PortalTubeLike): boolean {
  if (isPendingTube(tb) || isDeferredTube(tb)) return false;
  return String(tb.status || "") === "collected" || !!tb.collected_at;
}

export type PreviousReportDate = {
  registration_date?: string | null;
  approval_date?: string | null;
};

function previousReportTime(report: PreviousReportDate): number {
  const at = Date.parse(String(report.registration_date || report.approval_date || ""));
  return Number.isFinite(at) ? at : 0;
}

/** One approved test, even when the snapshot stores every parameter as its own row. */
export function previousReportTestCount(testResults: unknown): number {
  if (!Array.isArray(testResults)) return 0;
  const tests = new Set<string>();
  for (const raw of testResults) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as { test_id?: string; testId?: string; test_name?: string; testName?: string };
    const testId = String(row.test_id || row.testId || "").trim();
    const testName = String(row.test_name || row.testName || "").trim().toLowerCase();
    const key = testId || testName;
    if (key) tests.add(key);
  }
  return tests.size;
}

/** Latest report date first. The date shown is the registration date, then the approval date. */
export function sortPreviousReports<T extends PreviousReportDate>(reports: T[]): T[] {
  return [...reports].sort((a, b) => {
    const byDate = previousReportTime(b) - previousReportTime(a);
    if (byDate !== 0) return byDate;
    return String(b.approval_date || "").localeCompare(String(a.approval_date || ""));
  });
}

/** Collection step on the tracking timeline: Pending, Collect later, or Collected. */
export function portalCollectionStepLabel(statusLabel: string): string {
  if (statusLabel === "Pending" || statusLabel === "Collect later") return statusLabel;
  return "Collected";
}

/**
 * Pending collection and repeat collection (a new pending tube) both read "Pending".
 * Collect later (deferred tube) reads "Collect later".
 */
export function portalTestStatusLabel(opts: {
  tubes: PortalTubeLike[];
  testId: string;
  hasApproved: boolean;
  hasVerified: boolean;
  hasEntered: boolean;
}): { statusLabel: string; tube: PortalTubeLike | null } {
  const tubes = tubesForTest(opts.tubes, opts.testId);
  const pending = tubes.find(isPendingTube) || null;
  const deferred = tubes.find(isDeferredTube) || null;
  const accepted = tubes.find(isAcceptedTube) || null;
  const collected = tubes.find(isCollectedTube) || null;
  const progressed = accepted || collected || tubes[0] || null;

  if (opts.hasApproved) return { statusLabel: "Report ready", tube: progressed };
  if (opts.hasVerified) return { statusLabel: "Awaiting doctor approval", tube: progressed };
  if (opts.hasEntered) return { statusLabel: "Awaiting verification", tube: progressed };
  if (pending && !accepted && !collected) return { statusLabel: "Pending", tube: pending };
  if (deferred && !accepted && !collected && !pending) return { statusLabel: "Collect later", tube: deferred };
  if (tubes.length === 0) return { statusLabel: "Pending", tube: null };
  if (accepted && !pending) return { statusLabel: "Sample being processed", tube: accepted };
  if (collected && !pending) return { statusLabel: "Sample collected", tube: collected };
  if (pending) return { statusLabel: "Pending", tube: pending };
  if (deferred) return { statusLabel: "Collect later", tube: deferred };
  return { statusLabel: "Pending", tube: tubes[0] || null };
}
