// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildUmrReturnHistory, summarizeMobileRegistrations, type RegistrationHistoryRow } from "@/lib/estimateReturnHistory";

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
    expect(summary.patients[0]).toMatchObject({ umr: "UMR2", displayName: "Mrs. PRIYA" });
    expect(summary.firstVisit).toBe("2024-01-12T08:00:00.000Z");
    expect(summary.lastVisit).toBe("2026-11-20T08:00:00.000Z");
  });

  it("keeps a test highlighted when any earlier result was abnormal and uses the approved range", () => {
    const history = buildUmrReturnHistory(
      [
        reg({
          id: "a",
          created_at: "2024-01-12T04:30:00.000Z",
          umr_number: "UMR1",
          tests: [{ test_id: "sgpt", test_name: "SGPT" }],
        }),
        reg({
          id: "b",
          created_at: "2025-06-02T04:30:00.000Z",
          umr_number: "UMR1",
          tests: [{ test_id: "sgpt", test_name: "SGPT" }, { test_id: "cbc", test_name: "CBC" }],
          cancelled_tests: [{ test_id: "cbc" }],
        }),
        reg({
          id: "c",
          created_at: "2026-11-19T04:30:00.000Z",
          umr_number: "UMR1",
          tests: [{ test_id: "sgpt", test_name: "SGPT" }],
        }),
      ],
      [
        {
          registration_id: "a",
          approval_date: "2024-01-13T00:00:00.000Z",
          test_results: [{ test_id: "sgpt", parameter_name: "SGPT", result_value: "86", reference_range: "0-40", flag: "H", unit: "U/L" }],
        },
        {
          registration_id: "b",
          approval_date: "2025-06-03T00:00:00.000Z",
          test_results: [{ test_id: "sgpt", parameter_name: "SGPT", result_value: "32", reference_range: "0-41", flag: "N", unit: "U/L" }],
        },
        {
          registration_id: "c",
          approval_date: "2026-11-20T00:00:00.000Z",
          test_results: [{ test_id: "sgpt", parameter_name: "SGPT", result_value: "28", reference_range: "0-41", flag: "", unit: "U/L" }],
        },
      ],
    );

    expect(history.tests).toHaveLength(1);
    expect(history.tests[0].everAbnormal).toBe(true);
    expect(history.tests[0].timesBooked).toBe(3);
    expect(history.tests[0].points.map((point) => ({
      on: point.registeredOn,
      value: point.value,
      range: point.referenceRange,
      abnormal: point.abnormal,
    }))).toEqual([
      { on: "2024-01-12T04:30:00.000Z", value: "86", range: "0-40", abnormal: true },
      { on: "2025-06-02T04:30:00.000Z", value: "32", range: "0-41", abnormal: false },
      { on: "2026-11-19T04:30:00.000Z", value: "28", range: "0-41", abnormal: false },
    ]);
    expect(history.visits).toHaveLength(3);
    expect(history.visits[1].tests.map((test) => test.testName)).toEqual(["SGPT"]);
  });
});
