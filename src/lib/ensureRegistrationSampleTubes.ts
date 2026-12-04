import { supabase } from "@/integrations/supabase/client";
import { buildSampleTubeGroups, type TubeGroupingItem } from "@/lib/sampleTubeGrouping";
import {
  cancelledTestIdSet,
  coveredTestIdsFromTubes,
  missingLeafTestIds,
} from "@/lib/missingSampleTubeCoverage";

export type EnsureSampleTubesResult = {
  inserted: number;
  missingBefore: string[];
  healedTestIds: string[];
};

/**
 * Insert any sample_tubes groups that billed leaf tests still lack for a registration.
 * Non-destructive: existing tubes are left alone; only missing leafs are added as pending.
 */
export async function ensureRegistrationSampleTubes(
  registrationId: string,
): Promise<EnsureSampleTubesResult> {
  const empty: EnsureSampleTubesResult = { inserted: 0, missingBefore: [], healedTestIds: [] };
  if (!registrationId) return empty;

  const [{ data: reg, error: regErr }, { data: tubes, error: tubeErr }] = await Promise.all([
    supabase
      .from("patient_registrations")
      .select("id, tests, cancelled_tests")
      .eq("id", registrationId)
      .maybeSingle(),
    supabase
      .from("sample_tubes" as any)
      .select("id, test_ids, status")
      .eq("registration_id", registrationId),
  ]);
  if (regErr) throw regErr;
  if (tubeErr) throw tubeErr;
  if (!reg) return empty;

  const tests = Array.isArray((reg as any).tests) ? (reg as any).tests : [];
  if (tests.length === 0) return empty;

  const cancelled = cancelledTestIdSet((reg as any).cancelled_tests);
  const existingTubes = (tubes || []) as Array<{ test_ids?: string[] | null }>;
  const covered = coveredTestIdsFromTubes(existingTubes);

  const allIds = tests.map((t: any) => t.test_id).filter(Boolean) as string[];
  if (allIds.length === 0) return empty;

  const [profRes, pkgRes, cmbRes] = await Promise.all([
    supabase.from("billing_profiles").select("id").in("id", allIds),
    supabase.from("health_checkups").select("id").in("id", allIds),
    supabase.from("combos").select("id").in("id", allIds),
  ]);
  const profileIds = new Set((profRes.data || []).map((r: any) => r.id));
  const packageIds = new Set((pkgRes.data || []).map((r: any) => r.id));
  const comboIds = new Set((cmbRes.data || []).map((r: any) => r.id));

  const items: TubeGroupingItem[] = tests.map((t: any) => ({
    test_id: t.test_id,
    test_name: t.test_name || "",
    item_type:
      t.item_type ||
      (packageIds.has(t.test_id)
        ? "package"
        : comboIds.has(t.test_id)
          ? "combo"
          : profileIds.has(t.test_id)
            ? "profile"
            : "test"),
  }));

  const desiredGroups = await buildSampleTubeGroups(items, cancelled);
  const expectedLeafIds = new Set<string>();
  for (const g of desiredGroups) {
    for (const id of g.testIds) {
      if (id && !cancelled.has(id)) expectedLeafIds.add(id);
    }
  }

  const missingBefore = missingLeafTestIds({
    tests,
    tubes: existingTubes,
    cancelled_tests: (reg as any).cancelled_tests,
    expectedLeafIds,
  });
  if (missingBefore.length === 0) return empty;

  const missingSet = new Set(missingBefore);
  const groupsToInsert = desiredGroups
    .map((g) => {
      const keepIdx = g.testIds
        .map((id, i) => (missingSet.has(id) && !covered.has(id) ? i : -1))
        .filter((i) => i >= 0);
      return {
        ...g,
        testIds: keepIdx.map((i) => g.testIds[i]),
        testNames: keepIdx.map((i) => g.testNames[i]),
      };
    })
    .filter((g) => g.testIds.length > 0);

  if (groupsToInsert.length === 0) return { inserted: 0, missingBefore, healedTestIds: [] };

  const healedTestIds: string[] = [];
  let inserted = 0;
  for (const g of groupsToInsert) {
    const { data: uidRes, error: uidErr } = await supabase.rpc("generate_sample_uid");
    if (uidErr) throw uidErr;
    const { error: insErr } = await supabase.from("sample_tubes" as any).insert({
      sample_uid: uidRes,
      registration_id: registrationId,
      tube_type: g.tubeType,
      tube_color: g.tubeColor,
      sample_type: g.sampleType,
      suffix: g.suffix,
      test_ids: g.testIds,
      test_names: g.testNames,
      status: "pending",
    });
    if (insErr) throw insErr;
    inserted += 1;
    for (const id of g.testIds) {
      if (!healedTestIds.includes(id)) healedTestIds.push(id);
    }
  }

  return { inserted, missingBefore, healedTestIds };
}
