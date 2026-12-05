/** Pure helpers for Sample Acceptance barcode scanning with a required tube-type filter. */

export type SampleAcceptanceTubeLike = {
  id: string;
  sample_uid: string;
  sample_type?: string | null;
  tube_type?: string | null;
  tube_color?: string | null;
  suffix?: string | null;
  /** Invoice printed on the sticker barcode (not the S-series sample_uid). */
  invoice_number?: string | null;
  registration_id?: string | null;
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
  "SODIUM CITRATE": "sky blue",
  CITRATE: "sky blue",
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

export function normalizeSuffix(suffix: string | null | undefined): string {
  const s = String(suffix ?? "").trim().toUpperCase();
  if (!s) return "";
  return s.startsWith("-") ? s : `-${s}`;
}

/**
 * Sticker barcode payload from Collection print:
 * `invoice_number` or `invoice_number` + suffix (e.g. 2612040001, 2612040001-F).
 */
export function stickerBarcodeForTube(
  invoiceNumber: string | null | undefined,
  suffix?: string | null,
): string {
  const invoice = normalizeBarcode(invoiceNumber);
  if (!invoice) return "";
  const suf = normalizeSuffix(suffix);
  return suf ? `${invoice}${suf}` : invoice;
}

export type ParsedStickerBarcode = {
  invoiceNumber: string;
  suffix: string;
  stickerKey: string;
};

/**
 * Parse a scanned sticker barcode into invoice + optional suffix.
 * Does not treat S-series sample_uid values as stickers.
 */
export function parseStickerBarcode(
  raw: string | null | undefined,
): ParsedStickerBarcode | null {
  const b = normalizeBarcode(raw);
  if (!b) return null;
  // Reject S-series sample UIDs — those are internal, not sticker barcodes.
  if (/^S\d+$/.test(b)) return null;
  const m = b.match(/^(\d{6,})(-[A-Z0-9]+)?$/);
  if (!m) return null;
  const invoiceNumber = m[1];
  const suffix = normalizeSuffix(m[2] || "");
  return {
    invoiceNumber,
    suffix,
    stickerKey: stickerBarcodeForTube(invoiceNumber, suffix),
  };
}

/**
 * Collection stickers encode invoice (+ optional suffix), typically 8–12 digits
 * optionally followed by -F / -P. S-series sample_uid is not a sticker barcode.
 */
export function looksLikeSampleBarcode(raw: string | null | undefined): boolean {
  return parseStickerBarcode(raw) != null;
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
  /** Pending collected tubes, each carrying the registration invoice_number. */
  pendingTubes: SampleAcceptanceTubeLike[];
  alreadyAcceptedKeys?: Set<string> | Iterable<string> | null;
  sessionScannedKeys?: Set<string> | Iterable<string> | null;
};

export type EvaluateSampleAcceptanceScanResult =
  | {
      ok: true;
      tubeId: string;
      sampleUid: string;
      sampleTypeKey: string;
      stickerKey: string;
      invoiceNumber: string;
      registrationId: string | null;
    }
  | {
      ok: false;
      reason: "no_sample_type" | "empty" | "duplicate" | "wrong_type" | "not_found";
      /** Present for wrong_type when another tube type owns this sticker. */
      actualType?: string;
    };

/** Session / duplicate key: sticker barcode + tube type (same invoice can have several tubes). */
export function acceptanceScanKey(stickerKey: string, typeKey: string): string {
  return `${normalizeBarcode(stickerKey)}::${normalizeBarcode(typeKey)}`;
}

export function evaluateSampleAcceptanceScan(
  input: EvaluateSampleAcceptanceScanInput,
): EvaluateSampleAcceptanceScanResult {
  const selected = normalizeBarcode(input.selectedSampleType);
  if (!selected) return { ok: false, reason: "no_sample_type" };

  const parsed = parseStickerBarcode(input.barcode);
  if (!parsed) {
    const raw = normalizeBarcode(input.barcode);
    if (!raw) return { ok: false, reason: "empty" };
    return { ok: false, reason: "not_found" };
  }

  const scanKey = acceptanceScanKey(parsed.stickerKey, selected);
  if (
    uidSetHas(input.sessionScannedKeys, scanKey) ||
    uidSetHas(input.alreadyAcceptedKeys, scanKey)
  ) {
    return { ok: false, reason: "duplicate" };
  }

  const stickerMatches = input.pendingTubes.filter((tube) => {
    const invoice = normalizeBarcode(tube.invoice_number);
    if (!invoice || invoice !== parsed.invoiceNumber) return false;
    return normalizeSuffix(tube.suffix) === parsed.suffix;
  });

  if (stickerMatches.length === 0) {
    return { ok: false, reason: "not_found" };
  }

  const typeMatches = stickerMatches.filter((tube) => sampleTypeKey(tube) === selected);
  if (typeMatches.length === 0) {
    const actualType = sampleTypeKey(stickerMatches[0]);
    return { ok: false, reason: "wrong_type", actualType };
  }

  const tube = typeMatches[0];
  const typeKey = sampleTypeKey(tube);
  const tubeScanKey = acceptanceScanKey(parsed.stickerKey, typeKey);
  if (
    uidSetHas(input.sessionScannedKeys, tubeScanKey) ||
    uidSetHas(input.alreadyAcceptedKeys, tubeScanKey)
  ) {
    return { ok: false, reason: "duplicate" };
  }

  return {
    ok: true,
    tubeId: tube.id,
    sampleUid: tube.sample_uid,
    sampleTypeKey: typeKey,
    stickerKey: parsed.stickerKey,
    invoiceNumber: parsed.invoiceNumber,
    registrationId: tube.registration_id ? String(tube.registration_id) : null,
  };
}
