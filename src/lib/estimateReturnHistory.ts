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
  firstVisit: string;
  lastVisit: string;
};

export type MobileReturnSummary = {
  patients: ReturnPatient[];
  firstVisit: string | null;
  lastVisit: string | null;
};

export type LastAbnormalRow = {
  registeredOn: string;
  testName: string;
  parameterName: string;
  value: string;
  unit: string;
  referenceRange: string;
  flag: string;
};

export type PackageMember = {
  testId: string;
  testName: string;
  everAbnormal: boolean;
  abnormalThisVisit: boolean;
  lastBookedOn: string;
  timesBooked: number;
};

export type LifetimeTest = {
  key: string;
  testId: string;
  testName: string;
  timesBooked: number;
  lastBookedOn: string;
  everAbnormal: boolean;
  isPackage: boolean;
  includedTests: PackageMember[];
};

export type VisitTests = {
  registrationId: string;
  registeredOn: string;
  invoice: string;
  tests: {
    key: string;
    testId: string;
    testName: string;
    abnormalThisVisit: boolean;
    isPackage: boolean;
    includedTests: PackageMember[];
  }[];
};

export type PackageContents = {
  packageId: string;
  tests: { testId: string; testName: string }[];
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
  const patients = new Map<string, { umr: string; displayName: string; at: number; firstVisit: string; lastVisit: string }>();

  for (const row of live) {
    const at = timeOf(row.created_at);
    if (!firstVisit || at < timeOf(firstVisit)) firstVisit = row.created_at;
    if (!lastVisit || at > timeOf(lastVisit)) lastVisit = row.created_at;
    const umr = umrKey(row.umr_number);
    if (!umr) continue;
    const name = formatPatientDisplayName(row.title, row.patient_name, row.gender);
    const prev = patients.get(umr);
    if (!prev) {
      patients.set(umr, { umr, displayName: name, at, firstVisit: row.created_at, lastVisit: row.created_at });
      continue;
    }
    if (at < timeOf(prev.firstVisit)) prev.firstVisit = row.created_at;
    if (at >= prev.at) {
      prev.at = at;
      prev.lastVisit = row.created_at;
      prev.displayName = name;
    }
  }

  return {
    patients: Array.from(patients.values())
      .sort((a, b) => b.at - a.at)
      .map(({ umr, displayName, firstVisit: patientFirst, lastVisit: patientLast }) => ({
        umr,
        displayName,
        firstVisit: patientFirst,
        lastVisit: patientLast,
      })),
    firstVisit,
    lastVisit,
  };
}

function personNameKey(displayName: string): string {
  return displayName.replace(/^(mr|mrs|ms|miss|dr|master|baby of)\.?\s+/i, "").trim().toUpperCase();
}

/** A leading "~" marks a name from an estimate that has no UMR, so it is not looked up as a visit. */
export function isNamedOnlyPatient(umr: string): boolean {
  return umr.startsWith("~");
}

/** Add register and estimate patients that have no bill on this number yet. Same UMR or same name is not repeated. */
export function mergeMasterPatients(summary: MobileReturnSummary, extra: ReturnPatient[]): MobileReturnSummary {
  const knownUmr = new Set(summary.patients.map((patient) => patient.umr));
  const knownNames = new Set(summary.patients.map((patient) => personNameKey(patient.displayName)).filter(Boolean));
  const added: ReturnPatient[] = [];
  for (const patient of extra) {
    const nameKey = personNameKey(patient.displayName);
    if (!patient.umr || isNamedOnlyPatient(patient.umr)) {
      if (!nameKey || nameKey === "—" || knownNames.has(nameKey)) continue;
      knownNames.add(nameKey);
      added.push({ ...patient, umr: `~${nameKey}` });
      continue;
    }
    if (knownUmr.has(patient.umr)) continue;
    knownUmr.add(patient.umr);
    if (nameKey) knownNames.add(nameKey);
    added.push(patient);
  }
  if (added.length === 0) return summary;
  return { ...summary, patients: [...summary.patients, ...added] };
}

type SnapshotLine = {
  registrationId: string;
  registeredOn: string;
  testId: string;
  testName: string;
  parameterName: string;
  value: string;
  unit: string;
  referenceRange: string;
  flag: string;
  approvalAt: number;
};

function snapshotLines(report: ApprovedHistoryRow, registeredOn: Map<string, string>): SnapshotLine[] {
  if (!Array.isArray(report.test_results)) return [];
  const registrationId = String(report.registration_id || "");
  if (!registrationId) return [];
  const when = registeredOn.get(registrationId) || report.registration_date || "";
  const approvalAt = timeOf(report.approval_date);
  const out: SnapshotLine[] = [];
  for (const raw of report.test_results) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as {
      test_id?: string;
      test_name?: string;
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
      registrationId,
      registeredOn: when,
      testId,
      testName: String(row.test_name || "").trim(),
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

/** Abnormal parameters from only the latest visit where this test was abnormal. */
export function pickLastAbnormal(
  reports: ApprovedHistoryRow[],
  registrations: RegistrationHistoryRow[],
  testId: string,
): LastAbnormalRow[] {
  const wanted = testId.trim();
  if (!wanted) return [];
  const registeredOn = new Map<string, string>();
  for (const row of registrations) {
    if (!row.bill_cancelled && row.created_at) registeredOn.set(row.id, row.created_at);
  }
  const best = new Map<string, SnapshotLine>();
  for (const report of reports) {
    for (const line of snapshotLines(report, registeredOn)) {
      if (line.testId !== wanted) continue;
      const key = `${line.registrationId}|${line.parameterName.toLowerCase() || line.value}`;
      const prev = best.get(key);
      if (!prev || line.approvalAt >= prev.approvalAt) best.set(key, line);
    }
  }
  return rowsFromVisit(Array.from(best.values()), null);
}

function toAbnormalRow(line: SnapshotLine): LastAbnormalRow {
  return {
    registeredOn: line.registeredOn,
    testName: line.testName,
    parameterName: line.parameterName,
    value: line.value,
    unit: line.unit,
    referenceRange: line.referenceRange,
    flag: line.flag,
  };
}

function rowsFromVisit(lines: SnapshotLine[], registrationId: string | null): LastAbnormalRow[] {
  const abnormal = lines.filter((line) => isAbnormalFlag(line.flag));
  if (abnormal.length === 0) return [];
  const visitId = registrationId || [...abnormal].sort((a, b) => timeOf(b.registeredOn) - timeOf(a.registeredOn))[0].registrationId;
  return abnormal
    .filter((line) => line.registrationId === visitId)
    .sort((a, b) => a.parameterName.localeCompare(b.parameterName))
    .map(toAbnormalRow);
}

/** Abnormal parameters of this test on one registration, not the patient's latest abnormal visit. */
export function pickVisitAbnormal(
  reports: ApprovedHistoryRow[],
  registrations: RegistrationHistoryRow[],
  testId: string,
  registrationId: string,
): LastAbnormalRow[] {
  const wanted = testId.trim();
  const visitId = registrationId.trim();
  if (!wanted || !visitId) return [];
  const registeredOn = new Map<string, string>();
  for (const row of registrations) {
    if (!row.bill_cancelled && row.created_at) registeredOn.set(row.id, row.created_at);
  }
  const best = new Map<string, SnapshotLine>();
  for (const report of reports) {
    for (const line of snapshotLines(report, registeredOn)) {
      if (line.testId !== wanted || line.registrationId !== visitId) continue;
      const key = `${line.parameterName.toLowerCase() || line.value}`;
      const prev = best.get(key);
      if (!prev || line.approvalAt >= prev.approvalAt) best.set(key, line);
    }
  }
  return rowsFromVisit(Array.from(best.values()), visitId);
}

export type AbnormalVisit = { registrationId: string; testId: string };

export function buildUmrReturnHistory(
  registrations: RegistrationHistoryRow[],
  abnormalVisits: Iterable<AbnormalVisit>,
): UmrReturnHistory {
  const onVisit = new Set<string>();
  const abnormalTests = new Set<string>();
  for (const hit of abnormalVisits) {
    const registrationId = String(hit.registrationId || "").trim();
    const testId = String(hit.testId || "").trim();
    if (!registrationId || !testId) continue;
    onVisit.add(`${registrationId}|${testId}`);
    abnormalTests.add(testId);
  }
  const regs = registrations
    .filter((row) => !row.bill_cancelled && row.created_at)
    .slice()
    .sort((a, b) => timeOf(a.created_at) - timeOf(b.created_at));

  const tests = new Map<string, LifetimeTest>();
  const visits: VisitTests[] = [];

  for (const row of regs) {
    const lines = bookedTests(row);
    if (lines.length === 0) continue;
    const visitTests: VisitTests["tests"] = [];
    for (const line of lines) {
      const everAbnormal = abnormalTests.has(line.testId);
      const abnormalThisVisit = onVisit.has(`${row.id}|${line.testId}`);
      let item = tests.get(line.testId);
      if (!item) {
        item = {
          key: line.testId,
          testId: line.testId,
          testName: line.testName,
          timesBooked: 0,
          lastBookedOn: row.created_at,
          everAbnormal,
          isPackage: false,
          includedTests: [],
        };
        tests.set(line.testId, item);
      }
      item.timesBooked += 1;
      item.testName = line.testName;
      item.lastBookedOn = row.created_at;
      item.everAbnormal = everAbnormal;
      visitTests.push({
        key: line.testId,
        testId: line.testId,
        testName: line.testName,
        abnormalThisVisit,
        isPackage: false,
        includedTests: [],
      });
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

function abnormalSets(abnormalVisits: Iterable<AbnormalVisit>) {
  const onVisit = new Set<string>();
  const abnormalTests = new Set<string>();
  for (const hit of abnormalVisits) {
    const registrationId = String(hit.registrationId || "").trim();
    const testId = String(hit.testId || "").trim();
    if (!registrationId || !testId) continue;
    onVisit.add(`${registrationId}|${testId}`);
    abnormalTests.add(testId);
  }
  return { onVisit, abnormalTests };
}

/** Put each booked package's tests under that package, and highlight a test that was abnormal. */
export function attachPackageContents(
  history: UmrReturnHistory,
  packages: PackageContents[],
  abnormalVisits: Iterable<AbnormalVisit>,
): UmrReturnHistory {
  const byId = new Map(packages.map((pkg) => [pkg.packageId, pkg.tests]));
  if (byId.size === 0) return history;
  const { onVisit, abnormalTests } = abnormalSets(abnormalVisits);

  const bookingStats = (testId: string) => {
    let timesBooked = 0;
    let lastBookedOn = "";
    for (const visit of history.visits) {
      const direct = visit.tests.some((test) => test.testId === testId);
      const viaPackage = visit.tests.some((test) => {
        const members = byId.get(test.testId);
        return !!members?.some((member) => member.testId === testId);
      });
      if (!direct && !viaPackage) continue;
      timesBooked += 1;
      if (!lastBookedOn || timeOf(visit.registeredOn) > timeOf(lastBookedOn)) lastBookedOn = visit.registeredOn;
    }
    return { timesBooked, lastBookedOn };
  };

  const packaged = history.tests.map((test) => {
    if (!byId.has(test.testId)) return test;
    const includedTests = (byId.get(test.testId) || []).map((member) => {
      const stats = bookingStats(member.testId);
      return {
        testId: member.testId,
        testName: member.testName,
        everAbnormal: abnormalTests.has(member.testId),
        abnormalThisVisit: false,
        lastBookedOn: stats.lastBookedOn,
        timesBooked: stats.timesBooked,
      };
    });
    return {
      ...test,
      isPackage: true,
      includedTests,
      everAbnormal: test.everAbnormal || includedTests.some((member) => member.everAbnormal),
    };
  });

  const shownUnderPackage = new Set<string>();
  for (const test of packaged) {
    if (!test.isPackage) continue;
    for (const member of test.includedTests) {
      if (member.everAbnormal) shownUnderPackage.add(member.testId);
    }
  }

  const known = new Set(packaged.map((test) => test.testId));
  const extras: LifetimeTest[] = [];
  for (const test of packaged) {
    if (!test.isPackage) continue;
    for (const member of test.includedTests) {
      if (member.everAbnormal || known.has(member.testId)) continue;
      known.add(member.testId);
      extras.push({
        key: member.testId,
        testId: member.testId,
        testName: member.testName,
        timesBooked: member.timesBooked,
        lastBookedOn: member.lastBookedOn,
        everAbnormal: false,
        isPackage: false,
        includedTests: [],
      });
    }
  }

  const tests = [
    ...packaged.map((test) => {
      if (test.isPackage) {
        return { ...test, includedTests: test.includedTests.filter((member) => member.everAbnormal) };
      }
      if (shownUnderPackage.has(test.testId)) return null;
      const stats = bookingStats(test.testId);
      if (stats.timesBooked === 0) return test;
      return { ...test, timesBooked: stats.timesBooked, lastBookedOn: stats.lastBookedOn };
    }).filter((test): test is LifetimeTest => test !== null),
    ...extras,
  ].sort((a, b) => {
    if (a.everAbnormal !== b.everAbnormal) return a.everAbnormal ? -1 : 1;
    return timeOf(b.lastBookedOn) - timeOf(a.lastBookedOn);
  });

  const visits = history.visits.map((visit) => ({
    ...visit,
    tests: visit.tests.map((test) => {
      if (!byId.has(test.testId)) return test;
      const includedTests = (byId.get(test.testId) || []).map((member) => ({
        testId: member.testId,
        testName: member.testName,
        everAbnormal: abnormalTests.has(member.testId),
        abnormalThisVisit: onVisit.has(`${visit.registrationId}|${member.testId}`),
        lastBookedOn: visit.registeredOn,
        timesBooked: 1,
      }));
      return {
        ...test,
        isPackage: true,
        includedTests,
        abnormalThisVisit: test.abnormalThisVisit || includedTests.some((member) => member.abnormalThisVisit),
      };
    }),
  }));

  return { tests, visits };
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
    const digits = String(row.mobile_number || "").replace(/\D/g, "");
    if (seen.has(row.id) || (last10(row.mobile_number) !== mobile10 && !digits.includes(mobile10))) return false;
    seen.add(row.id);
    return true;
  });
}

function matchesMobile(raw: string | null | undefined, mobile10: string): boolean {
  const digits = String(raw || "").replace(/\D/g, "");
  return last10(raw) === mobile10 || digits.includes(mobile10);
}

export async function fetchMasterPatientsForMobile(mobile10: string): Promise<ReturnPatient[]> {
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data, error } = await supabase
      .from("patient_master")
      .select("umr_id, patient_name, title, gender, mobile_number")
      .ilike("mobile_number", `%${mobile10}%`)
      .limit(30);
    if (error || !data) return [];
    const seen = new Set<string>();
    const patients: ReturnPatient[] = [];
    for (const row of data) {
      if (!matchesMobile(row.mobile_number, mobile10)) continue;
      const umr = umrKey(row.umr_id);
      if (!umr || seen.has(umr)) continue;
      seen.add(umr);
      patients.push({
        umr,
        displayName: formatPatientDisplayName(row.title, row.patient_name, row.gender),
        firstVisit: "",
        lastVisit: "",
      });
    }
    return patients;
  } catch {
    return [];
  }
}

export async function fetchEstimatePatientsForMobile(mobile10: string): Promise<ReturnPatient[]> {
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data, error } = await supabase
      .from("estimates")
      .select("umr_number, patient_name, title, gender, whatsapp_number")
      .ilike("whatsapp_number", `%${mobile10}%`)
      .limit(30);
    if (error || !data) return [];
    const seen = new Set<string>();
    const patients: ReturnPatient[] = [];
    for (const row of data) {
      if (!matchesMobile(row.whatsapp_number, mobile10)) continue;
      const umr = umrKey(row.umr_number);
      const displayName = formatPatientDisplayName(row.title, row.patient_name, row.gender);
      const key = umr || personNameKey(displayName);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      patients.push({ umr, displayName, firstVisit: "", lastVisit: "" });
    }
    return patients;
  } catch {
    return [];
  }
}

export async function loadMobileReturnSummary(mobile10: string): Promise<MobileReturnSummary> {
  const [rows, masters, estimates] = await Promise.all([
    fetchRegistrationsForMobile(mobile10),
    fetchMasterPatientsForMobile(mobile10),
    fetchEstimatePatientsForMobile(mobile10),
  ]);
  return mergeMasterPatients(summarizeMobileRegistrations(rows), [...masters, ...estimates]);
}

export async function fetchUmrRegistrations(umr: string): Promise<RegistrationHistoryRow[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await supabase
    .from("patient_registrations")
    .select(REG_COLUMNS)
    .eq("umr_number", umr)
    .eq("bill_cancelled", false)
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) throw new Error(error.message);
  return (data || []) as RegistrationHistoryRow[];
}

/** Which visits had an abnormal result for each test. Result values stay on the server until a test is opened. */
export async function fetchAbnormalVisits(umr: string): Promise<AbnormalVisit[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await (supabase as any).rpc("estimate_umr_abnormal_visits", { p_umr: umr });
  if (error) throw new Error(error.message);
  return (data || []).map((row: { registration_id?: string; test_id?: string }) => ({
    registrationId: String(row.registration_id || "").trim(),
    testId: String(row.test_id || "").trim(),
  })).filter((row: AbnormalVisit) => row.registrationId && row.testId);
}

function leafTestName(row: { display_name?: string | null; test_name?: string | null } | null | undefined): string {
  return String(row?.display_name || row?.test_name || "").trim();
}

/** Tests currently included in the health check-up packages among these booked ids. */
export async function fetchPackageContents(testIds: string[]): Promise<PackageContents[]> {
  const ids = [...new Set(testIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return [];
  const { supabase } = await import("@/integrations/supabase/client");
  const { data: pkgs, error } = await supabase.from("health_checkups").select("id").in("id", ids);
  if (error) throw new Error(error.message);
  const packageIds = (pkgs || []).map((pkg) => pkg.id).filter(Boolean);
  if (packageIds.length === 0) return [];

  const [testsRes, profilesRes] = await Promise.all([
    supabase
      .from("health_checkup_tests")
      .select("health_checkup_id, test_id, display_order, tests(test_name, display_name)")
      .in("health_checkup_id", packageIds),
    supabase
      .from("health_checkup_profiles")
      .select("health_checkup_id, profile_id, display_order")
      .in("health_checkup_id", packageIds),
  ]);
  if (testsRes.error) throw new Error(testsRes.error.message);
  if (profilesRes.error) throw new Error(profilesRes.error.message);

  const profileIds = [...new Set((profilesRes.data || []).map((row) => row.profile_id).filter(Boolean))];
  let profileTests: Array<{ profile_id: string; test_id: string; display_order?: number; tests?: { test_name?: string | null; display_name?: string | null } | null }> = [];
  if (profileIds.length > 0) {
    const { data, error: profileError } = await supabase
      .from("billing_profile_tests")
      .select("profile_id, test_id, display_order, tests(test_name, display_name)")
      .in("profile_id", profileIds);
    if (profileError) throw new Error(profileError.message);
    profileTests = (data || []) as typeof profileTests;
  }

  const direct = testsRes.data || [];
  const profiles = profilesRes.data || [];
  return packageIds.map((packageId) => {
    const ordered: { testId: string; testName: string }[] = [];
    const seen = new Set<string>();
    const add = (testId: string | null | undefined, name: string) => {
      const id = String(testId || "").trim();
      if (!id || !name || seen.has(id)) return;
      seen.add(id);
      ordered.push({ testId: id, testName: name });
    };
    direct
      .filter((row) => row.health_checkup_id === packageId)
      .slice()
      .sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0))
      .forEach((row) => add(row.test_id, leafTestName(row.tests as { test_name?: string | null; display_name?: string | null } | null)));
    profiles
      .filter((row) => row.health_checkup_id === packageId)
      .slice()
      .sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0))
      .forEach((profile) => {
        profileTests
          .filter((row) => row.profile_id === profile.profile_id)
          .slice()
          .sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0))
          .forEach((row) => add(row.test_id, leafTestName(row.tests)));
      });
    return { packageId, tests: ordered };
  });
}

function mapAbnormalRow(row: {
  registered_on?: string;
  test_name?: string;
  parameter_name?: string;
  result_value?: string;
  unit?: string;
  reference_range?: string;
  flag?: string;
}): LastAbnormalRow {
  return {
    registeredOn: String(row.registered_on || ""),
    testName: String(row.test_name || "").trim(),
    parameterName: String(row.parameter_name || "").trim(),
    value: String(row.result_value || "").trim(),
    unit: String(row.unit || "").trim(),
    referenceRange: String(row.reference_range || "").trim(),
    flag: String(row.flag || "").trim(),
  };
}

/** Latest visit where this test was abnormal, abnormal parameters only. */
export async function fetchLastAbnormal(umr: string, testId: string): Promise<LastAbnormalRow[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await (supabase as any).rpc("estimate_test_last_abnormal", {
    p_umr: umr,
    p_test_id: testId,
  });
  if (error) throw new Error(error.message);
  return (data || []).map(mapAbnormalRow);
}

/** Abnormal parameters of this test on the selected visit only. */
export async function fetchVisitAbnormal(umr: string, testId: string, registrationId: string): Promise<LastAbnormalRow[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data, error } = await (supabase as any).rpc("estimate_test_visit_abnormal", {
    p_umr: umr,
    p_test_id: testId,
    p_registration_id: registrationId,
  });
  if (error) throw new Error(error.message);
  return (data || []).map(mapAbnormalRow);
}
