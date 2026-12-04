import { describe, expect, it } from "vitest";
import {
  evaluateSampleAcceptanceScan,
  looksLikeSampleBarcode,
  normalizeBarcode,
  sampleTypeKey,
} from "@/lib/sampleAcceptanceScan";

const serum = {
  id: "tube-serum-1",
  sample_uid: "S26060400001",
  sample_type: "Serum",
  tube_type: "RED",
};

const edta = {
  id: "tube-edta-1",
  sample_uid: "S26060400002",
  sample_type: "EDTA Whole Blood",
  tube_type: "LAVENDER",
};

const pendingByUid = {
  [normalizeBarcode(serum.sample_uid)]: serum,
  [normalizeBarcode(edta.sample_uid)]: edta,
};

describe("sampleTypeKey", () => {
  it("uppercases sample_type and falls back to tube_type / UNKNOWN", () => {
    expect(sampleTypeKey({ sample_type: "Serum", tube_type: "RED" })).toBe("SERUM");
    expect(sampleTypeKey({ sample_type: null, tube_type: "lavender" })).toBe("LAVENDER");
    expect(sampleTypeKey({ sample_type: "  ", tube_type: null })).toBe("UNKNOWN");
  });
});

describe("looksLikeSampleBarcode", () => {
  it("matches S###### sample UIDs and long numeric payloads", () => {
    expect(looksLikeSampleBarcode("S26060400001")).toBe(true);
    expect(looksLikeSampleBarcode("s26060400001")).toBe(true);
    expect(looksLikeSampleBarcode("2606040001")).toBe(true);
    expect(looksLikeSampleBarcode("John")).toBe(false);
    expect(looksLikeSampleBarcode("INV123")).toBe(false);
    expect(looksLikeSampleBarcode("123")).toBe(false);
  });
});

describe("evaluateSampleAcceptanceScan", () => {
  it("requires a sample type before scanning", () => {
    const result = evaluateSampleAcceptanceScan({
      barcode: serum.sample_uid,
      selectedSampleType: "",
      pendingByUid,
    });
    expect(result).toEqual({ ok: false, reason: "no_sample_type" });
  });

  it("accepts only a tube that matches the selected sample type", () => {
    const ok = evaluateSampleAcceptanceScan({
      barcode: serum.sample_uid,
      selectedSampleType: "SERUM",
      pendingByUid,
    });
    expect(ok).toEqual({
      ok: true,
      tubeId: serum.id,
      sampleUid: serum.sample_uid,
      sampleTypeKey: "SERUM",
    });

    const wrong = evaluateSampleAcceptanceScan({
      barcode: serum.sample_uid,
      selectedSampleType: "EDTA WHOLE BLOOD",
      pendingByUid,
    });
    expect(wrong).toEqual({ ok: false, reason: "wrong_type" });
  });

  it("rejects duplicate session or already-accepted scans", () => {
    const session = evaluateSampleAcceptanceScan({
      barcode: serum.sample_uid,
      selectedSampleType: "SERUM",
      pendingByUid,
      sessionScannedUids: new Set([normalizeBarcode(serum.sample_uid)]),
    });
    expect(session).toEqual({ ok: false, reason: "duplicate" });

    const accepted = evaluateSampleAcceptanceScan({
      barcode: serum.sample_uid,
      selectedSampleType: "SERUM",
      pendingByUid,
      alreadyAcceptedUids: [normalizeBarcode(serum.sample_uid)],
    });
    expect(accepted).toEqual({ ok: false, reason: "duplicate" });
  });

  it("returns not_found for unknown barcodes when a type is selected", () => {
    const result = evaluateSampleAcceptanceScan({
      barcode: "S26999999999",
      selectedSampleType: "SERUM",
      pendingByUid,
    });
    expect(result).toEqual({ ok: false, reason: "not_found" });
  });
});
