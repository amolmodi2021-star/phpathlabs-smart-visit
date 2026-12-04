import { describe, expect, it } from "vitest";
import {
  evaluateSampleAcceptanceScan,
  looksLikeSampleBarcode,
  normalizeBarcode,
  pendingSampleTypeOptions,
  sampleTypeKey,
  sampleUidLookupKeys,
  tubeTypeColor,
} from "@/lib/sampleAcceptanceScan";

const plain = {
  id: "tube-plain-1",
  sample_uid: "S26060400001",
  sample_type: "SERUM",
  tube_type: "PLAIN",
  tube_color: "RED",
};

const fluoride = {
  id: "tube-fluoride-1",
  sample_uid: "S26060400002",
  sample_type: "PLASMA",
  tube_type: "FLUORIDE",
  tube_color: "GREY",
};

const edta = {
  id: "tube-edta-1",
  sample_uid: "S26060400003",
  sample_type: "WHOLE BLOOD",
  tube_type: "EDTA",
  tube_color: "PURPLE",
};

const urine = {
  id: "tube-urine-1",
  sample_uid: "S26060400004",
  sample_type: "URINE",
  tube_type: "URINE CONTAINER (NON-STERILE)",
  tube_color: "RED",
};

const pendingByUid = {
  [normalizeBarcode(plain.sample_uid)]: plain,
  [normalizeBarcode(fluoride.sample_uid)]: fluoride,
  [normalizeBarcode(edta.sample_uid)]: edta,
  [normalizeBarcode(urine.sample_uid)]: urine,
};

describe("sampleTypeKey", () => {
  it("uses tube_type (FLUORIDE/PLAIN/EDTA), not plasma/serum matrix", () => {
    expect(sampleTypeKey(plain)).toBe("PLAIN");
    expect(sampleTypeKey(fluoride)).toBe("FLUORIDE");
    expect(sampleTypeKey(edta)).toBe("EDTA");
    expect(sampleTypeKey(urine)).toBe("URINE CONTAINER (NON-STERILE)");
    expect(sampleTypeKey({ sample_type: "SERUM", tube_type: null })).toBe("SERUM");
    expect(sampleTypeKey({ sample_type: "  ", tube_type: null })).toBe("UNKNOWN");
  });
});

describe("tubeTypeColor", () => {
  it("prefers tube_color and falls back for fluoride grey / plain red", () => {
    expect(tubeTypeColor(fluoride)).toBe("GREY");
    expect(tubeTypeColor(plain)).toBe("RED");
    expect(tubeTypeColor({ tube_type: "FLUORIDE", tube_color: null })).toBe("grey");
    expect(tubeTypeColor({ tube_type: "PLAIN", tube_color: "" })).toBe("red");
  });
});

describe("pendingSampleTypeOptions", () => {
  it("lists only pending tube types with color and count", () => {
    expect(
      pendingSampleTypeOptions([
        plain,
        { ...plain, id: "tube-plain-2", sample_uid: "S26060400005" },
        fluoride,
        edta,
        urine,
      ]),
    ).toEqual([
      { key: "EDTA", tubeColor: "PURPLE", count: 1 },
      { key: "FLUORIDE", tubeColor: "GREY", count: 1 },
      { key: "PLAIN", tubeColor: "RED", count: 2 },
      { key: "URINE CONTAINER (NON-STERILE)", tubeColor: "RED", count: 1 },
    ]);
  });

  it("returns an empty list when nothing is waiting for acceptance", () => {
    expect(pendingSampleTypeOptions([])).toEqual([]);
  });
});

describe("sampleUidLookupKeys", () => {
  it("adds S-prefix and pads a short seq so scanner variants resolve", () => {
    expect(sampleUidLookupKeys("S26120400001")).toEqual(
      expect.arrayContaining(["S26120400001", "26120400001"]),
    );
    expect(sampleUidLookupKeys("2612040001")).toEqual(
      expect.arrayContaining(["2612040001", "S2612040001", "26120400001", "S26120400001"]),
    );
    expect(sampleUidLookupKeys("26120400017")).toEqual(
      expect.arrayContaining(["26120400017", "S26120400017"]),
    );
  });
});

describe("looksLikeSampleBarcode", () => {
  it("matches full S + 10–11 digit sample UIDs, not mid-scan partials", () => {
    expect(looksLikeSampleBarcode("S26120400017")).toBe(true);
    expect(looksLikeSampleBarcode("s26060400001")).toBe(true);
    expect(looksLikeSampleBarcode("S261204")).toBe(false);
    expect(looksLikeSampleBarcode("26120400017")).toBe(true);
    expect(looksLikeSampleBarcode("2606040001")).toBe(true);
    expect(looksLikeSampleBarcode("John")).toBe(false);
    expect(looksLikeSampleBarcode("INV123")).toBe(false);
    expect(looksLikeSampleBarcode("123")).toBe(false);
  });
});

describe("evaluateSampleAcceptanceScan", () => {
  it("requires a tube type before scanning", () => {
    const result = evaluateSampleAcceptanceScan({
      barcode: plain.sample_uid,
      selectedSampleType: "",
      pendingByUid,
    });
    expect(result).toEqual({ ok: false, reason: "no_sample_type" });
  });

  it("accepts only a tube that matches the selected tube type", () => {
    const ok = evaluateSampleAcceptanceScan({
      barcode: plain.sample_uid,
      selectedSampleType: "PLAIN",
      pendingByUid,
    });
    expect(ok).toEqual({
      ok: true,
      tubeId: plain.id,
      sampleUid: plain.sample_uid,
      sampleTypeKey: "PLAIN",
    });

    const wrong = evaluateSampleAcceptanceScan({
      barcode: plain.sample_uid,
      selectedSampleType: "FLUORIDE",
      pendingByUid,
    });
    expect(wrong).toEqual({ ok: false, reason: "wrong_type" });
  });

  it("rejects duplicate session or already-accepted scans", () => {
    const session = evaluateSampleAcceptanceScan({
      barcode: plain.sample_uid,
      selectedSampleType: "PLAIN",
      pendingByUid,
      sessionScannedUids: new Set([normalizeBarcode(plain.sample_uid)]),
    });
    expect(session).toEqual({ ok: false, reason: "duplicate" });

    const accepted = evaluateSampleAcceptanceScan({
      barcode: plain.sample_uid,
      selectedSampleType: "PLAIN",
      pendingByUid,
      alreadyAcceptedUids: [normalizeBarcode(plain.sample_uid)],
    });
    expect(accepted).toEqual({ ok: false, reason: "duplicate" });
  });

  it("returns not_found for unknown barcodes when a type is selected", () => {
    const result = evaluateSampleAcceptanceScan({
      barcode: "S26999999999",
      selectedSampleType: "PLAIN",
      pendingByUid,
    });
    expect(result).toEqual({ ok: false, reason: "not_found" });
  });

  it("resolves scans without S and with a short seq (2612040001 → S26120400001)", () => {
    const byNumeric = evaluateSampleAcceptanceScan({
      barcode: "26060400001",
      selectedSampleType: "PLAIN",
      pendingByUid,
    });
    expect(byNumeric).toEqual({
      ok: true,
      tubeId: plain.id,
      sampleUid: plain.sample_uid,
      sampleTypeKey: "PLAIN",
    });

    const byShort = evaluateSampleAcceptanceScan({
      barcode: "2606040001",
      selectedSampleType: "PLAIN",
      pendingByUid,
    });
    expect(byShort).toEqual({
      ok: true,
      tubeId: plain.id,
      sampleUid: plain.sample_uid,
      sampleTypeKey: "PLAIN",
    });
  });
});
