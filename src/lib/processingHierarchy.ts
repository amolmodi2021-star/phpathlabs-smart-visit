/**
 * Processing tab machine hierarchy.
 * Top of the list = highest priority (process those tubes first).
 * Stored in app_settings.setting_key = processing_machine_hierarchy (JSON array).
 */

export const PROCESSING_HIERARCHY_SETTING_KEY = "processing_machine_hierarchy";

/** Default lab bench order requested for PH PathLabs. */
export const DEFAULT_PROCESSING_MACHINE_HIERARCHY: string[] = [
  "Thermo Scientific",
  "Snibe Maglumi",
  "Sysmex XP-300",
  "BioRad D-10",
  "B&E CBS-400",
  "Erba ECL 105",
  "Urisys 1100",
  "Others",
];

export const OTHERS_MACHINE_LABEL = "Others";

/** Collapse for fuzzy compare: "Sysmex XP-300" → "sysmexxp300". */
export function normalizeMachineKey(name: string | null | undefined): string {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * Alias clusters so instrument_name values like "Sysmex" / "XP-300" map to the
 * hierarchy label "Sysmex XP-300".
 */
/** Prefer longer tokens; avoid tiny aliases (e.g. "be") that false-match. */
const ALIAS_CLUSTERS: string[][] = [
  ["thermoscientific", "thermo", "indiko", "konelab"],
  ["snibemaglumi", "snibe", "maglumi"],
  ["sysmexxp300", "sysmex", "xp300"],
  ["bioradd10", "biorad", "d10"],
  ["becbs400", "cbs400", "becbs"],
  ["erbaecl105", "erbaecl", "ecl105", "erba"],
  ["urisys1100", "urisys"],
];

function aliasKeysFor(normalized: string): Set<string> {
  const out = new Set<string>([normalized]);
  if (!normalized) return out;
  for (const cluster of ALIAS_CLUSTERS) {
    const hit = cluster.some(
      (c) =>
        c === normalized ||
        (c.length >= 4 && (normalized.includes(c) || c.includes(normalized))),
    );
    if (hit) {
      for (const c of cluster) out.add(c);
    }
  }
  return out;
}

export function parseProcessingHierarchy(raw: string | null | undefined): string[] {
  if (!raw || !String(raw).trim()) {
    return [...DEFAULT_PROCESSING_MACHINE_HIERARCHY];
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return [...DEFAULT_PROCESSING_MACHINE_HIERARCHY];
    const cleaned = parsed
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    if (cleaned.length === 0) return [...DEFAULT_PROCESSING_MACHINE_HIERARCHY];
    // Ensure Others is present once at the end if missing.
    const withoutOthers = cleaned.filter(
      (n) => normalizeMachineKey(n) !== normalizeMachineKey(OTHERS_MACHINE_LABEL),
    );
    const hasOthers = cleaned.some(
      (n) => normalizeMachineKey(n) === normalizeMachineKey(OTHERS_MACHINE_LABEL),
    );
    return hasOthers ? [...withoutOthers, OTHERS_MACHINE_LABEL] : [...withoutOthers, OTHERS_MACHINE_LABEL];
  } catch {
    return [...DEFAULT_PROCESSING_MACHINE_HIERARCHY];
  }
}

export function serializeProcessingHierarchy(names: string[]): string {
  const cleaned = names.map((n) => String(n || "").trim()).filter(Boolean);
  const withoutOthers = cleaned.filter(
    (n) => normalizeMachineKey(n) !== normalizeMachineKey(OTHERS_MACHINE_LABEL),
  );
  return JSON.stringify([...withoutOthers, OTHERS_MACHINE_LABEL]);
}

/**
 * Map an instrument_name from tests master onto a hierarchy label.
 * Unmatched instruments collapse into Others (unless hierarchy already lists them).
 */
export function resolveHierarchyMachine(
  instrumentName: string | null | undefined,
  hierarchy: string[],
): string {
  const raw = String(instrumentName || "").trim();
  if (!raw) return OTHERS_MACHINE_LABEL;

  const key = normalizeMachineKey(raw);
  const aliases = aliasKeysFor(key);
  const list = hierarchy.length ? hierarchy : DEFAULT_PROCESSING_MACHINE_HIERARCHY;

  // Exact / alias match against hierarchy labels
  for (const label of list) {
    if (normalizeMachineKey(label) === normalizeMachineKey(OTHERS_MACHINE_LABEL)) continue;
    const labelKey = normalizeMachineKey(label);
    const labelAliases = aliasKeysFor(labelKey);
    for (const a of aliases) {
      if (!a) continue;
      if (labelAliases.has(a)) return label;
      // Require meaningful overlap (≥4 chars) to avoid accidental matches
      if (a.length >= 4 && labelKey.length >= 4 && (labelKey.includes(a) || a.includes(labelKey))) {
        return label;
      }
    }
  }

  // Hierarchy already contains this exact instrument name
  const exact = list.find((l) => normalizeMachineKey(l) === key);
  if (exact) return exact;

  return OTHERS_MACHINE_LABEL;
}

export function hierarchyIndex(machineLabel: string, hierarchy: string[]): number {
  const key = normalizeMachineKey(machineLabel);
  const idx = hierarchy.findIndex((h) => normalizeMachineKey(h) === key);
  if (idx >= 0) return idx;
  // Unknown labels sort just before Others
  const othersIdx = hierarchy.findIndex(
    (h) => normalizeMachineKey(h) === normalizeMachineKey(OTHERS_MACHINE_LABEL),
  );
  return othersIdx >= 0 ? othersIdx : hierarchy.length;
}

/**
 * Merge discovered instrument names into the editable hierarchy list
 * (before Others), without duplicating alias-matched entries.
 */
export function mergeDiscoveredMachines(
  hierarchy: string[],
  discoveredInstrumentNames: string[],
): string[] {
  const base = parseProcessingHierarchy(JSON.stringify(hierarchy));
  const withoutOthers = base.filter(
    (n) => normalizeMachineKey(n) !== normalizeMachineKey(OTHERS_MACHINE_LABEL),
  );
  const result = [...withoutOthers];
  for (const name of discoveredInstrumentNames) {
    const trimmed = String(name || "").trim();
    if (!trimmed) continue;
    const resolved = resolveHierarchyMachine(trimmed, result);
    if (normalizeMachineKey(resolved) !== normalizeMachineKey(OTHERS_MACHINE_LABEL)) {
      continue; // already represented by an alias/label
    }
    // Brand-new machine — append before Others
    if (!result.some((r) => normalizeMachineKey(r) === normalizeMachineKey(trimmed))) {
      result.push(trimmed);
    }
  }
  return [...result, OTHERS_MACHINE_LABEL];
}
