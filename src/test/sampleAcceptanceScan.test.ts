import { describe, expect, it } from "vitest";
import {
  acceptanceScanKey,
  evaluateSampleAcceptanceScan,
  looksLikeSampleBarcode,
  normalizeBarcode,
  parseStickerBarcode,
  pendingSampleTypeOptions,
  sampleTypeKey,
  stickerBarcodeForTube,
  tubeTypeColor,
} from "@/lib/sampleAcceptanceScan";

const invoice = "2612040001";

const plain = {
  id: "tube-plain-1",
  sample_uid: "S26120400001",
  sample_type: "SERUM",
  tube_type: "PLAIN",
  tube_color: "RED",
  suffix: "",
  invoice_number: invoice,
  registration_id: "reg-1",
};

const edta = {
  id: "tube-edta-1",
  sample_uid: "S26120400002",
  sample_type: "WHOLE BLOOD",
  tube_type: "EDTA",
  tube_color: "PURPLE",
  suffix: "",
  invoice_number: invoice,
  registration_id: "reg-1",
};

const fluoride = {
  id: "tube-fluoride-1",
  sample_uid: "S26120400004",
  sample_type: "PLASMA",
  tube_type: "FLUORIDE",
  tube_color: "GREY",
  suffix: "-F",
  invoice_number: invoice,
  registration_id: "reg-1",
};

const urine = {
  id: "tube-urine-1",
  sample_uid: "S26120400003",
  sample_type: "URINE",
  tube_type: "URINE CONTAINER (NON-STERILE)",
  tube_color: "RED",
  suffix: "",
  invoice_number: invoice,
  registration_id: "reg-1",
};

const pendingTubes = [plain, edta, fluoride, urine];

describe("sampleTypeKey", () => {
  it("uses tube_type (FLUORIDE/PLAIN/EDTA), not plasma/serum matrix", () => {
    expect(sampleTypeKey(plain)).toBe("PLAIN");
    expect(sampleTypeKey(fluoride)).toBe("FLUORIDE");
    expect(sampleTypeKey(edta)).toBe("EDTA");
    expect(sampleTypeKey(urine)).toBe("URINE CONTAINER (NON-STERILE)");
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
    expect(pendingSampleTypeOptions([plain, plain, fluoride, edta, urine])).toEqual([
      { key: "EDTA", tubeColor: "PURPLE", count: 1 },
      { key: "FLUORIDE", tubeColor: "GREY", count: 1 },
      { key: "PLAIN", tubeColor: "RED", count: 2 },
      { key: "URINE CONTAINER (NON-STERILE)", tubeColor: "RED", count: 1 },
    ]);
  });
});

describe("sticker barcode parsing", () => {
  it("builds and parses invoice stickers, not S-series sample UIDs", () => {
    expect(stickerBarcodeForTube(invoice, "")).toBe("2612040001");
    expect(stickerBarcodeForTube(invoice, "-F")).toBe("2612040001-F");
    expect(parseStickerBarcode("2612040001")).toEqual({
      invoiceNumber: "2612040001",
      suffix: "",
      stickerKey: "2612040001",
    });
    expect(parseStickerBarcode("2612040001-f")).toEqual({
      invoiceNumber: "2612040001",
      suffix: "-F",
      stickerKey: "2612040001-F",
    });
    expect(parseStickerBarcode("S26120400002")).toBeNull();
    expect(looksLikeSampleBarcode("2612040001")).toBe(true);
    expect(looksLikeSampleBarcode("2612040001-F")).toBe(true);
    expect(looksLikeSampleBarcode("S26120400002")).toBe(false);
  });
});

describe("evaluateSampleAcceptanceScan", () => {
  it("requires a tube type before scanning", () => {
    expect(
      evaluateSampleAcceptanceScan({
        barcode: invoice,
        selectedSampleType: "",
        pendingTubes,
      }),
    ).toEqual({ ok: false, reason: "no_sample_type" });
  });

  it("accepts Manoj-style invoice sticker for the selected tube type only", () => {
    const ok = evaluateSampleAcceptanceScan({
      barcode: "2612040001",
      selectedSampleType: "EDTA",
      pendingTubes,
    });
    expect(ok).toEqual({
      ok: true,
      tubeId: edta.id,
      sampleUid: edta.sample_uid,
      sampleTypeKey: "EDTA",
      stickerKey: "2612040001",
      invoiceNumber: "2612040001",
      registrationId: "reg-1",
    });

    const plainOk = evaluateSampleAcceptanceScan({
      barcode: "2612040001",
      selectedSampleType: "PLAIN",
      pendingTubes,
    });
    expect(plainOk).toMatchObject({ ok: true, tubeId: plain.id, sampleTypeKey: "PLAIN" });
  });

  it("matches suffixed fluoride stickers and rejects S-series sample UIDs", () => {
    expect(
      evaluateSampleAcceptanceScan({
        barcode: "2612040001-F",
        selectedSampleType: "FLUORIDE",
        pendingTubes,
      }),
    ).toMatchObject({ ok: true, tubeId: fluoride.id, stickerKey: "2612040001-F" });

    expect(
      evaluateSampleAcceptanceScan({
        barcode: "S26120400002",
        selectedSampleType: "EDTA",
        pendingTubes,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });

  it("rejects duplicate scans for the same sticker + tube type", () => {
    const key = acceptanceScanKey("2612040001", "EDTA");
    expect(
      evaluateSampleAcceptanceScan({
        barcode: "2612040001",
        selectedSampleType: "EDTA",
        pendingTubes,
        sessionScannedKeys: new Set([key]),
      }),
    ).toEqual({ ok: false, reason: "duplicate" });
  });

  it("returns not_found for unknown invoice stickers", () => {
    expect(
      evaluateSampleAcceptanceScan({
        barcode: "2699999999",
        selectedSampleType: "EDTA",
        pendingTubes,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("normalizeBarcode", () => {
  it("trims and uppercases", () => {
    expect(normalizeBarcode(" 2612040001-f ")).toBe("2612040001-F");
  });
});
