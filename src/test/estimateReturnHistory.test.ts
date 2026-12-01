// @vitest-environment node
import { describe, expect, it } from "vitest";
import { attachPackageContents, buildUmrReturnHistory, mergeMasterPatients, pickLastAbnormal, pickVisitAbnormal, summarizeMobileRegistrations, type RegistrationHistoryRow } from "@/lib/estimateReturnHistory";

function reg(partial: Partial<RegistrationHistoryRow> & Pick<RegistrationHistoryRow, "id" | "created_at">): RegistrationHistoryRow {
  return { bill_cancelled: false, ...partial };
}

describe("estimate return history", () => {
  it("counts unique UMRs and the first and last visit on the mobile", () => {
    const summary = summarizeMobileRegistrations([
      reg({ id: "1", created_at: "2024-01-12T08:00:00.000Z", umr_number: "umr1", title: "Mr.", patient_name: "RAJ" }),
      reg({ id: "2", created_at: "2025-03-01T08:00:00.000Z", umr_number: "UMR1", title: "Mr.", patient_name: "RAJ" }),
      reg({ id: "3", created_at: "2026-11-20T08:00:00.000Z", umr_number: "UMR2", title: "Mrs.", patient_name: "PRIYA" }),
      reg({ id: "4", created_at: "2026-11-21T08:00:00.000Z", umr_number: "", patient_name: "WALK IN", bill_cancelled: true }),
    ]);
    expect(summary.patients).toHaveLength(2);
    expect(summary.patients[0]).toMatchObject({
      umr: "UMR2",
      displayName: "Mrs. PRIYA",
      firstVisit: "2026-11-20T08:00:00.000Z",
      lastVisit: "2026-11-20T08:00:00.000Z",
    });
    expect(summary.patients[1]).toMatchObject({
      umr: "UMR1",
      firstVisit: "2024-01-12T08:00:00.000Z",
      lastVisit: "2025-03-01T08:00:00.000Z",
    });
    expect(summary.firstVisit).toBe("2024-01-12T08:00:00.000Z");
    expect(summary.lastVisit).toBe("2026-11-20T08:00:00.000Z");
  });

  it("adds a register-only patient and does not repeat the same UMR or name", () => {
    const summary = summarizeMobileRegistrations([
      reg({ id: "1", created_at: "2026-01-01T08:00:00.000Z", umr_number: "UMR1", title: "Mr.", patient_name: "RAJ" }),
    ]);
    const merged = mergeMasterPatients(summary, [
      { umr: "UMR1", displayName: "Mr. RAJ", firstVisit: "", lastVisit: "" },
      { umr: "UMR9", displayName: "Mrs. PRITANSHI", firstVisit: "", lastVisit: "" },
      { umr: "", displayName: "PRITANSHI", firstVisit: "", lastVisit: "" },
      { umr: "", displayName: "ANKIT", firstVisit: "", lastVisit: "" },
    ]);
    expect(merged.patients.map((patient) => patient.umr)).toEqual(["UMR1", "UMR9", "~ANKIT"]);
    expect(merged.patients[1].displayName).toBe("Mrs. PRITANSHI");
  });

  it("marks a booked test abnormal from the id list and skips cancelled lines", () => {
    const history = buildUmrReturnHistory(
      [
        reg({
          id: "a",
          created_at: "2024-01-12T04:30:00.000Z",
          tests: [{ test_id: "sgpt", test_name: "SGPT" }],
        }),
        reg({
          id: "b",
          created_at: "2025-06-02T04:30:00.000Z",
          tests: [{ test_id: "sgpt", test_name: "SGPT" }, { test_id: "cbc", test_name: "CBC" }],
          cancelled_tests: [{ test_id: "cbc" }],
        }),
        reg({
          id: "c",
          created_at: "2026-11-19T04:30:00.000Z",
          tests: [{ test_id: "sgpt", test_name: "SGPT" }],
        }),
      ],
      [{ registrationId: "a", testId: "sgpt" }],
    );

    expect(history.tests).toHaveLength(1);
    expect(history.tests[0].everAbnormal).toBe(true);
    expect(history.tests[0].timesBooked).toBe(3);
    expect(history.visits).toHaveLength(3);
    expect(history.visits[0].tests[0].abnormalThisVisit).toBe(true);
    expect(history.visits[1].tests.map((test) => test.testName)).toEqual(["SGPT"]);
    expect(history.visits[1].tests[0].abnormalThisVisit).toBe(false);
    expect(history.visits[2].tests[0].abnormalThisVisit).toBe(false);
  });

  it("omits a cancelled bill and a cancelled test", () => {
    const history = buildUmrReturnHistory(
      [
        reg({
          id: "cancelled-bill",
          created_at: "2026-02-01T04:30:00.000Z",
          bill_cancelled: true,
          tests: [{ test_id: "sgpt", test_name: "SGPT" }],
        }),
        reg({
          id: "partial",
          created_at: "2026-03-01T04:30:00.000Z",
          tests: [{ test_id: "cbc", test_name: "CBC" }, { test_id: "sgpt", test_name: "SGPT" }],
          cancelled_tests: [{ test_id: "sgpt", test_name: "SGPT" }],
        }),
      ],
      [{ registrationId: "cancelled-bill", testId: "sgpt" }, { registrationId: "partial", testId: "sgpt" }],
    );

    expect(history.tests.map((test) => test.testName)).toEqual(["CBC"]);
    expect(history.visits).toHaveLength(1);
    expect(history.visits[0].tests.map((test) => test.testName)).toEqual(["CBC"]);
    expect(history.tests[0].everAbnormal).toBe(false);
  });

  it("lists a package's tests under the package name and highlights only the abnormal ones", () => {
    const history = attachPackageContents(
      buildUmrReturnHistory(
        [
          reg({
            id: "a",
            created_at: "2026-01-01T04:30:00.000Z",
            tests: [{ test_id: "sehat", test_name: "SEHAT 1" }],
          }),
          reg({
            id: "b",
            created_at: "2026-06-01T04:30:00.000Z",
            tests: [{ test_id: "sehat", test_name: "SEHAT 1" }, { test_id: "cbc", test_name: "CBC" }],
          }),
        ],
        [{ registrationId: "a", testId: "sgpt" }],
      ),
      [{ packageId: "sehat", tests: [{ testId: "cbc", testName: "CBC" }, { testId: "sgpt", testName: "SGPT" }, { testId: "tsh", testName: "TSH" }] }],
      [{ registrationId: "a", testId: "sgpt" }],
    );

    const sehat = history.tests.find((test) => test.testId === "sehat");
    expect(sehat?.isPackage).toBe(true);
    expect(sehat?.everAbnormal).toBe(true);
    expect(sehat?.includedTests.map((test) => test.testName)).toEqual(["SGPT"]);
    expect(sehat?.includedTests[0]).toMatchObject({ lastBookedOn: "2026-06-01T04:30:00.000Z", timesBooked: 2 });
    expect(history.tests.find((test) => test.testId === "sgpt")).toBeUndefined();
    expect(history.tests.find((test) => test.testId === "tsh")).toMatchObject({ everAbnormal: false, isPackage: false, timesBooked: 2 });
    expect(history.tests.find((test) => test.testId === "cbc")).toMatchObject({ timesBooked: 2, lastBookedOn: "2026-06-01T04:30:00.000Z" });
    expect(history.visits[0].tests[0].includedTests.map((test) => test.testName)).toEqual(["CBC", "SGPT", "TSH"]);
    expect(history.visits[0].tests[0].includedTests[1].abnormalThisVisit).toBe(true);
    expect(history.visits[1].tests[0].abnormalThisVisit).toBe(false);
    expect(history.visits[1].tests[1].isPackage).toBe(false);
  });

  it("keeps only the abnormal parameters from the latest abnormal visit", () => {
    const rows = pickLastAbnormal(
      [
        {
          registration_id: "a",
          approval_date: "2026-09-05T00:00:00.000Z",
          test_results: [
            { test_id: "cbc", test_name: "CBC", parameter_name: "Haemoglobin", result_value: "11", reference_range: "13-17", flag: "L", unit: "g/dL" },
            { test_id: "cbc", test_name: "CBC", parameter_name: "PCV", result_value: "38", reference_range: "40-50", flag: "L", unit: "%" },
          ],
        },
        {
          registration_id: "b",
          approval_date: "2026-09-30T00:00:00.000Z",
          test_results: [
            { test_id: "cbc", test_name: "CBC", parameter_name: "Haemoglobin", result_value: "12.2", reference_range: "13-17 g/dL", flag: "L", unit: "g/dL" },
            { test_id: "cbc", test_name: "CBC", parameter_name: "WBC", result_value: "7000", reference_range: "4000-11000", flag: "N", unit: "/µL" },
            { test_id: "sgpt", test_name: "SGPT", parameter_name: "SGPT", result_value: "80", reference_range: "0-40", flag: "H", unit: "U/L" },
          ],
        },
      ],
      [
        reg({ id: "a", created_at: "2026-09-04T04:30:00.000Z" }),
        reg({ id: "b", created_at: "2026-09-29T04:30:00.000Z" }),
      ],
      "cbc",
    );

    expect(rows).toEqual([
      {
        registeredOn: "2026-09-29T04:30:00.000Z",
        testName: "CBC",
        parameterName: "Haemoglobin",
        value: "12.2",
        unit: "g/dL",
        referenceRange: "13-17 g/dL",
        flag: "L",
      },
    ]);
    expect(pickVisitAbnormal(
      [
        {
          registration_id: "a",
          test_results: [
            { test_id: "cbc", test_name: "CBC", parameter_name: "PCV", result_value: "38", reference_range: "40-50", flag: "L", unit: "%" },
            { test_id: "cbc", test_name: "CBC", parameter_name: "WBC", result_value: "7000", reference_range: "4000-11000", flag: "N", unit: "/µL" },
          ],
        },
        {
          registration_id: "b",
          test_results: [
            { test_id: "cbc", test_name: "CBC", parameter_name: "Haemoglobin", result_value: "12.2", reference_range: "13-17", flag: "L", unit: "g/dL" },
          ],
        },
      ],
      [reg({ id: "a", created_at: "2026-09-04T04:30:00.000Z" })],
      "cbc",
      "a",
    ).map((row) => row.parameterName)).toEqual(["PCV"]);
  });
});
