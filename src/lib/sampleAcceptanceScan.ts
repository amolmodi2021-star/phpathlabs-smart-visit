/** Pure helpers for Sample Acceptance barcode scanning with a required sample-type filter. */

export type SampleAcceptanceTubeLike = {
  id: string;
  sample_uid: string;
  sample_type?: string | null;
  tube_type?: string | null;
};

export function sampleTypeKey(tube: {
  sample_type?: string | null;
  tube_type?: string | null;
}): string {
  const raw = String(tube.sample_type || tube.tube_type || "UNKNOWN").trim();
  return (raw || "UNKNOWN").toUpperCase();
}

export type SampleAcceptanceTypeOption = {
  key: string;
  tubeColor: string | null;
  count: number;
};

/**
 * Distinct sample types currently pending acceptance, with a representative
 * tube color taken from the first pending tube of that type.
 */
export function pendingSampleTypeOptions(
  tubes: Array<{
    sample_type?: string | null;
    tube_type?: string | null;
    tube_color?: string | null;
  }>,
): SampleAcceptanceTypeOption[] {
  const byType = new Map<string, SampleAcceptanceTypeOption>();
  for (const tube of tubes) {
    const key = sampleTypeKey(tube);
    const existing = byType.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const color = String(tube.tube_color ?? "").trim();
    byType.set(key, {
      key,
      tubeColor: color || null,
      count: 1,
    });
  }
  return [...byType.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function normalizeBarcode(raw: string | null | undefined): string {
  return String(raw ?? "").trim().toUpperCase();
}

/**
 * Sample stickers use `S` + date/seq (e.g. S26060400001).
 * Some scanners / legacy labels emit long numeric payloads.
 */
export function looksLikeSampleBarcode(raw: string | null | undefined): boolean {
  const b = normalizeBarcode(raw);
  if (!b) return false;
  if (/^S\d{6,}$/.test(b)) return true;
  if (/^\d{8,}$/.test(b)) return true;
  return false;
}

function uidSetHas(
  set: Set<string> | Iterable<string> | null | undefined,
  uid: string,
): boolean {
  if (!set || !uid) return false;
  if (set instanceof Set) return set.has(uid);
  for (const v of set) {
    if (normalizeBarcode(String(v)) === uid) return true;
  }
  return false;
}

export type EvaluateSampleAcceptanceScanInput = {
  barcode: string;
  selectedSampleType: string | null | undefined;
  pendingByUid: Record<string, SampleAcceptanceTubeLike>;
  alreadyAcceptedUids?: Set<string> | Iterable<string> | null;
  sessionScannedUids?: Set<string> | Iterable<string> | null;
};

export type EvaluateSampleAcceptanceScanResult =
  | {
      ok: true;
      tubeId: string;
      sampleUid: string;
      sampleTypeKey: string;
    }
  | {
      ok: false;
      reason: "no_sample_type" | "empty" | "duplicate" | "wrong_type" | "not_found";
    };

export function evaluateSampleAcceptanceScan(
  input: EvaluateSampleAcceptanceScanInput,
): EvaluateSampleAcceptanceScanResult {
  const selected = normalizeBarcode(input.selectedSampleType);
  if (!selected) return { ok: false, reason: "no_sample_type" };

  const barcode = normalizeBarcode(input.barcode);
  if (!barcode) return { ok: false, reason: "empty" };

  if (
    uidSetHas(input.sessionScannedUids, barcode) ||
    uidSetHas(input.alreadyAcceptedUids, barcode)
  ) {
    return { ok: false, reason: "duplicate" };
  }

  const tube = input.pendingByUid[barcode];
  if (!tube) return { ok: false, reason: "not_found" };

  const typeKey = sampleTypeKey(tube);
  if (typeKey !== selected) return { ok: false, reason: "wrong_type" };

  const sampleUid = normalizeBarcode(tube.sample_uid) || barcode;
  if (
    uidSetHas(input.sessionScannedUids, sampleUid) ||
    uidSetHas(input.alreadyAcceptedUids, sampleUid)
  ) {
    return { ok: false, reason: "duplicate" };
  }

  return {
    ok: true,
    tubeId: tube.id,
    sampleUid: tube.sample_uid,
    sampleTypeKey: typeKey,
  };
}
