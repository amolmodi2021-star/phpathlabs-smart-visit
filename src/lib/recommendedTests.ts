/** Lifetime abnormal tests for the public tracking page, minus the last 20 days. */

export const RECOMMENDED_TEST_WINDOW_DAYS = 20;

export type RecommendedTest = {
  testId: string;
  testName: string;
  lastBookedOn: string | null;
  timesBooked: number;
  isPackage: boolean;
  included: RecommendedTest[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function bookedWithinDays(
  iso: string | null | undefined,
  nowMs: number,
  days = RECOMMENDED_TEST_WINDOW_DAYS,
): boolean {
  const at = Date.parse(String(iso || ""));
  if (!Number.isFinite(at)) return false;
  return at >= nowMs - days * DAY_MS;
}

function readRow(raw: unknown, nested: boolean): RecommendedTest | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const testId = String(row.test_id || row.testId || "").trim();
  const testName = String(row.test_name || row.testName || "").trim();
  if (!testId || !testName) return null;
  const included = nested || !Array.isArray(row.included)
    ? []
    : row.included
        .map((item) => readRow(item, true))
        .filter((item): item is RecommendedTest => item !== null);
  const times = Number(row.times_booked ?? row.timesBooked ?? 0);
  const last = row.last_booked_on ?? row.lastBookedOn;
  return {
    testId,
    testName,
    lastBookedOn: last ? String(last) : null,
    timesBooked: Number.isFinite(times) ? times : 0,
    isPackage: !nested && (row.is_package === true || row.isPackage === true),
    included,
  };
}

export function parseRecommendedTests(raw: unknown): RecommendedTest[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => readRow(item, false))
    .filter((item): item is RecommendedTest => item !== null);
}

/** Drop tests booked inside the window. A package stays only when an abnormal member remains. */
export function visibleRecommendedTests(
  rows: RecommendedTest[],
  nowMs = Date.now(),
  days = RECOMMENDED_TEST_WINDOW_DAYS,
): RecommendedTest[] {
  const keep = (iso: string | null) => !bookedWithinDays(iso, nowMs, days);
  const visible: RecommendedTest[] = [];
  for (const row of rows) {
    if (row.isPackage) {
      const included = row.included.filter((member) => keep(member.lastBookedOn));
      if (included.length === 0) continue;
      visible.push({ ...row, included });
      continue;
    }
    if (!keep(row.lastBookedOn)) continue;
    visible.push(row);
  }
  return visible;
}
