import { describe, expect, it, vi } from "vitest";
import { portalCollectionStepLabel, portalTestStatusLabel, sumVisitDue } from "@/lib/portalTracking";
import { reportTrackingCaptionLine } from "@/lib/reportShareLinks";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

describe("invoice tracking caption", () => {
  it("puts a blank line after the amount, then the label, then the link", () => {
    expect(reportTrackingCaptionLine("https://lims.phpathlabs.com/r/ABC")).toBe(
      "\n\nTrack your report:\nhttps://lims.phpathlabs.com/r/ABC",
    );
    expect(reportTrackingCaptionLine("  ")).toBe("");
  });
});

describe("portal tracking labels", () => {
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

  it("sums visit dues and ignores an empty list only via the fallback", () => {
    expect(sumVisitDue([{ due_amount: 40 }, { due_amount: 10 }], 5)).toBe(50);
    expect(sumVisitDue([], 80)).toBe(80);
    expect(sumVisitDue([{ due_amount: 0 }], 25)).toBe(0);
  });
});
