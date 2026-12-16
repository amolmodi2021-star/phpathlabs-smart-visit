import { describe, expect, it, vi } from "vitest";
import { portalCollectionStepLabel, portalMobileMatches, portalTestStatusLabel, portalTrendApprovedRows, previousReportTestCount, sortPreviousReports, sumVisitDue } from "@/lib/portalTracking";
import { buildReportHistoricalTrends } from "@/lib/reportHistoricalTrends";
import { bookRecommendedTestsMessage, earliestSampleGivenAt, existingSampleOfferOpen, parseRecommendedTests, recommendedAgoLabel, recommendedTestsWhatsAppMessage, visibleRecommendedTests } from "@/lib/recommendedTests";
import { reportTrackingCaptionLine } from "@/lib/reportShareLinks";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

describe("invoice tracking caption", () => {
  it("puts a blank line after the amount, then the bold label, the link, and the italic note", () => {
    expect(reportTrackingCaptionLine("https://lims.phpathlabs.com/r/ABC")).toBe(
      "\n\n*Track your reports :*\nhttps://lims.phpathlabs.com/r/ABC\n\n_If the link is not opening, then please save this number on your device and try opening the link again._",
    );
    expect(reportTrackingCaptionLine("  ")).toBe("");
  });
});

describe("portal tracking labels", () => {
  it("accepts only the registered 10-digit mobile number", () => {
    expect(portalMobileMatches("9876543210", "9876543210")).toBe(true);
    expect(portalMobileMatches("+91 98765 43210", "9876543210")).toBe(true);
    expect(portalMobileMatches("9876543210", "3210")).toBe(false);
    expect(portalMobileMatches("9876543210", "1990")).toBe(false);
    expect(portalMobileMatches("9876543210", "987654321")).toBe(false);
  });

  it("shows Pending for pending collection and repeat collection", () => {
    const tubes = [
      { status: "pending", test_ids: ["cbc"], collected_at: null, accepted_at: null },
      { status: "pending", test_ids: ["esr"], collected_at: null, accepted_at: null },
    ];
    expect(portalTestStatusLabel({
      tubes,
      testId: "cbc",
      hasApproved: false,
      hasVerified: false,
      hasEntered: false,
    }).statusLabel).toBe("Pending");
    expect(portalTestStatusLabel({
      tubes,
      testId: "esr",
      hasApproved: false,
      hasVerified: false,
      hasEntered: false,
    }).statusLabel).toBe("Pending");
  });

  it("names the collection step Pending, Collect later, or Collected", () => {
    expect(portalCollectionStepLabel("Pending")).toBe("Pending");
    expect(portalCollectionStepLabel("Collect later")).toBe("Collect later");
    expect(portalCollectionStepLabel("Sample collected")).toBe("Collected");
    expect(portalCollectionStepLabel("Report ready")).toBe("Collected");
  });

  it("shows Collect later for a deferred tube", () => {
    expect(portalTestStatusLabel({
      tubes: [{ status: "deferred", test_ids: ["tsh"], collected_at: null, accepted_at: null }],
      testId: "tsh",
      hasApproved: false,
      hasVerified: false,
      hasEntered: false,
    }).statusLabel).toBe("Collect later");
  });

  it("keeps a repeat pending tube as Pending even if an older collected tube is still listed", () => {
    expect(portalTestStatusLabel({
      tubes: [
        { status: "collected", test_ids: ["esr"], collected_at: "2026-08-01T00:00:00.000Z", accepted_at: null },
        { status: "pending", test_ids: ["esr"], collected_at: null, accepted_at: null },
      ],
      testId: "esr",
      hasApproved: false,
      hasVerified: false,
      hasEntered: false,
    }).statusLabel).toBe("Pending");
  });

  it("lists previous reports with the latest date first", () => {
    const ordered = sortPreviousReports([
      { id: "old", registration_date: "2026-01-02T00:00:00.000Z", approval_date: "2026-01-03T00:00:00.000Z" },
      { id: "new", registration_date: "2026-12-01T00:00:00.000Z", approval_date: "2026-12-02T00:00:00.000Z" },
      { id: "mid", registration_date: null, approval_date: "2026-06-15T00:00:00.000Z" },
    ]);
    expect(ordered.map((row) => row.id)).toEqual(["new", "mid", "old"]);
  });

  it("counts a multi-parameter test once", () => {
    const cbc = Array.from({ length: 28 }, (_, index) => ({
      test_id: "cbc",
      test_name: "CBC",
      parameter_name: `Parameter ${index + 1}`,
    }));
    expect(previousReportTestCount([
      ...cbc,
      { test_id: "sgpt", test_name: "SGPT", parameter_name: "SGPT" },
    ])).toBe(2);
    expect(previousReportTestCount(null)).toBe(0);
  });

  it("sums visit dues and ignores an empty list only via the fallback", () => {
    expect(sumVisitDue([{ due_amount: 40 }, { due_amount: 10 }], 5)).toBe(50);
    expect(sumVisitDue([], 80)).toBe(80);
    expect(sumVisitDue([{ due_amount: 0 }], 25)).toBe(0);
  });
});

describe("recommended tests", () => {
  it("spells out how long ago", () => {
    const now = new Date("2026-12-16T00:00:00.000Z");
    expect(recommendedAgoLabel("2026-10-16T00:00:00.000Z", now)).toBe("2 months ago");
    expect(recommendedAgoLabel("2025-09-16T00:00:00.000Z", now)).toBe("1 year 3 months ago");
    expect(recommendedAgoLabel("2025-12-16T00:00:00.000Z", now)).toBe("1 year ago");
    expect(recommendedAgoLabel("2026-11-16T00:00:00.000Z", now)).toBe("1 month ago");
    expect(recommendedAgoLabel("2026-12-01T00:00:00.000Z", now)).toBe("less than a month ago");
  });

  it("drafts one WhatsApp line per selected test", () => {
    expect(recommendedTestsWhatsAppMessage("2609100001", ["CBC", "TSH"])).toBe(
      [
        "Hello, I would like to add the following tests, Let me know whether the tests can be processed from the samples that i have given for invoice number: 2609100001. Test details:",
        "- CBC",
        "- TSH",
      ].join("\n"),
    );
  });

  it("keeps the existing-sample offer through the next midnight in India", () => {
    const given = "2026-12-16T04:30:00.000Z";
    expect(existingSampleOfferOpen(given, new Date("2026-12-16T18:00:00.000Z"))).toBe(true);
    expect(existingSampleOfferOpen(given, new Date("2026-12-17T18:29:00.000Z"))).toBe(true);
    expect(existingSampleOfferOpen(given, new Date("2026-12-17T18:30:00.000Z"))).toBe(false);
  });

  it("drafts a booking message once a fresh sample is required", () => {
    expect(bookRecommendedTestsMessage(["CBC", "TSH"])).toBe(
      [
        "Hi, I would like to book the following tests:",
        "Tests details:",
        "- CBC",
        "- TSH",
      ].join("\n"),
    );
    expect(earliestSampleGivenAt(
      [{ collected_at: "2026-12-16T08:00:00.000Z" }, { collected_at: null }],
      "2026-12-15T04:00:00.000Z",
    )).toBe("2026-12-16T08:00:00.000Z");
  });

  const now = Date.parse("2026-12-16T04:00:00.000Z");
  const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();

  it("hides abnormal tests booked in the last 20 days and keeps older ones", () => {
    const rows = parseRecommendedTests([
      { test_id: "tsh", test_name: "TSH", last_booked_on: daysAgo(5), times_booked: 2, is_package: false },
      { test_id: "cbc", test_name: "CBC", last_booked_on: daysAgo(21), times_booked: 3, is_package: false },
      { test_id: "edge", test_name: "ESR", last_booked_on: daysAgo(20), times_booked: 1, is_package: false },
    ]);
    expect(visibleRecommendedTests(rows, now).map((test) => test.testName)).toEqual(["CBC"]);
  });

  it("hides a package once every abnormal member was done in the last 20 days", () => {
    const rows = parseRecommendedTests([
      {
        test_id: "pkg",
        test_name: "Health Check",
        last_booked_on: daysAgo(40),
        times_booked: 1,
        is_package: true,
        included: [
          { test_id: "tsh", test_name: "TSH", last_booked_on: daysAgo(4), times_booked: 2 },
          { test_id: "hb", test_name: "Haemoglobin", last_booked_on: daysAgo(40), times_booked: 1 },
        ],
      },
      {
        test_id: "pkg-recent",
        test_name: "Recent Package",
        last_booked_on: daysAgo(2),
        times_booked: 1,
        is_package: true,
        included: [
          { test_id: "vitd", test_name: "Vitamin D", last_booked_on: daysAgo(2), times_booked: 1 },
        ],
      },
    ]);
    const visible = visibleRecommendedTests(rows, now);
    expect(visible).toHaveLength(1);
    expect(visible[0].testName).toBe("Health Check");
    expect(visible[0].included.map((test) => test.testName)).toEqual(["Haemoglobin"]);
  });

  it("returns nothing for an empty payload so the section can stay hidden", () => {
    expect(visibleRecommendedTests(parseRecommendedTests(null), now)).toEqual([]);
    expect(visibleRecommendedTests(parseRecommendedTests([]), now)).toEqual([]);
  });
});

describe("portal trend points", () => {
  const param = {
    id: "p1",
    param_code: "HB",
    parameter_name: "Haemoglobin",
    unit: "g/dL",
    normal_range_low: 12,
    normal_range_high: 15,
    normal_range_text: null,
    trend_display_low: null,
    trend_display_high: null,
    trend_display_label: null,
    store_for_analytics: true,
  };

  const history = [1, 2, 3, 4, 5, 6].map((value, index) => ({
    registration_id: `old-${value}`,
    sample_collection_date: `2024-0${index + 1}-01`,
    test_results: [{ parameter_id: "p1", result_value: String(value) }],
  }));

  const current = {
    registration_id: "current",
    sample_collection_date: "2026-12-16",
    approval_date: "2026-12-16T12:00:00.000Z",
    test_results: [{ parameter_id: "p1", result_value: "14.2" }],
  };

  async function points(rows: typeof history) {
    const built = await buildReportHistoricalTrends({
      umrNumber: "UMR1",
      registrationId: "current",
      reportParameterIds: ["p1"],
      asOfIso: "2026-12-16T12:00:00.000Z",
      preloaded: {
        analyticsParams: [param],
        rangeRows: [],
        approvedRows: rows,
      },
    });
    return built.trends[0]?.data.map((point) => point.value) || [];
  }

  it("keeps the latest five points and uses the updated approved value when nothing is due", async () => {
    expect(portalTrendApprovedRows([...history, current], false, ["current"])).toHaveLength(7);
    await expect(points([...history, current])).resolves.toEqual([3, 4, 5, 6, 14.2]);
  });

  it("leaves the current approved value off the chart while payment is due", async () => {
    const rows = portalTrendApprovedRows([...history, current], true, ["current", "same-day"]);
    expect(rows.map((row) => row.registration_id)).toEqual(history.map((row) => row.registration_id));
    await expect(points(rows)).resolves.toEqual([2, 3, 4, 5, 6]);
  });

  it("does not plot this visit before the report is approved", async () => {
    await expect(points(history)).resolves.toEqual([2, 3, 4, 5, 6]);
  });
});
