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

/** Digits only from a sample UID / scan (strips leading S). */
export function sampleUidDigits(raw: string | null | undefined): string {
  const b = normalizeBarcode(raw);
  if (b.startsWith("S") && /^\d+$/.test(b.slice(1))) return b.slice(1);
  if (/^\d+$/.test(b)) return b;
  return "";
}

/**
 * Canonical sticker form is S + YYMMDD(6) + seq(5) = S + 11 digits (e.g. S26120400017).
 * Scanners often omit the leading S, and sometimes drop a seq zero (10 digits).
 */
export function sampleUidLookupKeys(raw: string | null | undefined): string[] {
  const b = normalizeBarcode(raw);
  if (!b) return [];
  const keys = new Set<string>([b]);
  const digits = sampleUidDigits(b);
  if (!digits) return [...keys];

  keys.add(digits);
  keys.add(`S${digits}`);

  // YYMMDD + short seq → pad seq to 5 digits (2612040001 → 26120400001)
  if (digits.length >= 7 && digits.length < 11) {
    const date = digits.slice(0, 6);
    const seq = digits.slice(6).padStart(5, "0");
    keys.add(`${date}${seq}`);
    keys.add(`S${date}${seq}`);
  }

  return [...keys];
}

/**
 * Sample stickers use `S` + 11-digit date/seq (e.g. S26120400017).
 * Also accept numeric scans without S (and 10-digit scans that pad to 11).
 */
export function looksLikeSampleBarcode(raw: string | null | undefined): boolean {
  const b = normalizeBarcode(raw);
  if (!b) return false;
  if (/^S\d{10,}$/.test(b)) return true;
  // Full numeric UID, or 10-digit scan missing one seq zero (pad later).
  if (/^\d{10,}$/.test(b)) return true;
  return false;
}

export function findTubeBySampleUid<T extends { sample_uid: string }>(
  pendingByUid: Record<string, T>,
  barcode: string,
): T | undefined {
  for (const key of sampleUidLookupKeys(barcode)) {
    const hit = pendingByUid[key];
    if (hit) return hit;
  }
  return undefined;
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

  const tube = findTubeBySampleUid(input.pendingByUid, barcode);
  const canonicalUid = tube
    ? normalizeBarcode(tube.sample_uid)
    : sampleUidLookupKeys(barcode).find((k) => k.startsWith("S")) || barcode;

  if (
    uidSetHas(input.sessionScannedUids, barcode) ||
    uidSetHas(input.sessionScannedUids, canonicalUid) ||
    uidSetHas(input.alreadyAcceptedUids, barcode) ||
    uidSetHas(input.alreadyAcceptedUids, canonicalUid)
  ) {
    return { ok: false, reason: "duplicate" };
  }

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
