import { describe, expect, it } from "vitest";
import { expandRegistrationTests } from "@/lib/expandRegistrationTests";

const FBS = "fbs-0000-0000-0000-000000000001";
const PPBS = "ppbs-000-0000-0000-000000000002";
const HBA1C = "hba1-000-0000-0000-000000000003";
const LIPID_PROFILE = "lipid-00-0000-0000-000000000004";
const CHOL = "chol-000-0000-0000-000000000005";

describe("expandRegistrationTests", () => {
  it("keeps billed PPBS when sample tubes omit it (2612030005)", () => {
    const regTests = [
      { test_id: FBS, test_name: "FBS", item_type: "test" },
      { test_id: PPBS, test_name: "PPBS", item_type: "test" },
      { test_id: HBA1C, test_name: "HBA1C", item_type: "test" },
      { test_id: LIPID_PROFILE, test_name: "Lipid Profile", item_type: "profile" },
    ];
    // Tube leaf set missing PPBS — old expand dropped the billed PPBS row.
    const leafTestIds = new Set([FBS, HBA1C, CHOL]);
    const expanded = expandRegistrationTests(regTests, leafTestIds, {
      [FBS]: { test_name: "FBS" },
      [PPBS]: { test_name: "PPBS" },
      [HBA1C]: { test_name: "HBA1C" },
      [CHOL]: { test_name: "Cholesterol" },
    });

    expect(expanded.map((t) => t.test_id)).toContain(PPBS);
    expect(expanded.find((t) => t.test_id === PPBS)?.test_name).toBe("PPBS");
    // Package/profile container not in leaf set must still be dropped.
    expect(expanded.map((t) => t.test_id)).not.toContain(LIPID_PROFILE);
    expect(expanded.map((t) => t.test_id)).toContain(CHOL);
  });

  it("keeps billed leaf when item_type is unset", () => {
    const expanded = expandRegistrationTests(
      [{ test_id: PPBS, test_name: "PPBS" }],
      new Set(["other-leaf"]),
      { [PPBS]: { test_name: "PPBS" }, "other-leaf": { test_name: "Other" } },
    );
    expect(expanded.map((t) => t.test_id).sort()).toEqual(["other-leaf", PPBS].sort());
  });
});
