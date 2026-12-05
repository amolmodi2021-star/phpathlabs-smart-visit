// @vitest-environment node
import { describe, it, expect } from "vitest";
import { getTubeColorHex } from "@/lib/tubeColors";
import { tubeTypeColor } from "@/lib/sampleAcceptanceScan";

describe("tubeColors", () => {
  it("resolves SKY BLUE for sodium citrate caps", () => {
    expect(getTubeColorHex("SKY BLUE")).toBe("#87CEEB");
    expect(getTubeColorHex("sky blue")).toBe("#87CEEB");
    expect(getTubeColorHex("light blue")).toBe("#63b3ed");
  });

  it("falls back sodium citrate tube type to sky blue when color missing", () => {
    expect(tubeTypeColor({ tube_type: "SODIUM CITRATE", tube_color: null })).toBe("sky blue");
    expect(tubeTypeColor({ tube_type: "SODIUM CITRATE", tube_color: "SKY BLUE" })).toBe(
      "SKY BLUE",
    );
  });
});
