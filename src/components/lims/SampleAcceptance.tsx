import RefreshButton from "@/components/lims/RefreshButton";
import { Fragment, useState, useCallback, useEffect, useRef, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLimsTabActive } from "@/lib/limsTabActive";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Search, ShieldCheck, RotateCcw, ChevronDown, ChevronUp, AlertTriangle, ScanBarcode, Printer, Loader2 } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { formatAgeGender } from "@/lib/ageGender";
import { recalculateRegistrationStatus } from "@/lib/limsStatus";
import { propagateRegistrationChange } from "@/lib/limsPropagation";
import { useLimsPipelineRealtime } from "@/hooks/useLimsPipelineRealtime";
import { getCurrentUser, getCurrentUserName } from "@/lib/auth";
import { printBarcodes } from "@/lib/barcodePrint";
import { patientDisplayName } from "@/lib/patientDisplayName";
import { useNewArrivalsBadge } from "@/hooks/useNewArrivalsBadge";
import { createLimsOrdersForAcceptedTubes } from "@/lib/limsOrderGeneration";
import { shortIdsKey } from "@/lib/queryKeys";
import {
  acceptanceScanKey,
  evaluateSampleAcceptanceScan,
  looksLikeSampleBarcode,
  normalizeBarcode,
  parseStickerBarcode,
  pendingSampleTypeOptions,
  sampleTypeKey,
  type SampleAcceptanceTubeLike,
} from "@/lib/sampleAcceptanceScan";
import NewBadge from "./NewBadge";

const TUBE_COLOR_MAP: Record<string, string> = {
  red: "#e53e3e", lavender: "#b794f4", purple: "#9f7aea", yellow: "#ecc94b",
  green: "#48bb78", blue: "#4299e1", grey: "#a0aec0", gray: "#a0aec0",
  white: "#ffffff", orange: "#ed8936", pink: "#ed64a6", black: "#1a202c",
};

function getTubeColorHex(colorName: string | null | undefined): string {
  if (!colorName) return "";
  if (colorName.startsWith("#")) return colorName;
  return TUBE_COLOR_MAP[colorName.toLowerCase()] || "";
}

function SampleTypeColorDot({ color }: { color: string | null | undefined }) {
  const hex = getTubeColorHex(color);
  if (!hex) {
    return (
      <span
        className="inline-block w-2.5 h-2.5 rounded-full border border-dashed border-muted-foreground/50 shrink-0"
        aria-hidden
      />
    );
  }
  return (
    <span
      className="inline-block w-2.5 h-2.5 rounded-full border shrink-0"
      style={{
        backgroundColor: hex,
        borderColor: hex === "#ffffff" ? "#ccc" : hex,
      }}
      aria-hidden
    />
  );
}

/** List / scan — no test_ids / test_names JSON (egress). */
const TUBE_LIST_SELECT =
  "id, sample_uid, registration_id, tube_type, tube_color, sample_type, suffix, status, collected_at, accepted_at, created_at";

/** Expand / accept orders — includes test payloads. */
const TUBE_DETAIL_SELECT =
  "id, sample_uid, registration_id, tube_type, tube_color, sample_type, suffix, test_ids, test_names, status, collected_at, accepted_at, created_at";

const REG_LIST_SELECT =
  "id, invoice_number, patient_name, title, mobile_number, umr_number, dob, age_text, gender, visit_type, pickup_point_id, is_stat, status, created_at, updated_at, bill_cancelled, cancelled_tests, remarks";

interface SampleTubeRow {
  id: string;
  sample_uid: string;
  registration_id: string;
  tube_type: string | null;
  tube_color: string | null;
  sample_type: string | null;
  suffix: string | null;
  test_ids?: string[];
  test_names?: string[];
  status: string;
  collected_at: string | null;
  accepted_at: string | null;
  created_at: string;
}

interface GroupedRegistration {
  registration: any;
  /** Lean tubes for list badges (pending). Accepted list may be empty until expand. */
  tubes: SampleTubeRow[];
  tubeCount: number;
}

const ACCEPTED_PAGE_SIZE = 10;
/** Sentinel Select value — shows every pending tube; scanning still needs a real tube type. */
const ALL_TUBE_TYPES = "__ALL__";

const SampleAcceptance = () => {
  const qc = useQueryClient();
  const tabActive = useLimsTabActive();
  useLimsPipelineRealtime("sample_acceptance");
  const [activeTab, setActiveTab] = useState("pending");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  /** Off by default (30-day window). On = all collected tubes still awaiting acceptance. */
  const [showOlderPending, setShowOlderPending] = useState(false);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [selectedTubes, setSelectedTubes] = useState<Set<string>>(new Set());
  const [rejectDialog, setRejectDialog] = useState<{ open: boolean; reg: any; tubeIds: string[] }>({ open: false, reg: null, tubeIds: [] });
  const [rejectRemarks, setRejectRemarks] = useState("");
  const [acceptedLimit, setAcceptedLimit] = useState(ACCEPTED_PAGE_SIZE);
  /** Required before barcode scan; also filters pending list / bulk actions. Empty = All tubes. */
  const [scanSampleType, setScanSampleType] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  /** Sticker + tube-type keys already accepted this session (invoice stickers, not S-UIDs). */
  const sessionScannedKeysRef = useRef<Set<string>>(new Set());
  const autoScanTimerRef = useRef<number | null>(null);
  const scanInFlightRef = useRef(false);

  const focusScanInput = useCallback(() => {
    const focus = () => {
      const el = searchRef.current;
      if (!el) return;
      el.focus();
      el.select();
    };
    // Radix Select returns focus to the trigger after close — defer past that restore.
    requestAnimationFrame(() => {
      focus();
      window.setTimeout(focus, 0);
      window.setTimeout(focus, 50);
    });
  }, []);

  const clearAutoScanTimer = useCallback(() => {
    if (autoScanTimerRef.current != null) {
      window.clearTimeout(autoScanTimerRef.current);
      autoScanTimerRef.current = null;
    }
  }, []);

  const handleSearch = (val: string) => {
    setSearch(val);
    clearTimeout((window as any).__saSearchTimeout);
    clearAutoScanTimer();
    // Keep text search for names/invoices; barcodes are accepted via Enter / auto-scan.
    if (!looksLikeSampleBarcode(val)) {
      (window as any).__saSearchTimeout = setTimeout(() => setDebouncedSearch(val), 400);
    }
  };

  // Reset accepted lazy-load window whenever search or tab changes
  useEffect(() => { setAcceptedLimit(ACCEPTED_PAGE_SIZE); setExpandedRow(null); }, [debouncedSearch, activeTab]);

  // Pending: lean tubes for list + barcode scan (no test JSON).
  const { data: collectedTubes = [], isLoading } = useQuery({
    queryKey: ["sample_tubes_acceptance_pending", showOlderPending],
    enabled: tabActive,
    queryFn: async () => {
      let q = supabase
        .from("sample_tubes" as any)
        .select(TUBE_LIST_SELECT)
        .eq("status", "collected")
        .order("created_at", { ascending: false })
        .limit(showOlderPending ? 2000 : 500);
      if (!showOlderPending) {
        const since = new Date();
        since.setDate(since.getDate() - 30);
        q = q.gte("created_at", since.toISOString());
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data || []) as unknown as SampleTubeRow[];
    },
    staleTime: 120_000,
  });

  // Accepted: tiny index only (membership + order) — details on expand.
  const { data: acceptedIndex = [], isLoading: isLoadingAccepted } = useQuery({
    queryKey: ["sample_tubes_acceptance_accepted"],
    enabled: tabActive,
    queryFn: async () => {
      const since = new Date();
      since.setDate(since.getDate() - 30);
      const { data, error } = await supabase
        .from("sample_tubes" as any)
        .select("registration_id, accepted_at")
        .eq("status", "accepted")
        .gte("accepted_at", since.toISOString())
        .order("accepted_at", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return (data || []) as unknown as { registration_id: string; accepted_at: string }[];
    },
    staleTime: 120_000,
  });

  const acceptedRegIdsOrdered = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const t of acceptedIndex) {
      if (!seen.has(t.registration_id)) {
        seen.add(t.registration_id);
        out.push(t.registration_id);
      }
    }
    return out;
  }, [acceptedIndex]);

  const acceptedTubeCountByReg = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of acceptedIndex) {
      m.set(t.registration_id, (m.get(t.registration_id) || 0) + 1);
    }
    return m;
  }, [acceptedIndex]);

  const visibleAcceptedRegIds = useMemo(
    () => acceptedRegIdsOrdered.slice(0, acceptedLimit),
    [acceptedRegIdsOrdered, acceptedLimit]
  );
  const totalAcceptedCount = acceptedRegIdsOrdered.length;
  const hasMoreAccepted = totalAcceptedCount > acceptedLimit;

  const pendingRegIds = useMemo(
    () => [...new Set(collectedTubes.map(t => t.registration_id))],
    [collectedTubes]
  );

  const listRegIds = useMemo(() => {
    if (activeTab === "accepted") return visibleAcceptedRegIds;
    return pendingRegIds;
  }, [activeTab, visibleAcceptedRegIds, pendingRegIds]);

  const listRegKey = shortIdsKey(listRegIds, "sa-regs");

  // Lean registration headers for the active list only.
  const { data: registrations = [] } = useQuery({
    queryKey: ["sample_acceptance_regs", activeTab, listRegKey, debouncedSearch],
    enabled: tabActive && listRegIds.length > 0,
    queryFn: async () => {
      let query = supabase
        .from("patient_registrations")
        .select(REG_LIST_SELECT)
        .in("id", listRegIds)
        .eq("bill_cancelled", false)
        .not("status", "eq", "cancelled")
        .order("is_stat", { ascending: false })
        .order("invoice_number", { ascending: false });
      if (debouncedSearch) {
        query = query.or(
          `patient_name.ilike.%${debouncedSearch}%,mobile_number.ilike.%${debouncedSearch}%,invoice_number.ilike.%${debouncedSearch}%`
        );
      }
      const { data, error } = await query;
      if (error) throw error;
      const order = new Map(listRegIds.map((id, i) => [id, i] as const));
      return ((data || []) as any[]).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    },
    staleTime: 120_000,
  });

  // Invoice map for ALL pending regs (unfiltered) so sticker scans work during list search.
  const pendingRegKey = shortIdsKey(pendingRegIds, "sa-pending-inv");
  const { data: pendingInvoiceRows = [] } = useQuery({
    queryKey: ["sample_acceptance_pending_invoices", pendingRegKey],
    enabled: tabActive && pendingRegIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("patient_registrations")
        .select("id, invoice_number")
        .in("id", pendingRegIds);
      if (error) throw error;
      return (data || []) as { id: string; invoice_number: string }[];
    },
    staleTime: 120_000,
  });

  const pendingInvoiceByRegId = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of pendingInvoiceRows) {
      if (row.invoice_number) map.set(row.id, String(row.invoice_number));
    }
    return map;
  }, [pendingInvoiceRows]);

  // Full tube details only for the expanded row.
  const detailStatus = activeTab === "accepted" ? "accepted" : "collected";
  const { data: detailTubes = [], isLoading: loadingDetail } = useQuery({
    queryKey: ["sample_acceptance_detail_tubes", expandedRow, detailStatus],
    enabled: tabActive && !!expandedRow,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sample_tubes" as any)
        .select(TUBE_DETAIL_SELECT)
        .eq("registration_id", expandedRow!)
        .eq("status", detailStatus)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as unknown as SampleTubeRow[];
    },
    staleTime: 60_000,
  });

  const fetchDetailTubesForReg = useCallback(async (regId: string, status: "collected" | "accepted") => {
    const { data, error } = await supabase
      .from("sample_tubes" as any)
      .select(TUBE_DETAIL_SELECT)
      .eq("registration_id", regId)
      .eq("status", status);
    if (error) throw error;
    return (data || []) as unknown as SampleTubeRow[];
  }, []);

  /** Only tube types (FLUORIDE/PLAIN/EDTA/…) with collected tubes waiting for acceptance. */
  const pendingSampleTypes = useMemo(
    () => pendingSampleTypeOptions(collectedTubes),
    [collectedTubes],
  );

  useEffect(() => {
    if (!scanSampleType) return;
    if (pendingSampleTypes.some((opt) => opt.key === scanSampleType)) return;
    setScanSampleType("");
  }, [pendingSampleTypes, scanSampleType]);

  const selectedSampleTypeOption = useMemo(
    () => pendingSampleTypes.find((opt) => opt.key === scanSampleType) ?? null,
    [pendingSampleTypes, scanSampleType],
  );

  const matchesScanSampleType = useCallback(
    (tube: SampleTubeRow) => !scanSampleType || sampleTypeKey(tube) === scanSampleType,
    [scanSampleType],
  );

  const pendingGroups = useMemo((): GroupedRegistration[] => {
    return registrations
      .map((reg) => {
        const tubes = collectedTubes.filter(
          (t) => t.registration_id === reg.id && matchesScanSampleType(t),
        );
        return { registration: reg, tubes, tubeCount: tubes.length };
      })
      .filter((g) => g.tubes.length > 0);
  }, [registrations, collectedTubes, matchesScanSampleType]);

  const acceptedGroups = useMemo((): GroupedRegistration[] => {
    const visibleSet = new Set(visibleAcceptedRegIds);
    return registrations
      .filter((reg) => visibleSet.has(reg.id))
      .map((reg) => ({
        registration: reg,
        tubes: [],
        tubeCount: acceptedTubeCountByReg.get(reg.id) || 0,
      }));
  }, [registrations, visibleAcceptedRegIds, acceptedTubeCountByReg]);

  const registrationsById = useMemo(() => {
    const map = new Map<string, any>();
    for (const reg of registrations) map.set(reg.id, reg);
    return map;
  }, [registrations]);

  /** Pending tubes with invoice_number for sticker-barcode lookup (printed invoice, not S-UID). */
  const pendingScanTubes = useMemo((): SampleAcceptanceTubeLike[] => {
    return collectedTubes.map((tube) => ({
      id: tube.id,
      sample_uid: tube.sample_uid,
      sample_type: tube.sample_type,
      tube_type: tube.tube_type,
      tube_color: tube.tube_color,
      suffix: tube.suffix,
      registration_id: tube.registration_id,
      invoice_number:
        pendingInvoiceByRegId.get(tube.registration_id) ??
        registrationsById.get(tube.registration_id)?.invoice_number ??
        null,
    }));
  }, [collectedTubes, pendingInvoiceByRegId, registrationsById]);

  // ─── NEW arrivals badge tracker (only pending list) ───
  const pendingGroupRegIds = useMemo(() => pendingGroups.map(g => g.registration.id), [pendingGroups]);
  const { isNew: isNewArrival, markSeen: markArrivalSeen } = useNewArrivalsBadge("sample_acceptance", pendingGroupRegIds);

  const toggleTube = (tubeId: string) => {
    setSelectedTubes(prev => {
      const next = new Set(prev);
      if (next.has(tubeId)) next.delete(tubeId); else next.add(tubeId);
      return next;
    });
  };

  const toggleAllForReg = (tubes: SampleTubeRow[]) => {
    setSelectedTubes(prev => {
      const next = new Set(prev);
      const allSelected = tubes.length > 0 && tubes.every(t => next.has(t.id));
      if (allSelected) { tubes.forEach(t => next.delete(t.id)); }
      else { tubes.forEach(t => next.add(t.id)); }
      return next;
    });
  };

  // Accept mutation
  const acceptMutation = useMutation({
    mutationFn: async ({
      reg,
      tubeIds,
      scannedUids,
      scanKeys,
    }: {
      reg: any;
      tubeIds: string[];
      scannedUids?: string[];
      scanKeys?: string[];
    }) => {
      const now = new Date().toISOString();

      // Only tubes that actually flip collected → accepted get orders.
      // A double-click's second update matches 0 rows, so we must not recreate orders.
      const { data: newlyAccepted, error } = await supabase
        .from("sample_tubes" as any)
        .update({ status: "accepted", accepted_at: now, accepted_by: getCurrentUserName() })
        .in("id", tubeIds)
        .eq("status", "collected")
        .select(TUBE_DETAIL_SELECT);
      if (error) throw error;

      const acceptedTubesData = (newlyAccepted || []) as unknown as SampleTubeRow[];
      if (acceptedTubesData.length === 0) {
        return { created: 0, sampleIds: [] as string[], skipped: 0, alreadyAccepted: true };
      }

      // Generate analyzer orders immediately (fresh master fetch — not UI query cache)
      const orderResult = await createLimsOrdersForAcceptedTubes({
        invoiceNumber: reg.invoice_number,
        patientName: reg.patient_name,
        cancelledTests: reg.cancelled_tests,
        tubes: acceptedTubesData,
      });

      await recalculateRegistrationStatus(reg.id);
      return { ...orderResult, alreadyAccepted: false };
    },
    onSuccess: async (orderResult, { reg, tubeIds, scannedUids }) => {
      if (orderResult?.alreadyAccepted) {
        if (scannedUids?.length) {
          toast.error(
            scannedUids.length === 1
              ? `Duplicate: ${scannedUids[0]} already accepted`
              : `Duplicate: ${scannedUids.join(", ")} already accepted`,
          );
        } else {
          toast.message("Samples already accepted — no new analyzer orders created");
        }
      } else {
        const created = orderResult?.created ?? 0;
        const updated = orderResult?.updated ?? 0;
        const added = orderResult?.addedTests ?? 0;
        if (created > 0 || updated > 0) {
          toast.success(
            updated > 0 && created === 0
              ? `${tubeIds.length} sample(s) accepted — added ${added} test(s) to interface order`
              : `${tubeIds.length} sample(s) accepted — ${created} LIMS order(s) generated` +
                  (updated > 0 ? `, ${updated} updated` : ""),
          );
        } else {
          toast.success(
            `${tubeIds.length} sample(s) accepted (no interface orders — check send_for_interface flags)`,
          );
        }
      }
      setSelectedTubes(new Set());
      await propagateRegistrationChange(qc, reg.id, ["sample_acceptance", "results", "sample_collection"], { skipRecalc: true });
      if (scannedUids?.length) focusScanInput();
    },
    onError: (err: any, { scannedUids, scanKeys }) => {
      if (scanKeys?.length) {
        for (const key of scanKeys) sessionScannedKeysRef.current.delete(key);
      }
      toast.error(err.message || "Failed to accept");
      if (scannedUids?.length) focusScanInput();
    },
  });

  // Reject mutation — sends selected tubes' tests back for repeat collection only
  const rejectMutation = useMutation({
    mutationFn: async ({ reg, tubeIds, remarks }: { reg: any; tubeIds: string[]; remarks: string }) => {
      const { data: tubes, error } = await supabase
        .from("sample_tubes" as any)
        .select("id, test_ids, test_names")
        .in("id", tubeIds);
      if (error) throw error;
      const tests: Array<{ test_id: string; test_name: string }> = [];
      for (const tube of (tubes || []) as any[]) {
        const ids = Array.isArray(tube.test_ids) ? tube.test_ids : [];
        const names = Array.isArray(tube.test_names) ? tube.test_names : [];
        ids.forEach((id: string, i: number) => {
          if (id) tests.push({ test_id: id, test_name: names[i] || "" });
        });
      }
      const { applyRepeatCollectionForTests } = await import("@/lib/repeatCollection");
      await applyRepeatCollectionForTests(reg.id, tests, {
        remarks: `Repeat Collection: ${remarks}`,
      });
    },
    onSuccess: async (_data, { reg }) => {
      toast.success("Sample sent back for repeat collection");
      setSelectedTubes(new Set());
      await propagateRegistrationChange(qc, reg.id, ["sample_acceptance", "sample_collection", "results"], { skipRecalc: true });
      setRejectDialog({ open: false, reg: null, tubeIds: [] });
      setRejectRemarks("");
    },
    onError: (err: any) => toast.error(err.message || "Failed"),
  });

  const handleReject = () => {
    if (!rejectRemarks.trim()) { toast.error("Please provide remarks"); return; }
    rejectMutation.mutate({ reg: rejectDialog.reg, tubeIds: rejectDialog.tubeIds, remarks: rejectRemarks.trim() });
  };

  const acceptAllForReg = async (reg: any) => {
    try {
      const tubes = await fetchDetailTubesForReg(reg.id, "collected");
      const filtered = tubes.filter(matchesScanSampleType);
      if (filtered.length === 0) {
        toast.error(
          scanSampleType
            ? `No collected ${scanSampleType} tubes to accept`
            : "No collected tubes to accept",
        );
        return;
      }
      acceptMutation.mutate({ reg, tubeIds: filtered.map((t) => t.id) });
    } catch (e: any) {
      toast.error(e?.message || "Failed to load tubes");
    }
  };

  const handleBarcodeScan = async (raw: string) => {
    const barcode = String(raw ?? "").trim();
    if (!barcode || scanInFlightRef.current || acceptMutation.isPending) {
      focusScanInput();
      return;
    }

    const runEvaluate = (tubes: SampleAcceptanceTubeLike[]) =>
      evaluateSampleAcceptanceScan({
        barcode,
        selectedSampleType: scanSampleType,
        pendingTubes: tubes,
        sessionScannedKeys: sessionScannedKeysRef.current,
      });

    let result = runEvaluate(pendingScanTubes);
    let resolvedReg: any = null;

    // Local list may lack invoice headers (search filter) — resolve sticker from DB.
    if (!result.ok && result.reason === "not_found") {
      const parsed = parseStickerBarcode(barcode);
      if (parsed && scanSampleType) {
        const { data: regRow, error: regErr } = await supabase
          .from("patient_registrations" as any)
          .select(REG_LIST_SELECT)
          .eq("invoice_number", parsed.invoiceNumber)
          .eq("bill_cancelled", false)
          .maybeSingle();
        if (!regErr && regRow) {
          const { data: tubes, error: tubeErr } = await supabase
            .from("sample_tubes" as any)
            .select(TUBE_DETAIL_SELECT)
            .eq("registration_id", (regRow as any).id)
            .eq("status", "collected");
          if (!tubeErr) {
            const remoteTubes: SampleAcceptanceTubeLike[] = ((tubes || []) as SampleTubeRow[]).map(
              (tube) => ({
                ...tube,
                invoice_number: (regRow as any).invoice_number,
              }),
            );
            result = runEvaluate(remoteTubes);
            if (result.ok) resolvedReg = regRow;
          }
        }
      }
    }

    if (!result.ok) {
      if (result.reason === "no_sample_type") {
        toast.error("Select a tube type before scanning");
        focusScanInput();
        return;
      }
      if (result.reason === "empty") {
        focusScanInput();
        return;
      }
      if (result.reason === "duplicate") {
        toast.error(`Duplicate: ${normalizeBarcode(barcode)} already scanned`);
        setSearch("");
        setDebouncedSearch("");
        focusScanInput();
        return;
      }
      if (result.reason === "wrong_type") {
        toast.error(
          `Wrong tube type: expected ${scanSampleType}, got ${result.actualType || "UNKNOWN"}`,
        );
        setSearch("");
        setDebouncedSearch("");
        focusScanInput();
        return;
      }
      toast.error(`Sample not found: ${normalizeBarcode(barcode)}`);
      setSearch("");
      setDebouncedSearch("");
      focusScanInput();
      return;
    }

    let reg =
      resolvedReg ||
      (result.registrationId ? registrationsById.get(result.registrationId) : null) ||
      null;
    if (!reg?.invoice_number) {
      const regId = result.registrationId;
      if (!regId) {
        toast.error(`Registration not found for ${result.stickerKey}`);
        setSearch("");
        setDebouncedSearch("");
        focusScanInput();
        return;
      }
      const { data: fullReg, error } = await supabase
        .from("patient_registrations" as any)
        .select(REG_LIST_SELECT)
        .eq("id", regId)
        .maybeSingle();
      if (error || !fullReg) {
        toast.error(error?.message || `Registration not found for ${result.stickerKey}`);
        setSearch("");
        setDebouncedSearch("");
        focusScanInput();
        return;
      }
      reg = fullReg;
    }

    const scanKey = acceptanceScanKey(result.stickerKey, result.sampleTypeKey);
    scanInFlightRef.current = true;
    sessionScannedKeysRef.current.add(scanKey);
    clearAutoScanTimer();
    clearTimeout((window as any).__saSearchTimeout);
    setSearch("");
    setDebouncedSearch("");
    toast.info(`Scanned: ${result.stickerKey} (${result.sampleTypeKey}) → Accepting…`);
    acceptMutation.mutate(
      {
        reg,
        tubeIds: [result.tubeId],
        scannedUids: [result.stickerKey],
        scanKeys: [scanKey],
      },
      {
        onSettled: () => {
          scanInFlightRef.current = false;
          focusScanInput();
        },
      },
    );
    focusScanInput();
  };

  const queueBarcodeAutoAccept = (raw: string) => {
    clearAutoScanTimer();
    if (!looksLikeSampleBarcode(raw)) return;
    autoScanTimerRef.current = window.setTimeout(() => {
      autoScanTimerRef.current = null;
      void handleBarcodeScan(raw);
    }, 120);
  };

  const printAllForReg = async (reg: any, status: "collected" | "accepted") => {
    try {
      const tubes = expandedRow === reg.id && detailTubes.length > 0
        ? detailTubes
        : await fetchDetailTubesForReg(reg.id, status);
      if (tubes.length === 0) {
        toast.error("No tubes to print");
        return;
      }
      await printBarcodes(reg, tubes);
      toast.success(`Reprinting ${tubes.length} barcode(s)`);
    } catch (e: any) {
      toast.error(e?.message || "Failed to print");
    }
  };

  const handleAcceptSelected = () => {
    if (selectedTubes.size === 0) { toast.error("Select at least one sample tube"); return; }
    // Group by registration
    const regMap: Record<string, string[]> = {};
    selectedTubes.forEach(tubeId => {
      const tube = collectedTubes.find(t => t.id === tubeId)
        || detailTubes.find(t => t.id === tubeId);
      if (tube) {
        if (!regMap[tube.registration_id]) regMap[tube.registration_id] = [];
        regMap[tube.registration_id].push(tubeId);
      }
    });
    for (const regId of Object.keys(regMap)) {
      const reg = registrations.find((r: any) => r.id === regId);
      if (reg) acceptMutation.mutate({ reg, tubeIds: regMap[regId] });
    }
  };

  const statusLabel = (status: string) => {
    const labels: Record<string, string> = {
      registered: "Registered", partially_collected: "Partial Collection", sample_collected: "Collected",
      partially_accepted: "Partial Accepted", sample_accepted: "Accepted",
      processing: "Processing", partial_processing: "Partial Processing", processed: "Processed",
      partial_verified: "Partial Verified", verified: "Verified",
      partially_approved: "Partial Approved", approved: "Approved",
      partially_dispatched: "Partial Dispatched", dispatched: "Dispatched",
    };
    return labels[status] || status;
  };

  const renderTable = (groups: GroupedRegistration[], isAccepted: boolean, loading: boolean) => {
    const hasSelected = selectedTubes.size > 0;
    return (
      <Card>
        <CardContent className="p-0">
          {!isAccepted && hasSelected && (
            <div className="flex items-center gap-2 p-3 bg-muted/50 border-b">
              <Badge variant="secondary">{selectedTubes.size} tube(s) selected</Badge>
              <Button size="sm" onClick={handleAcceptSelected} disabled={acceptMutation.isPending}>
                <ShieldCheck className="h-4 w-4 mr-1" /> Accept Selected
              </Button>
              <Button size="sm" variant="destructive" onClick={() => {
                if (selectedTubes.size === 0) return;
                // Get first reg for reject dialog
                const firstTubeId = [...selectedTubes][0];
                const tube = collectedTubes.find(t => t.id === firstTubeId);
                if (!tube) return;
                const reg = registrations.find((r: any) => r.id === tube.registration_id);
                if (reg) setRejectDialog({ open: true, reg, tubeIds: [...selectedTubes] });
              }}>
                <RotateCcw className="h-4 w-4 mr-1" /> Repeat Selected
              </Button>
            </div>
          )}
          {loading ? (
            <div className="p-8 text-center text-muted-foreground">Loading…</div>
          ) : groups.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground">No samples found</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10"></TableHead>
                  {!isAccepted && <TableHead className="w-10"></TableHead>}
                  <TableHead>Invoice #</TableHead>
                  <TableHead>Patient Name</TableHead>
                  <TableHead>Age/Gender</TableHead>
                  <TableHead>Mobile</TableHead>
                  <TableHead>Tubes</TableHead>
                  <TableHead>Date</TableHead>
                  {!isAccepted && <TableHead className="text-right">Actions</TableHead>}
                  {isAccepted && <TableHead>Status</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {                groups.map(({ registration: reg, tubes, tubeCount = tubes.length }) => {
                  const isExpanded = expandedRow === reg.id;
                  const expandTubes = isExpanded
                    ? detailTubes.filter((t) => isAccepted || matchesScanSampleType(t))
                    : [];
                  const listTubes = tubes;
                  const allSelected = listTubes.length > 0 && listTubes.every(t => selectedTubes.has(t.id));
                  const someSelected = listTubes.some(t => selectedTubes.has(t.id));

                  return (
                    <Fragment key={reg.id}>
                      <TableRow className="cursor-pointer hover:bg-muted/50"
                        onClick={() => { markArrivalSeen(reg.id); setExpandedRow(isExpanded ? null : reg.id); }}>
                        <TableCell>
                          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </TableCell>
                        {!isAccepted && (
                          <TableCell onClick={e => e.stopPropagation()}>
                            <Checkbox checked={allSelected}
                              onCheckedChange={() => toggleAllForReg(listTubes)}
                              className={someSelected && !allSelected ? "data-[state=unchecked]:bg-primary/30" : ""} />
                          </TableCell>
                        )}
                        <TableCell className="font-mono font-medium">{reg.invoice_number}</TableCell>
                        <TableCell>
                          <span className="font-medium">{patientDisplayName(reg)}</span>
                          {!isAccepted && <NewBadge show={isNewArrival(reg.id)} className="ml-1.5 align-middle" />}
                          {reg.is_stat && (
                            <span className="relative inline-flex h-2.5 w-2.5 ml-1.5 align-middle">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75"></span>
                              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-destructive"></span>
                            </span>
                          )}
                          {isAccepted && reg.status !== "sample_accepted" && reg.status !== "dispatched" && (
                            <Badge variant="outline" className="ml-2 text-xs">{statusLabel(reg.status)}</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-sm font-mono">{formatAgeGender(reg.dob, reg.gender, reg.age_text)}</TableCell>
                        <TableCell>{reg.mobile_number}</TableCell>
                        <TableCell>
                          {isAccepted || listTubes.length === 0 ? (
                            <span className="text-sm text-muted-foreground">{tubeCount} tube(s)</span>
                          ) : (
                            <div className="flex gap-1 flex-wrap">
                              {listTubes.map((t, i) => {
                                const hex = getTubeColorHex(t.tube_color);
                                return (
                                  <Badge key={i} variant="outline" className="text-xs gap-1">
                                    {hex && <span className="inline-block w-2.5 h-2.5 rounded-full border"
                                      style={{ backgroundColor: hex, borderColor: hex === "#ffffff" ? "#ccc" : hex }} />}
                                    {t.tube_type || "DEFAULT"}{t.suffix ? ` (${t.suffix})` : ""}
                                  </Badge>
                                );
                              })}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-sm">{format(new Date(reg.updated_at || reg.created_at), "dd-MM-yyyy hh:mm a")}</TableCell>
                        {!isAccepted && (
                          <TableCell className="text-right" onClick={e => e.stopPropagation()}>
                            <div className="flex gap-2 justify-end">
                              <Button size="sm" variant="outline" title="Reprint all barcodes"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void printAllForReg(reg, "collected");
                                }}>
                                <Printer className="h-4 w-4 mr-1" /> Print All
                              </Button>
                              <Button size="sm" onClick={() => void acceptAllForReg(reg)}
                                disabled={acceptMutation.isPending}>
                                <ShieldCheck className="h-4 w-4 mr-1" /> Accept All
                              </Button>
                              <Button size="sm" variant="destructive"
                                onClick={async () => {
                                  const full = await fetchDetailTubesForReg(reg.id, "collected");
                                  const filtered = full.filter(matchesScanSampleType);
                                  if (filtered.length === 0) {
                                    toast.error(
                                      scanSampleType
                                        ? `No collected ${scanSampleType} tubes to repeat`
                                        : "No collected tubes to repeat",
                                    );
                                    return;
                                  }
                                  setRejectDialog({ open: true, reg, tubeIds: filtered.map((t) => t.id) });
                                }}>
                                <RotateCcw className="h-4 w-4 mr-1" /> Repeat
                              </Button>
                            </div>
                          </TableCell>
                        )}
                        {isAccepted && (
                          <TableCell className="text-sm text-muted-foreground" onClick={e => e.stopPropagation()}>
                            <div className="flex items-center gap-2">
                              <span>{statusLabel(reg.status)}</span>
                              <Button size="sm" variant="outline" title="Reprint all barcodes"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void printAllForReg(reg, "accepted");
                                }}>
                                <Printer className="h-4 w-4 mr-1" /> Print All
                              </Button>
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                      {isExpanded && (
                        <TableRow key={`${reg.id}-detail`}>
                          <TableCell colSpan={isAccepted ? 8 : 9} className="bg-muted/30 p-4">
                            {loadingDetail ? (
                              <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                                <Loader2 className="h-4 w-4 animate-spin" /> Loading sample details…
                              </div>
                            ) : (
                            <div className="space-y-2">
                              <div className="text-sm font-medium">Sample Details</div>
                              {expandTubes.map((tube) => {
                                const isChecked = selectedTubes.has(tube.id);
                                return (
                                  <div key={tube.id} className="flex items-start gap-3 p-2 bg-background rounded border">
                                    {!isAccepted && (
                                      <div className="pt-1">
                                        <Checkbox checked={isChecked} onCheckedChange={() => toggleTube(tube.id)} />
                                      </div>
                                    )}
                                    <div className="flex items-center gap-2 min-w-[140px]">
                                      {getTubeColorHex(tube.tube_color) && (
                                        <span className="inline-block w-3 h-3 rounded-full border"
                                          style={{
                                            backgroundColor: getTubeColorHex(tube.tube_color),
                                            borderColor: getTubeColorHex(tube.tube_color) === "#ffffff" ? "#ccc" : getTubeColorHex(tube.tube_color),
                                          }} />
                                      )}
                                      <span className="font-medium text-sm">{tube.tube_type || "DEFAULT"}</span>
                                      {tube.suffix && <Badge variant="secondary" className="text-xs">{tube.suffix}</Badge>}
                                    </div>
                                    <div className="flex-1">
                                      <div className="text-xs text-muted-foreground mb-1">
                                        Sample UID: <span className="font-mono font-medium">{tube.sample_uid}</span>
                                        {tube.sample_type && <> • {tube.sample_type}</>}
                                      </div>
                                      <div className="flex flex-wrap gap-1">
                                        {(tube.test_names || []).map((name, j) => (
                                          <Badge key={j} variant="outline" className="text-xs">{name}</Badge>
                                        ))}
                                      </div>
                                    </div>
                                    {isAccepted && tube.accepted_at && (
                                      <Badge className="text-xs bg-green-100 text-green-700 border-green-300 whitespace-nowrap">
                                        {format(new Date(tube.accepted_at), "dd-MM-yyyy hh:mm a")}
                                      </Badge>
                                    )}
                                    <div className="flex gap-1" onClick={e => e.stopPropagation()}>
                                      <Button size="sm" variant="outline" className="h-7 text-xs" title="Reprint barcode"
                                        onClick={() => {
                                          printBarcodes(reg, [tube]);
                                          toast.success(`Reprinting barcode for ${tube.sample_uid}`);
                                        }}>
                                        <Printer className="h-3 w-3" />
                                      </Button>
                                      {!isAccepted && (
                                        <>
                                          <Button size="sm" variant="outline" className="h-7 text-xs"
                                            onClick={() => acceptMutation.mutate({ reg, tubeIds: [tube.id] })}
                                            disabled={acceptMutation.isPending}>
                                            <ShieldCheck className="h-3 w-3 mr-1" /> Accept
                                          </Button>
                                          <Button size="sm" variant="outline" className="h-7 text-xs text-destructive border-destructive/50"
                                            onClick={() => setRejectDialog({ open: true, reg, tubeIds: [tube.id] })}>
                                            <RotateCcw className="h-3 w-3 mr-1" /> Repeat
                                          </Button>
                                        </>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                              {expandTubes.length === 0 && (
                                <p className="text-sm text-muted-foreground">No tubes found</p>
                              )}
                              {reg.remarks && (
                                <div className="text-sm text-muted-foreground mt-1">
                                  <span className="font-medium">Remarks:</span> {reg.remarks}
                                </div>
                              )}
                            </div>
                            )}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 flex-wrap">
        <Select
          value={scanSampleType || ALL_TUBE_TYPES}
          onValueChange={(v) => {
            setScanSampleType(v === ALL_TUBE_TYPES ? "" : v);
            setSelectedTubes(new Set());
            focusScanInput();
          }}
          disabled={pendingSampleTypes.length === 0}
        >
          <SelectTrigger className="w-[280px]" aria-label="Tube type filter">
            {selectedSampleTypeOption ? (
              <span className="flex items-center gap-2 truncate">
                <SampleTypeColorDot color={selectedSampleTypeOption.tubeColor} />
                <span className="truncate">{selectedSampleTypeOption.key}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  ({selectedSampleTypeOption.count})
                </span>
              </span>
            ) : (
              <span className="flex items-center gap-2 truncate">
                <span className="truncate">All tubes</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  ({collectedTubes.length})
                </span>
              </span>
            )}
          </SelectTrigger>
          <SelectContent
            onCloseAutoFocus={(e) => {
              // Keep keyboard/scanner focus on the barcode field after picking a type.
              e.preventDefault();
              focusScanInput();
            }}
          >
            {pendingSampleTypes.length === 0 ? (
              <div className="px-2 py-1.5 text-sm text-muted-foreground">
                No collected samples waiting
              </div>
            ) : (
              <>
                <SelectItem value={ALL_TUBE_TYPES}>
                  <span className="flex items-center gap-2">
                    <span>All tubes</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      ({collectedTubes.length})
                    </span>
                  </span>
                </SelectItem>
                {pendingSampleTypes.map((opt) => (
                  <SelectItem key={opt.key} value={opt.key}>
                    <span className="flex items-center gap-2">
                      <SampleTypeColorDot color={opt.tubeColor} />
                      <span>{opt.key}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        ({opt.count})
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </>
            )}
          </SelectContent>
        </Select>
        <div className="relative flex-1 max-w-sm min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            ref={searchRef}
            placeholder={
              scanSampleType
                ? `Scan ${scanSampleType} invoice barcode to accept…`
                : "Select a tube type to scan, or browse All tubes…"
            }
            value={search}
            onChange={(e) => {
              const val = e.target.value;
              handleSearch(val);
              // Wedge scanners that do not send Enter: accept once the full barcode is in.
              queueBarcodeAutoAccept(val);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              // Read from the input node — scanner Enter often arrives before React state catches up.
              const val = (e.currentTarget.value || search).trim();
              if (!val) return;
              clearAutoScanTimer();
              if (looksLikeSampleBarcode(val)) {
                void handleBarcodeScan(val);
              } else {
                setDebouncedSearch(val);
              }
            }}
            className="pl-9"
          />
          <ScanBarcode className="absolute right-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        </div>
        <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer select-none whitespace-nowrap">
          <Checkbox
            checked={showOlderPending}
            onCheckedChange={(v) => setShowOlderPending(v === true)}
          />
          Show older pending
          <span className="text-xs hidden sm:inline">(beyond 30 days)</span>
        </label>
        <RefreshButton
          queryKeys={["sample_tubes_acceptance_pending", "sample_tubes_acceptance_accepted", "sample_acceptance_regs", "sample_acceptance_detail_tubes"]}
          className="ml-auto"
        />
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="pending">
            Pending Acceptance
            {pendingGroups.length > 0 && <Badge variant="secondary" className="ml-2 text-xs">{pendingGroups.length}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="accepted">
            Accepted
          </TabsTrigger>
        </TabsList>
        <TabsContent value="pending">{renderTable(pendingGroups, false, isLoading)}</TabsContent>
        <TabsContent value="accepted">
          {renderTable(acceptedGroups, true, isLoadingAccepted)}
          {hasMoreAccepted && (
            <div className="flex justify-center mt-4">
              <Button
                variant="outline"
                onClick={() => setAcceptedLimit((n) => n + ACCEPTED_PAGE_SIZE)}
              >
                Load {Math.min(ACCEPTED_PAGE_SIZE, totalAcceptedCount - acceptedLimit)} more
                <span className="ml-2 text-xs text-muted-foreground">
                  (showing {acceptedGroups.length} of {totalAcceptedCount})
                </span>
              </Button>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Reject / Repeat Collection Dialog */}
      <Dialog open={rejectDialog.open} onOpenChange={(o) => { if (!o) { setRejectDialog({ open: false, reg: null, tubeIds: [] }); setRejectRemarks(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request Repeat Collection</DialogTitle>
            <DialogDescription>
              Patient: <strong>{patientDisplayName(rejectDialog.reg)}</strong> ({rejectDialog.reg?.invoice_number})
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 p-2 rounded">
              <AlertTriangle className="h-4 w-4" />
              Sample will be sent back for re-collection.
            </div>
            <Textarea
              placeholder="Enter reason for repeat collection (e.g., hemolyzed, clotted, insufficient quantity)…"
              value={rejectRemarks} onChange={(e) => setRejectRemarks(e.target.value)} rows={3} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setRejectDialog({ open: false, reg: null, tubeIds: [] }); setRejectRemarks(""); }}>Cancel</Button>
            <Button variant="destructive" onClick={handleReject} disabled={rejectMutation.isPending}>
              <RotateCcw className="h-4 w-4 mr-1" /> Confirm Repeat
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default SampleAcceptance;
