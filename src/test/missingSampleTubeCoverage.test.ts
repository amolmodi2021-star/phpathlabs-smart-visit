import { describe, expect, it } from "vitest";
import {
  billedDirectLeafIds,
  coveredTestIdsFromTubes,
  missingLeafTestIds,
  registrationHasMissingSampleTubes,
} from "@/lib/missingSampleTubeCoverage";

/** Synthetic IDs mirroring invoice 2612030005 (ASHOK SARDA): FBS, PPBS, HBA1C, Lipid Profile. */
const FBS = "fbs-0000-0000-0000-000000000001";
const PPBS = "ppbs-000-0000-0000-000000000002";
const HBA1C = "hba1-000-0000-0000-000000000003";
const LIPID_PROFILE = "lipid-00-0000-0000-000000000004";
const CHOL = "chol-000-0000-0000-000000000005";
const TG = "tg-00000-0000-0000-000000000006";

describe("missingSampleTubeCoverage", () => {
  it("detects PPBS missing on invoice 2612030005-style bill (FBS/HBA1C/Lipid tubes only)", () => {
    const tests = [
      { test_id: FBS, test_name: "FBS", item_type: "test" },
      { test_id: PPBS, test_name: "PPBS", item_type: "test" },
      { test_id: HBA1C, test_name: "HBA1C", item_type: "test" },
      { test_id: LIPID_PROFILE, test_name: "Lipid Profile", item_type: "profile" },
    ];
    // Production bug: FLUORIDE/-P for PPBS never inserted; FBS may share fluoride or sit alone.
    const tubes = [
      { test_ids: [FBS], status: "accepted" },
      { test_ids: [HBA1C], status: "accepted" },
      { test_ids: [CHOL, TG], status: "accepted" },
    ];

    expect([...billedDirectLeafIds(tests)].sort()).toEqual([FBS, HBA1C, PPBS].sort());
    expect(coveredTestIdsFromTubes(tubes).has(PPBS)).toBe(false);
    expect(missingLeafTestIds({ tests, tubes })).toEqual([PPBS]);
    expect(registrationHasMissingSampleTubes({ tests, tubes })).toBe(true);
  });

  it("ignores cancelled billed leafs and package/profile containers", () => {
    const tests = [
      { test_id: PPBS, test_name: "PPBS", item_type: "test" },
      { test_id: LIPID_PROFILE, test_name: "Lipid Profile", item_type: "profile" },
    ];
    const tubes = [{ test_ids: [CHOL], status: "pending" }];
    expect(
      missingLeafTestIds({
        tests,
        tubes,
        cancelled_tests: [{ test_id: PPBS }],
      }),
    ).toEqual([]);
    expect(registrationHasMissingSampleTubes({ tests, tubes, cancelled_tests: [PPBS] })).toBe(false);
  });

  it("uses expanded expectedLeafIds when profiles omit a leaf from tubes", () => {
    const tests = [{ test_id: LIPID_PROFILE, test_name: "Lipid Profile", item_type: "profile" }];
    const tubes = [{ test_ids: [CHOL], status: "pending" }];
    expect(
      missingLeafTestIds({
        tests,
        tubes,
        expectedLeafIds: [CHOL, TG],
      }),
    ).toEqual([TG]);
  });
});
