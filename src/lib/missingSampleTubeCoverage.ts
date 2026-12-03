/**
 * Pure helpers for detecting billed leaf tests that never received a sample_tubes row.
 * Classic failure: invoice 2612030005 billed PPBS but only FBS/HbA1c/Lipid tubes existed,
 * so PPBS vanished from Sample Collection / Acceptance / Dispatch and the bill looked done.
 */

export function cancelledTestIdSet(cancelled: unknown): Set<string> {
  const set = new Set<string>();
  for (const item of Array.isArray(cancelled) ? cancelled : []) {
    const id =
      typeof item === "string"
        ? item
        : String((item as any)?.test_id || (item as any)?.id || "");
    if (id) set.add(id);
  }
  return set;
}

export function coveredTestIdsFromTubes(
  tubes: Array<{ test_ids?: string[] | null }> | null | undefined,
): Set<string> {
  const set = new Set<string>();
  for (const tube of tubes || []) {
    for (const id of Array.isArray(tube.test_ids) ? tube.test_ids : []) {
      if (id) set.add(String(id));
    }
  }
  return set;
}

/** Billed registration rows that are leaf tests (item_type test / unset), not package/profile/combo containers. */
export function billedDirectLeafIds(tests: unknown): Set<string> {
  const set = new Set<string>();
  for (const t of Array.isArray(tests) ? tests : []) {
    const id = String((t as any)?.test_id || "");
    if (!id) continue;
    const type = String((t as any)?.item_type ?? "test").toLowerCase().trim();
    if (type === "test" || type === "") set.add(id);
  }
  return set;
}

/**
 * Leaf test IDs that should have a sample tube but do not.
 * By default expects billed direct leafs; pass `expectedLeafIds` after expand (profiles/packages).
 */
export function missingLeafTestIds(opts: {
  tests?: unknown;
  tubes?: Array<{ test_ids?: string[] | null }> | null;
  cancelled_tests?: unknown;
  expectedLeafIds?: Iterable<string>;
}): string[] {
  const cancelled = cancelledTestIdSet(opts.cancelled_tests);
  const covered = coveredTestIdsFromTubes(opts.tubes);
  const expected = new Set<string>();
  if (opts.expectedLeafIds) {
    for (const id of opts.expectedLeafIds) {
      if (id && !cancelled.has(id)) expected.add(String(id));
    }
  } else {
    for (const id of billedDirectLeafIds(opts.tests)) {
      if (!cancelled.has(id)) expected.add(id);
    }
  }
  const missing: string[] = [];
  for (const id of expected) {
    if (!covered.has(id)) missing.push(id);
  }
  return missing;
}

export function registrationHasMissingSampleTubes(opts: {
  tests?: unknown;
  tubes?: Array<{ test_ids?: string[] | null }> | null;
  cancelled_tests?: unknown;
  expectedLeafIds?: Iterable<string>;
}): boolean {
  return missingLeafTestIds(opts).length > 0;
}
