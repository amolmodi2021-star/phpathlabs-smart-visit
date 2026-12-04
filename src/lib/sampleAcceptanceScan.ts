/** Pure helpers for Sample Acceptance barcode scanning with a required tube-type filter. */

export type SampleAcceptanceTubeLike = {
  id: string;
  sample_uid: string;
  sample_type?: string | null;
  tube_type?: string | null;
  tube_color?: string | null;
};

/**
 * Filter key for Sample Acceptance: physical tube / container type
 * (FLUORIDE, PLAIN, EDTA, URINE CONTAINER…), not matrix (plasma/serum).
 */
export function sampleTypeKey(tube: {
  sample_type?: string | null;
  tube_type?: string | null;
}): string {
  const raw = String(tube.tube_type || tube.sample_type || "UNKNOWN").trim();
  return (raw || "UNKNOWN").toUpperCase();
}

/** Fallback colors when a pending tube has no tube_color set. */
export const DEFAULT_TUBE_TYPE_COLORS: Record<string, string> = {
  FLUORIDE: "grey",
  PLAIN: "red",
  EDTA: "purple",
  LAVENDER: "lavender",
  RED: "red",
  GREY: "grey",
  GRAY: "grey",
  GREEN: "green",
  BLUE: "blue",
  "URINE CONTAINER": "red",
  "URINE CONTAINER (NON-STERILE)": "red",
  "URINE CONTAINER (STERILE)": "red",
};

export function tubeTypeColor(
  tube: { tube_type?: string | null; tube_color?: string | null },
): string | null {
  const fromTube = String(tube.tube_color ?? "").trim();
  if (fromTube) return fromTube;
  const key = sampleTypeKey(tube);
  return DEFAULT_TUBE_TYPE_COLORS[key] || null;
}

export type SampleAcceptanceTypeOption = {
  key: string;
  tubeColor: string | null;
  count: number;
};

/**
 * Distinct tube types currently pending acceptance, with a representative
 * tube color (from the tube row, or a known default for that tube type).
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
      if (!existing.tubeColor) existing.tubeColor = tubeTypeColor(tube);
      continue;
    }
    byType.set(key, {
      key,
      tubeColor: tubeTypeColor(tube),
      count: 1,
    });
  }
  return [...byType.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function normalizeBarcode(raw: string | null | undefined): string {
  return String(raw ?? "").trim().toUpperCase();
}

/**
 * Sample stickers use `S` + 11-digit date/seq (e.g. S26120400017).
 * Require enough digits so a mid-scan partial (S261204…) is not treated as complete.
 * Some scanners / legacy labels emit long numeric payloads.
 */
export function looksLikeSampleBarcode(raw: string | null | undefined): boolean {
  const b = normalizeBarcode(raw);
  if (!b) return false;
  if (/^S\d{10,}$/.test(b)) return true;
  if (/^\d{10,}$/.test(b)) return true;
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
