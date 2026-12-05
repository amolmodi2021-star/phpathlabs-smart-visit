/**
 * Named tube-cap colors used across Collection, Acceptance, Processing,
 * and Test Management. Values from master_lookup / test_sample_tubes are
 * matched case-insensitively (e.g. "SKY BLUE", "Purple").
 */
export const TUBE_COLOR_MAP: Record<string, string> = {
  red: "#e53e3e",
  purple: "#9f7aea",
  lavender: "#b794f4",
  yellow: "#ecc94b",
  green: "#48bb78",
  blue: "#4299e1",
  "sky blue": "#87CEEB",
  "light blue": "#63b3ed",
  gray: "#a0aec0",
  grey: "#a0aec0",
  gold: "#d69e2e",
  orange: "#ed8936",
  pink: "#ed64a6",
  black: "#1a202c",
  white: "#ffffff",
};

/** Resolve a stored color name (or raw hex) to a CSS color. Empty if unknown. */
export function getTubeColorHex(colorName: string | null | undefined): string {
  if (!colorName) return "";
  const raw = String(colorName).trim();
  if (!raw) return "";
  if (raw.startsWith("#") || raw.toLowerCase().startsWith("rgb")) return raw;
  return TUBE_COLOR_MAP[raw.toLowerCase()] || "";
}
