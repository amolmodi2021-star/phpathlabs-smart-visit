import { isAbnormalFlag } from "@/lib/doctorOnePagerGroups";
import { formatPatientDisplayName } from "@/lib/patientDisplayName";

function last10(raw: string | null | undefined): string {
  return String(raw || "").replace(/\D/g, "").slice(-10);
}

export type RegistrationHistoryRow = {
  id: string;
  umr_number?: string | null;
  title?: string | null;
  patient_name?: string | null;
  gender?: string | null;
  mobile_number?: string | null;
  created_at: string;
  invoice_number?: string | null;
  tests?: unknown;
  cancelled_tests?: unknown;
  bill_cancelled?: boolean | null;
};

export type ApprovedHistoryRow = {
  registration_id: string;
  registration_date?: string | null;
  approval_date?: string | null;
  test_results?: unknown;
};

export type ReturnPatient = {
  umr: string;
  displayName: string;
};

export type MobileReturnSummary = {
  patients: ReturnPatient[];
  firstVisit: string | null;
  lastVisit: string | null;
};

export type ResultPoint = {
  registrationId: string;
  registeredOn: string;
  parameterName: string;
  value: string;
  unit: string;
  referenceRange: string;
  flag: string;
  abnormal: boolean;
};

export type LifetimeTest = {
  key: string;
  testId: string;
  testName: string;
  timesBooked: number;
  lastBookedOn: string;
  everAbnormal: boolean;
  points: ResultPoint[];
};

export type VisitTests = {
  registrationId: string;
  registeredOn: string;
  invoice: string;
  tests: { key: string; testId: string; testName: string; everAbnormal: boolean }[];
};

export type UmrReturnHistory = {
  tests: LifetimeTest[];
  visits: VisitTests[];
};

const REG_COLUMNS =
  "id, umr_number, title, patient_name, gender, mobile_number, created_at, invoice_number, tests, cancelled_tests, bill_cancelled";

function umrKey(raw: string | null | undefined): string {
  return String(raw || "").trim().toUpperCase();
}

function cancelledIds(raw: unknown): Set<string> {
  const set = new Set<string>();
  if (!Array.isArray(raw)) return set;
  for (const item of raw) {
    if (typeof item === "string") {
      const id = item.trim();
      if (id) set.add(id);
      continue;
    }
    if (item && typeof item === "object") {
      const id = String((item as { test_id?: string; id?: string }).test_id || (item as { id?: string }).id || "").trim();
      if (id) set.add(id);
    }
  }
  return set;
}

function bookedTests(row: RegistrationHistoryRow): { testId: string; testName: string }[] {
  if (row.bill_cancelled) return [];
  const cancelled = cancelledIds(row.cancelled_tests);
  if (!Array.isArray(row.tests)) return [];
  const out: { testId: string; testName: string }[] = [];
  const seen = new Set<string>();
  for (const item of row.tests) {
    if (!item || typeof item !== "object") continue;
    const testId = String((item as { test_id?: string }).test_id || "").trim();
    const testName = String((item as { test_name?: string }).test_name || "").trim();
    if (!testId || !testName || cancelled.has(testId) || seen.has(testId)) continue;
    seen.add(testId);
    out.push({ testId, testName });
  }
  return out;
}

function timeOf(iso: string | null | undefined): number {
  const n = Date.parse(String(iso || ""));
  return Number.isFinite(n) ? n : 0;
}

export function summarizeMobileRegistrations(rows: RegistrationHistoryRow[]): MobileReturnSummary {
  const live = rows.filter((row) => !row.bill_cancelled && row.created_at);
  let firstVisit: string | null = null;
  let lastVisit: string | null = null;
  const patients = new Map<string, { umr: string; displayName: string; at: number }>();

  for (const row of live) {
    const at = timeOf(row.created_at);
    if (!firstVisit || at < timeOf(firstVisit)) firstVisit = row.created_at;
    if (!lastVisit || at > timeOf(lastVisit)) lastVisit = row.created_at;
    const umr = umrKey(row.umr_number);
    if (!umr) continue;
    const prev = patients.get(umr);
    if (prev && prev.at > at) continue;
    patients.set(umr, {
      umr,
      displayName: formatPatientDisplayName(row.title, row.patient_name, row.gender),
      at,
    });
  }

  return {
    patients: Array.from(patients.values())
      .sort((a, b) => b.at - a.at)
      .map(({ umr, displayName }) => ({ umr, displayName })),
    firstVisit,
    lastVisit,
  };
}

type SnapshotLine = {
  testId: string;
  parameterName: string;
  value: string;
  unit: string;
  referenceRange: string;
  flag: string;
  approvalAt: number;
};

function snapshotLines(report: ApprovedHistoryRow): SnapshotLine[] {
  if (!Array.isArray(report.test_results)) return [];
  const approvalAt = timeOf(report.approval_date);
  const out: SnapshotLine[] = [];
  for (const raw of report.test_results) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as {
      test_id?: string;
      parameter_name?: string;
      result_value?: string;
      unit?: string;
      reference_range?: string;
      flag?: string;
    };
    const value = String(row.result_value ?? "").trim();
    const testId = String(row.test_id || "").trim();
    if (!testId || !value) continue;
    out.push({
      testId,
      parameterName: String(row.parameter_name || "").trim(),
      value,
      unit: String(row.unit || "").trim(),
      referenceRange: String(row.reference_range || "").trim(),
      flag: String(row.flag || "").trim(),
      approvalAt,
    });
  }
  return out;
}

export function buildUmrReturnHistory(
  registrations: RegistrationHistoryRow[],
  reports: ApprovedHistoryRow[],
): UmrReturnHistory {
  const regs = registrations
    .filter((row) => !row.bill_cancelled && row.created_at)
    .slice()
    .sort((a, b) => timeOf(a.created_at) - timeOf(b.created_at));

  const registeredOn = new Map<string, string>();
  for (const row of regs) registeredOn.set(row.id, row.created_at);
  for (const report of reports) {
    const id = String(report.registration_id || "");
    if (id && !registeredOn.has(id) && report.registration_date) registeredOn.set(id, report.registration_date);
  }

  const byTestVisit = new Map<string, SnapshotLine>();
  for (const report of reports) {
    const registrationId = String(report.registration_id || "");
    if (!registrationId) continue;
    for (const line of snapshotLines(report)) {
      const paramKey = line.parameterName.toLowerCase() || line.value;
      const key = `${registrationId}|${line.testId}|${paramKey}`;
      const prev = byTestVisit.get(key);
      if (!prev || line.approvalAt >= prev.approvalAt) byTestVisit.set(key, line);
    }
  }

  const pointsByTest = new Map<string, ResultPoint[]>();
  for (const [key, line] of byTestVisit) {
    const registrationId = key.split("|")[0];
    const registered = registeredOn.get(registrationId) || "";
    const point: ResultPoint = {
      registrationId,
      registeredOn: registered,
      parameterName: line.parameterName,
      value: line.value,
      unit: line.unit,
      referenceRange: line.referenceRange,
      flag: line.flag,
      abnormal: isAbnormalFlag(line.flag),
    };
    const list = pointsByTest.get(line.testId) || [];
    list.push(point);
    pointsByTest.set(line.testId, list);
  }
  for (const list of pointsByTest.values()) {
    list.sort((a, b) => timeOf(a.registeredOn) - timeOf(b.registeredOn) || a.parameterName.localeCompare(b.parameterName));
  }

  const tests = new Map<string, LifetimeTest>();
  const visits: VisitTests[] = [];

  for (const row of regs) {
    const lines = bookedTests(row);
    if (lines.length === 0) continue;
    const visitTests: VisitTests["tests"] = [];
    for (const line of lines) {
      const points = pointsByTest.get(line.testId) || [];
      const everAbnormal = points.some((point) => point.abnormal);
      let item = tests.get(line.testId);
      if (!item) {
        item = {
          key: line.testId,
          testId: line.testId,
          testName: line.testName,
          timesBooked: 0,
          lastBookedOn: row.created_at,
          everAbnormal,
          points,
        };
        tests.set(line.testId, item);
      }
      item.timesBooked += 1;
      item.testName = line.testName;
      item.lastBookedOn = row.created_at;
      item.everAbnormal = everAbnormal;
      item.points = points;
      visitTests.push({ key: line.testId, testId: line.testId, testName: line.testName, everAbnormal });
    }
    visits.push({
      registrationId: row.id,
      registeredOn: row.created_at,
      invoice: String(row.invoice_number || ""),
      tests: visitTests,
    });
  }

  const lifetime = Array.from(tests.values()).sort((a, b) => {
    if (a.everAbnormal !== b.everAbnormal) return a.everAbnormal ? -1 : 1;
    return timeOf(b.lastBookedOn) - timeOf(a.lastBookedOn);
  });

  return { tests: lifetime, visits };
}

export async function fetchRegistrationsForMobile(mobile10: string): Promise<RegistrationHistoryRow[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const [{ data, error }, oldest] = await Promise.all([
    supabase
      .from("patient_registrations")
      .select(REG_COLUMNS)
      .eq("bill_cancelled", false)
      .ilike("mobile_number", `%${mobile10}%`)
      .order("created_at", { ascending: false })
      .limit(300),
    supabase
      .from("patient_registrations")
      .select(REG_COLUMNS)
      .eq("bill_cancelled", false)
      .ilike("mobile_number", `%${mobile10}%`)
      .order("created_at", { ascending: true })
      .limit(1),
  ]);
  if (error) throw new Error(error.message);
  if (oldest.error) throw new Error(oldest.error.message);
  const rows = [...(oldest.data || []), ...(data || [])] as RegistrationHistoryRow[];
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id) || last10(row.mobile_number) !== mobile10) return false;
    seen.add(row.id);
    return true;
  });
}

export async function fetchUmrReturnRows(umr: string): Promise<{ regs: RegistrationHistoryRow[]; reports: ApprovedHistoryRow[] }> {
  const { supabase } = await import("@/integrations/supabase/client");
  const [regRes, reportRes] = await Promise.all([
    supabase
      .from("patient_registrations")
      .select(REG_COLUMNS)
      .eq("umr_number", umr)
      .eq("bill_cancelled", false)
      .order("created_at", { ascending: true })
      .limit(100),
    supabase
      .from("approved_reports")
      .select("registration_id, registration_date, approval_date, test_results")
      .eq("umr_number", umr)
      .limit(100),
  ]);
  if (regRes.error) throw new Error(regRes.error.message);
  if (reportRes.error) throw new Error(reportRes.error.message);
  return {
    regs: (regRes.data || []) as RegistrationHistoryRow[],
    reports: (reportRes.data || []) as ApprovedHistoryRow[],
  };
}
