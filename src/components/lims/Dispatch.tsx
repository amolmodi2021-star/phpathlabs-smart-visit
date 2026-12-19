import RefreshButton from "@/components/lims/RefreshButton";
import PageSizeSelect from "@/components/lims/PageSizeSelect";
import { useState, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { propagateRegistrationChange } from "@/lib/limsPropagation";
import { useLimsTabActive } from "@/lib/limsTabActive";
import SyncingOverlay from "./SyncingOverlay";
import { formatAgeGender } from "@/lib/ageGender";
import { patientDisplayName } from "@/lib/patientDisplayName";
import { getCurrentUserName } from "@/lib/auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLimsPipelineRealtime } from "@/hooks/useLimsPipelineRealtime";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { Calendar as DatePickerCalendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Search, Loader2, Send, Eye, Truck, Circle, Phone, Calendar as CalendarIcon, FileText, User, Clock, ChevronRight, ArrowLeft, Download } from "lucide-react";
import { toast } from "sonner";
import { format, startOfDay, endOfDay, subDays, isSameDay } from "date-fns";
import { cn } from "@/lib/utils";
import { expandRegistrationTests } from "@/lib/expandRegistrationTests";
import { deriveTestPipelineStatus, type PipelineTestStatus } from "@/lib/testPipelineStatus";
import { PATIENT_RESULTS_SELECT_DISPATCH } from "@/lib/patientResultsSelect";
import {
  fetchDispatchFilterIds,
  type DispatchListMode,
} from "@/lib/limsPendingCandidates";
import { shortIdsKey } from "@/lib/queryKeys";
import { useNewArrivalsBadge } from "@/hooks/useNewArrivalsBadge";
import NewBadge from "./NewBadge";
import { openReportForManualWhatsApp, queueApprovedReportWhatsApp, queueApprovedReportWhatsAppInFrame, tryQueueCachedReportWhatsApp } from "@/lib/dispatchReportWhatsApp";
import { registrationHasUnsentApprovedTests } from "@/lib/autoDispatchAllApproved";
import {
  applyDispatchSent,
  getDispatchSentVersion,
  isDispatchRowHidden,
  releaseDispatchSentIfListed,
  subscribeDispatchSent,
} from "@/lib/dispatchSentSignal";
import { ensureApprovedReportSnapshotHealed } from "@/lib/patientResultLookup";
import { maybeQueueGoogleReviewAfterDispatch } from "@/lib/googleReviewRequest";
import { dismissFailedWhatsAppConsoleJobs, dismissAllFailedWhatsAppConsoleJobs } from "@/lib/whatsappConsoleBridge";
import {
  dispatchDotFromRegStatus,
  readLimsPageSize,
  type LimsPageSize,
} from "@/lib/limsListPrefs";

const DISPATCH_LIST_SCROLL_KEY = "lims-dispatch-list-scroll";
const DISPATCH_UI_RESTORE_KEY = "lims-dispatch-ui-restore";

type DispatchUiRestore = {
  scrollTop: number;
  selectedPatientId: string | null;
  mobileShowDetail: boolean;
};

function readDispatchUiRestore(): DispatchUiRestore | null {
  try {
    const raw = sessionStorage.getItem(DISPATCH_UI_RESTORE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(DISPATCH_UI_RESTORE_KEY);
    const parsed = JSON.parse(raw) as DispatchUiRestore;
    return {
      scrollTop: Number(parsed.scrollTop) || 0,
      selectedPatientId: parsed.selectedPatientId || null,
      mobileShowDetail: !!parsed.mobileShowDetail,
    };
  } catch {
    return null;
  }
}
import { isHvChargeOnlyRegistration } from "@/lib/hvChargeOnly";
import InvoicePreview from "./InvoicePreview";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type TestStatus = PipelineTestStatus;

interface DispatchTest {
  testId: string;
  testName: string;
  status: TestStatus;
  results: any[];
  snipUrls: string[];
  collectedAt: string | null;
  acceptedAt: string | null;
  enteredAt: string | null;
  verifiedAt: string | null;
  approvedAt: string | null;
  dispatchedAt: string | null;
  registeredBy: string | null;
  collectedBy: string | null;
  acceptedBy: string | null;
  enteredBy: string | null;
  verifiedBy: string | null;
  approvedBy: string | null;
  dispatchedBy: string | null;
}

interface DispatchEntry {
  registration: any;
  tests: DispatchTest[];
  /** all_dispatched = every active test dispatched (blue); all_done = every report approved (green) */
  completionStatus: "all_done" | "all_dispatched" | "partial" | "all_pending" | "cancelled";
  approvedCount: number;
  pendingCount: number;
  dispatchedCount: number;
  cancelledCount: number;
  /** Home visit charge-only invoice — no reports, send invoice only. */
  hvChargeOnly?: boolean;
}

/** Full DispatchEntry for one registration from detail arrays (results/tubes/snips). */
function buildFullDispatchEntry(
  reg: any,
  allResults: any[],
  allTubes: any[],
  allSnips: any[],
  testsMap: Record<string, any>,
): DispatchEntry {
  if (isHvChargeOnlyRegistration(reg)) {
    const hvc = Number(reg.home_visit_charges || 0);
    return {
      registration: reg,
      hvChargeOnly: true,
      tests: [{
        testId: "__hv_charge__",
        testName: hvc > 0 ? `Home Visit Charge (₹${hvc})` : "Home Visit Charge",
        status: "registered" as TestStatus,
        results: [],
        snipUrls: [],
        collectedAt: null,
        acceptedAt: null,
        enteredAt: null,
        verifiedAt: null,
        approvedAt: null,
        dispatchedAt: null,
        registeredBy: reg.registered_by || null,
        collectedBy: null,
        acceptedBy: null,
        enteredBy: null,
        verifiedBy: null,
        approvedBy: null,
        dispatchedBy: null,
      }],
      completionStatus: "all_dispatched",
      approvedCount: 0,
      pendingCount: 0,
      dispatchedCount: 0,
      cancelledCount: 0,
    };
  }

  const tests = (reg.tests || []) as any[];
  const cancelledIds = new Set(((reg.cancelled_tests || []) as any[]).map((t: any) => t.test_id || t.id).filter(Boolean));
  const billCancelled = !!reg.bill_cancelled;
  const leafIds = new Set<string>();
  for (const tb of allTubes) {
    if (tb.registration_id !== reg.id) continue;
    const ids = Array.isArray(tb.test_ids) ? tb.test_ids : [];
    ids.forEach((id: string) => leafIds.add(id));
  }
  const expandedTests = expandRegistrationTests(tests, leafIds, testsMap);

  const dispatchTests: DispatchTest[] = [];
  for (const t of expandedTests) {
    const testInfo = testsMap[t.test_id] || {};
    const isCancelled = billCancelled || cancelledIds.has(t.test_id);
    const testResults = allResults.filter((r: any) => r.registration_id === reg.id && r.test_id === t.test_id);
    const snip = allSnips.find((s: any) => s.registration_id === reg.id && s.test_id === t.test_id);
    const tube = allTubes.find((tb: any) => tb.registration_id === reg.id && Array.isArray(tb.test_ids) && tb.test_ids.includes(t.test_id));

    const status: TestStatus = deriveTestPipelineStatus({
      isCancelled,
      isOutsourcedMaster: !!testInfo.is_outsourced,
      isRepeat: Array.isArray(reg.repeat_tests) && reg.repeat_tests.some((x: any) => (x?.test_id || x) === t.test_id),
      hasNoParameters: false,
      tube: tube ? { status: tube.status || (tube.accepted_at ? "accepted" : tube.collected_at ? "collected" : tube.status) } : null,
      resultStatuses: testResults.map((r: any) => String(r.status || "")),
      snip: snip
        ? {
            outsource_status: snip.outsource_status,
            result_mode: snip.result_mode,
            snip_image_urls: snip.snip_image_urls,
            composed_pdf_url: snip.composed_pdf_url,
          }
        : null,
    });

    const snipUrls = snip && Array.isArray(snip.snip_image_urls) && snip.snip_image_urls.filter(Boolean).length > 0
      ? snip.snip_image_urls.filter(Boolean)
      : (snip?.result_mode === "snip" && snip?.snip_image_url ? [snip.snip_image_url] : []);
    const composedPdfUrl = typeof snip?.composed_pdf_url === "string" && snip.composed_pdf_url ? snip.composed_pdf_url : null;
    const approvedResults = testResults.filter((r: any) => r.status === "approved");

    const collectedAt = tube?.collected_at || null;
    const acceptedAt = tube?.accepted_at || null;
    // Only count results that have actually left Results Entry (ignore pending stubs).
    const progressedResults = testResults.filter((r: any) =>
      ["entered", "results_entered", "verified", "approved", "dispatched"].includes(String(r.status || "")),
    );
    const getEarliest = (field: string, rows: any[] = progressedResults) => {
      const vals = rows.map((r: any) => r[field]).filter(Boolean);
      return vals.length > 0 ? vals.sort()[0] : null;
    };
    const getFirstBy = (field: string, rows: any[] = progressedResults) => {
      const vals = rows.map((r: any) => r[field]).filter(Boolean);
      return vals.length > 0 ? vals[0] : null;
    };

    let enteredAt = getEarliest("entered_at");
    let verifiedAt = getEarliest("verified_at");
    let approvedAtTs = getEarliest("approved_at");
    let dispatchedAtTs = getEarliest("dispatched_at");
    let enteredBy = getFirstBy("entered_by");
    let verifiedBy = getFirstBy("verified_by");
    let approvedBy = getFirstBy("approved_by");
    let dispatchedBy = getFirstBy("dispatched_by");
    if (snip && !isCancelled) {
      const snipStatus = String(snip.outsource_status || "");
      const urls = Array.isArray(snip.snip_image_urls) ? snip.snip_image_urls.filter(Boolean) : [];
      const mode = String(snip.result_mode || "").toLowerCase();
      const hasComposed = !!composedPdfUrl;
      const isVisualMode = mode === "snip" || mode === "image" || mode === "pdf" || urls.length > 0 || hasComposed;
      const hasVisual = urls.length > 0 || hasComposed;
      // "sent" / "pending" = transferred to lab only — NOT Results Entered.
      const snipEntered =
        ["results_entered", "results_saved", "verified", "approved", "dispatched"].includes(snipStatus) &&
        (!isVisualMode || hasVisual || !!snip.entered_at);

      if (snipEntered) {
        enteredAt = enteredAt || snip.entered_at || snip.updated_at || null;
        enteredBy = enteredBy || snip.entered_by || null;
      }
      if (["verified", "approved", "dispatched"].includes(snipStatus)) {
        verifiedAt = verifiedAt || snip.verified_at || snip.updated_at || null;
        verifiedBy = verifiedBy || snip.verified_by || null;
      }
      if (["approved", "dispatched"].includes(snipStatus)) {
        approvedAtTs = approvedAtTs || snip.approved_at || snip.updated_at || null;
        approvedBy = approvedBy || snip.approved_by || null;
      }
      if (snipStatus === "dispatched") {
        dispatchedAtTs = dispatchedAtTs || snip.dispatched_at || snip.updated_at || null;
        dispatchedBy = dispatchedBy || snip.dispatched_by || null;
      }
    }

    dispatchTests.push({
      testId: t.test_id,
      testName: t.test_name || testInfo.test_name || "Unknown",
      status,
      results: approvedResults,
      snipUrls: status === "approved" ? snipUrls : [],
      collectedAt,
      acceptedAt,
      enteredAt,
      verifiedAt,
      approvedAt: approvedAtTs,
      dispatchedAt: dispatchedAtTs,
      registeredBy: reg.registered_by || null,
      collectedBy: tube?.collected_by || null,
      acceptedBy: tube?.accepted_by || null,
      enteredBy,
      verifiedBy,
      approvedBy,
      dispatchedBy,
    });
  }

  const cancelledCount = dispatchTests.filter((t) => t.status === "cancelled").length;
  const approvedCount = dispatchTests.filter((t) => t.status === "approved").length;
  const dispatchedCount = dispatchTests.filter((t) => t.status === "dispatched").length;
  const pendingCount = dispatchTests.filter((t) => t.status !== "approved" && t.status !== "dispatched" && t.status !== "cancelled").length;
  const activeCount = dispatchTests.length - cancelledCount;

  let completionStatus: DispatchEntry["completionStatus"] = "all_pending";
  if (billCancelled || (dispatchTests.length > 0 && cancelledCount === dispatchTests.length)) {
    completionStatus = "cancelled";
  } else if (activeCount > 0 && dispatchedCount === activeCount) {
    completionStatus = "all_dispatched";
  } else if (activeCount > 0 && approvedCount + dispatchedCount === activeCount) {
    completionStatus = "all_done";
  } else if (dispatchedCount > 0 || approvedCount > 0) {
    completionStatus = "partial";
  }

  return {
    registration: reg,
    tests: dispatchTests,
    completionStatus,
    approvedCount,
    pendingCount,
    dispatchedCount,
    cancelledCount,
  };
}

function registeredWhatsAppDigits(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  if (digits.length > 10) return digits.slice(-10);
  return digits;
}

const Dispatch = () => {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const tabActive = useLimsTabActive();
  useLimsPipelineRealtime("dispatch");
  const restoredUiRef = useRef<DispatchUiRestore | null>(readDispatchUiRestore());
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const listScrollTopRef = useRef(restoredUiRef.current?.scrollTop ?? 0);
  /** Dedupe snapshot heals when View Report starts one and Generate / Dispatch All await it. */
  const snapshotHealByReg = useRef(new Map<string, Promise<number>>());

  const startApprovedSnapshotHeal = (registrationId: string) => {
    if (!registrationId) return Promise.resolve(0);
    const existing = snapshotHealByReg.current.get(registrationId);
    if (existing) return existing;
    const pending = ensureApprovedReportSnapshotHealed(supabase, registrationId)
      .catch((err) => {
        console.warn("approved_reports heal skipped", err);
        return 0;
      })
      .finally(() => {
        snapshotHealByReg.current.delete(registrationId);
      });
    snapshotHealByReg.current.set(registrationId, pending);
    return pending;
  };
  const [search, setSearch] = useState("");
  /** all = lean date-range list; filters = pending / all-approved / partially-approved. */
  const [listMode, setListMode] = useState<DispatchListMode>("all");
  const [dateFrom, setDateFrom] = useState<Date>(startOfDay(subDays(new Date(), 7)));
  const [dateTo, setDateTo] = useState<Date>(endOfDay(new Date()));
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(
    () => restoredUiRef.current?.selectedPatientId ?? null,
  );
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [sendAllProgress, setSendAllProgress] = useState<{ current: number; total: number } | null>(null);
  const sendAllRunning = useRef(false);
  const [viewSnipImages, setViewSnipImages] = useState<string[] | null>(null);
  const [reportSelectEntry, setReportSelectEntry] = useState<DispatchEntry | null>(null);
  const [selectedTestIds, setSelectedTestIds] = useState<Set<string>>(new Set());
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [mobileShowDetail, setMobileShowDetail] = useState(
    () => restoredUiRef.current?.mobileShowDetail ?? false,
  );
  const [pageSize, setPageSize] = useState<LimsPageSize>(() => readLimsPageSize(10));
  const [dispatchPage, setDispatchPage] = useState(0);
  /** After Today: Current board lists every matching patient (no page chunking). */
  const [showAllForDay, setShowAllForDay] = useState(false);
  const [dueBlockEntry, setDueBlockEntry] = useState<DispatchEntry | null>(null);
  const [invoiceReg, setInvoiceReg] = useState<any | null>(null);
  const [sendToEntry, setSendToEntry] = useState<DispatchEntry | null>(null);
  const [sendToPhone, setSendToPhone] = useState("");
  const [sendBillReg, setSendBillReg] = useState<any | null>(null);
  const [sendBillPhone, setSendBillPhone] = useState("");
  const [billQueue, setBillQueue] = useState<{ reg: any; phone: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 400);
    return () => clearTimeout(t);
  }, [search]);

  const skipFilterSelectionReset = useRef(!!restoredUiRef.current?.selectedPatientId);
  useEffect(() => {
    setDispatchPage(0);
    if (skipFilterSelectionReset.current) {
      skipFilterSelectionReset.current = false;
      return;
    }
    setSelectedPatientId(null);
  }, [debouncedSearch, dateFrom, dateTo, listMode, pageSize, showAllForDay]);

  const persistListScroll = (scrollTop: number) => {
    listScrollTopRef.current = scrollTop;
    try {
      sessionStorage.setItem(DISPATCH_LIST_SCROLL_KEY, String(scrollTop));
    } catch {
      /* ignore */
    }
  };

  const saveDispatchUiForReturn = () => {
    const payload: DispatchUiRestore = {
      scrollTop: listScrollRef.current?.scrollTop ?? listScrollTopRef.current,
      selectedPatientId,
      mobileShowDetail,
    };
    listScrollTopRef.current = payload.scrollTop;
    try {
      sessionStorage.setItem(DISPATCH_UI_RESTORE_KEY, JSON.stringify(payload));
      sessionStorage.setItem(DISPATCH_LIST_SCROLL_KEY, String(payload.scrollTop));
    } catch {
      /* ignore */
    }
  };

  const {
    data: filteredDispatchIds = [] as string[],
    isLoading: loadingIds,
    isPlaceholderData: idsPlaceholder,
    dataUpdatedAt: idsUpdatedAt,
  } = useQuery({
    queryKey: [
      "dispatch_filtered_ids",
      listMode,
      debouncedSearch,
      dateFrom.toISOString(),
      dateTo.toISOString(),
    ],
    enabled: tabActive,
    queryFn: async (): Promise<string[]> => {
      return await fetchDispatchFilterIds(listMode, debouncedSearch, {
        dateFromIso: dateFrom.toISOString(),
        dateToIso: dateTo.toISOString(),
      });
    },
    // Keep previous results only while paging/searching within the same filter mode.
    // Crossing modes must not leave pending patients on All/Partial Approved.
    placeholderData: (previousData, previousQuery) => {
      const prevMode = previousQuery?.queryKey?.[1];
      if (prevMode !== listMode) return undefined;
      return previousData;
    },
    staleTime: 120_000,
  });

  const dispatchSentVersion = useSyncExternalStore(
    subscribeDispatchSent,
    getDispatchSentVersion,
    getDispatchSentVersion,
  );
  useEffect(() => {
    releaseDispatchSentIfListed(listMode, filteredDispatchIds, idsUpdatedAt);
  }, [listMode, filteredDispatchIds, idsUpdatedAt]);

  const dispatchCount = filteredDispatchIds.length;
  const todayRange =
    listMode === "all" &&
    showAllForDay &&
    isSameDay(dateFrom, dateTo) &&
    isSameDay(dateFrom, new Date());
  const effectivePageSize = todayRange
    ? Math.max(pageSize, dispatchCount || pageSize)
    : pageSize;
  const totalPages = Math.max(1, Math.ceil(dispatchCount / effectivePageSize) || 1);
  const safePage = Math.min(dispatchPage, totalPages - 1);
  const pageIds = useMemo(
    () => filteredDispatchIds.slice(safePage * effectivePageSize, safePage * effectivePageSize + effectivePageSize),
    [filteredDispatchIds, safePage, effectivePageSize],
  );
  const pageKey = shortIdsKey(pageIds, "dp");

  const { data: registrationsRaw = [], isLoading: loadingRegs } = useQuery({
    queryKey: ["dispatch_regs", listMode, pageKey, effectivePageSize, safePage],
    enabled: tabActive && pageIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from("patient_registrations")
        .select("id, invoice_number, patient_name, title, mobile_number, umr_number, status, is_stat, tests, cancelled_tests, visit_type, gender, dob, age_text, created_at, updated_at, bill_cancelled, registered_by, due_amount, pickup_point_id, home_visit_charges, hv_charge_only, paid_amount, final_amount, payments, gross_amount, discount_amount, net_amount, completing_phlebo_name, address, doctor_name, email, channel_id")
        .in("id", pageIds);
      const order = new Map(pageIds.map((id, i) => [id, i]));
      return ((data || []) as any[]).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    },
    staleTime: 120_000,
  });

  // Disabled queries keep last cached rows — force empty when the filter resolved to none.
  const registrations =
    !idsPlaceholder && filteredDispatchIds.length === 0 ? [] : registrationsRaw;

  const listLoading = (loadingIds && !idsPlaceholder) || (pageIds.length > 0 && loadingRegs);
  const regIds = registrations.map((r: any) => r.id);
  const regKey = shortIdsKey(regIds, "d");

  const invoiceNumbers = useMemo(
    () => registrations.map((r: any) => String(r.invoice_number || "").trim()).filter(Boolean),
    [registrations],
  );

  const { data: failedWaJobs = [] } = useQuery({
    queryKey: ["dispatch_failed_wa_outbox", regKey],
    enabled: tabActive && regIds.length > 0,
    queryFn: async () => {
      const cols = "id, kind, registration_id, invoice_number, phone, last_error, attempts, status";
      const [byReg, byInv] = await Promise.all([
        supabase
          .from("whatsapp_console_outbox" as any)
          .select(cols)
          .eq("status", "failed")
          .in("registration_id", regIds),
        invoiceNumbers.length
          ? supabase
              .from("whatsapp_console_outbox" as any)
              .select(cols)
              .eq("status", "failed")
              .in("invoice_number", invoiceNumbers)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      const map = new Map<string, any>();
      for (const row of [...((byReg.data as any[]) || []), ...((byInv.data as any[]) || [])]) {
        if (row?.id) map.set(row.id, row);
      }
      return [...map.values()];
    },
    staleTime: 120_000,
  });

  const failedWaByRegId = useMemo(() => {
    const byReg = new Map<string, any[]>();
    const invToReg = new Map<string, string>();
    for (const reg of registrations as any[]) {
      if (reg?.invoice_number) invToReg.set(String(reg.invoice_number), reg.id);
    }
    for (const job of failedWaJobs as any[]) {
      const regId =
        job.registration_id ||
        (job.invoice_number ? invToReg.get(String(job.invoice_number)) : null);
      if (!regId) continue;
      const list = byReg.get(regId) || [];
      list.push(job);
      byReg.set(regId, list);
    }
    return byReg;
  }, [failedWaJobs, registrations]);

  const { data: testsMap = {} } = useQuery({
    queryKey: ["results_tests_map", "with_outsourced"],
    queryFn: async () => {
      const { data } = await supabase.from("tests").select("id, test_name, is_outsourced");
      const map: Record<string, any> = {};
      (data || []).forEach((t: any) => { map[t.id] = t; });
      return map;
    },
    enabled: tabActive,
    staleTime: 600_000,
  });

  const { data: creditPickupIds = [] } = useQuery({
    queryKey: ["dispatch_credit_pickup_points"],
    queryFn: async () => {
      const { data } = await supabase.from("pickup_points").select("id, billing_type").eq("billing_type", "credit");
      return (data || []).map((p: any) => p.id) as string[];
    },
    enabled: tabActive,
    staleTime: 600_000,
  });
  const creditPickupSet = useMemo(() => new Set(creditPickupIds), [creditPickupIds]);
  const isPaymentBlocked = (reg: any) => {
    if (!reg) return false;
    if ((reg.due_amount ?? 0) <= 0) return false;
    if (reg.pickup_point_id && creditPickupSet.has(reg.pickup_point_id)) return false;
    return true;
  };

  // ─── Detail queries: only for the selected registration ───
  const detailEnabled = tabActive && !!selectedPatientId;

  const { data: detailResults = [], isFetched: detailResultsFetched, isLoading: loadingDetailResults } = useQuery({
    queryKey: ["dispatch_detail_results", selectedPatientId],
    enabled: detailEnabled,
    queryFn: async () => {
      const { data } = await supabase
        .from("patient_results")
        .select(PATIENT_RESULTS_SELECT_DISPATCH)
        .eq("registration_id", selectedPatientId!);
      return (data || []) as any[];
    },
    staleTime: 60_000,
  });

  const { data: detailTubes = [], isFetched: detailTubesFetched, isLoading: loadingDetailTubes } = useQuery({
    queryKey: ["dispatch_detail_tubes", selectedPatientId],
    enabled: detailEnabled,
    queryFn: async () => {
      const { ensureRegistrationSampleTubes } = await import("@/lib/ensureRegistrationSampleTubes");
      const { recalculateRegistrationStatus } = await import("@/lib/limsStatus");
      try {
        const heal = await ensureRegistrationSampleTubes(selectedPatientId!);
        if (heal.inserted > 0) {
          await recalculateRegistrationStatus(selectedPatientId!);
          qc.invalidateQueries({ queryKey: ["dispatch_regs"] });
        }
      } catch (e) {
        console.warn("Could not ensure sample tubes before dispatch detail:", e);
      }
      const { data } = await supabase
        .from("sample_tubes")
        .select("id, registration_id, test_ids, collected_at, accepted_at, status, collected_by, accepted_by")
        .eq("registration_id", selectedPatientId!);
      return (data || []) as any[];
    },
    staleTime: 60_000,
  });

  const { data: detailSnips = [], isFetched: detailSnipsFetched, isLoading: loadingDetailSnips } = useQuery({
    queryKey: ["dispatch_detail_snips", selectedPatientId],
    enabled: detailEnabled,
    queryFn: async () => {
      const { data } = await supabase
        .from("outsourced_test_snips")
        .select("id, registration_id, test_id, outsourced_parameter_ids, outsource_status, outsourced_lab_name, result_mode, snip_image_urls, composed_pdf_url, updated_at, sent_at, entered_at, entered_by, verified_at, verified_by, approved_at, approved_by, dispatched_at, dispatched_by")
        .eq("registration_id", selectedPatientId!);
      return (data || []) as any[];
    },
    staleTime: 60_000,
  });

  const { data: detailHeld = false, isFetched: detailHeldFetched, isLoading: loadingDetailHeld } = useQuery({
    queryKey: ["dispatch_detail_held", selectedPatientId],
    enabled: detailEnabled,
    queryFn: async () => {
      const { data } = await supabase
        .from("approved_reports")
        .select("registration_id")
        .eq("is_held", true)
        .eq("registration_id", selectedPatientId!)
        .limit(1);
      return (data || []).length > 0;
    },
    staleTime: 60_000,
  });

  const detailLoading =
    detailEnabled &&
    (loadingDetailResults || loadingDetailTubes || loadingDetailSnips || loadingDetailHeld ||
      !detailResultsFetched || !detailTubesFetched || !detailSnipsFetched || !detailHeldFetched);

  const selectedReg = useMemo(() => {
    const row = registrations.find((r: any) => r.id === selectedPatientId) || null;
    if (row && isDispatchRowHidden(row.id, listMode)) return null;
    return row;
  }, [registrations, selectedPatientId, listMode, dispatchSentVersion]);

  /** Full entry for detail panel — only when detail data is ready. */
  const selectedEntry = useMemo(() => {
    if (!selectedPatientId || !selectedReg) return null;
    if (detailLoading) return null;
    return buildFullDispatchEntry(selectedReg, detailResults, detailTubes, detailSnips, testsMap);
  }, [selectedPatientId, selectedReg, detailLoading, detailResults, detailTubes, detailSnips, testsMap]);

  /** Lightweight list cards — registrations only (no results/tubes/snips). */
  const listEntries = useMemo(() => {
    const rows: DispatchEntry[] = registrations.filter((reg: any) => !isDispatchRowHidden(reg.id, listMode)).map((reg: any) => {
      // Keep selected row in sync with the detail panel (reg.status cache can lag after Dispatch All).
      const completionStatus: DispatchEntry["completionStatus"] =
        selectedEntry && selectedEntry.registration.id === reg.id
          ? selectedEntry.completionStatus
          : reg.bill_cancelled
            ? "cancelled"
            : dispatchDotFromRegStatus(reg.status);
      return {
        registration: reg,
        tests: [],
        completionStatus,
        approvedCount: 0,
        pendingCount: 0,
        dispatchedCount: 0,
        cancelledCount: 0,
      } as DispatchEntry;
    });
    return [...rows].sort((a, b) => {
      const aCancelled = a.completionStatus === "cancelled" ? 1 : 0;
      const bCancelled = b.completionStatus === "cancelled" ? 1 : 0;
      if (aCancelled !== bCancelled) return aCancelled - bCancelled;
      const aActivestat = a.registration.is_stat && a.completionStatus !== "all_done" && a.completionStatus !== "all_dispatched" && a.completionStatus !== "cancelled" ? 1 : 0;
      const bActivestat = b.registration.is_stat && b.completionStatus !== "all_done" && b.completionStatus !== "all_dispatched" && b.completionStatus !== "cancelled" ? 1 : 0;
      if (bActivestat !== aActivestat) return bActivestat - aActivestat;
      return String(b.registration.invoice_number || "").localeCompare(String(a.registration.invoice_number || ""));
    });
  }, [registrations, selectedEntry, listMode, dispatchSentVersion]);

  // All Approved: only show approved + already-dispatched tests (hide anything not yet approved).
  const selectedDetailTests = useMemo(() => {
    if (!selectedEntry) return [] as DispatchTest[];
    if (listMode !== "all_approved") return selectedEntry.tests;
    return selectedEntry.tests.filter(
      (t) => t.status === "approved" || t.status === "dispatched" || t.status === "cancelled",
    );
  }, [selectedEntry, listMode]);

  const dispatchRegIds = useMemo(
    () =>
      listEntries
        .filter((e) => e.completionStatus !== "all_dispatched" && e.completionStatus !== "cancelled")
        .map((e) => e.registration.id),
    [listEntries],
  );
  const { isNew: isNewArrival, markSeen: markArrivalSeen } = useNewArrivalsBadge("dispatch", dispatchRegIds);

  // Do not auto-open a patient — detail fetch only on user click (egress).
  useEffect(() => {
    if (listLoading) return;
    if (selectedPatientId && !listEntries.find((e) => e.registration.id === selectedPatientId)) {
      setSelectedPatientId(null);
      if (isMobile) setMobileShowDetail(false);
    }
  }, [listEntries, selectedPatientId, isMobile, listLoading]);

  // Restore list scroll after returning from report (component remount).
  useEffect(() => {
    if (listLoading) return;
    const y = listScrollTopRef.current;
    if (y <= 0) return;
    const el = listScrollRef.current;
    if (!el) return;
    const apply = () => {
      el.scrollTop = y;
    };
    apply();
    const t = window.setTimeout(apply, 50);
    return () => window.clearTimeout(t);
  }, [listLoading, listEntries.length, dispatchPage, listMode]);

  const refreshKeys = useMemo(
    () => [
      "dispatch_filtered_ids",
      "dispatch_regs",
      "dispatch_detail_results",
      "dispatch_detail_tubes",
      "dispatch_detail_snips",
      "dispatch_detail_held",
      "dispatch_failed_wa_outbox",
      "dispatch_held_reports",
      "dispatch_all_results",
      "dispatch_all_snips",
      "dispatch_all_tubes",
    ],
    [],
  );

  const markAsDispatched = async (
    entry: DispatchEntry,
    opts?: { batch?: boolean },
  ): Promise<"sent" | "skip" | "fail"> => {
    const batch = !!opts?.batch;
    const reg = entry.registration;
    if (sendAllRunning.current && !batch) {
      toast.message("Send all is still sending reports.");
      return "skip";
    }
    if (isPaymentBlocked(reg)) {
      if (!batch) setDueBlockEntry(entry);
      return "skip";
    }
    const blockBecauseStale = async (kind: "sent" | "inflight" | "unknown") => {
      let refreshed = false;
      try {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["dispatch_filtered_ids"] }),
          qc.invalidateQueries({ queryKey: ["dispatch_regs"] }),
          qc.invalidateQueries({ queryKey: ["dispatch_detail_results", reg.id] }),
          qc.invalidateQueries({ queryKey: ["dispatch_detail_snips", reg.id] }),
        ]);
        refreshed = true;
      } catch {
        refreshed = false;
      }
      if (kind === "sent") applyDispatchSent(qc, reg.id, true);
      else if (kind === "inflight") applyDispatchSent(qc, reg.id, false);
      const lead =
        kind === "sent"
          ? "This report was already sent."
          : kind === "inflight"
            ? "This report is already being sent from another screen."
            : "Could not confirm this report's status.";
      const follow = refreshed
        ? "The list has been refreshed."
        : "Please refresh the screen and try again.";
      toast.message(`${lead} ${follow}`);
    };

    const stillUnsent = await registrationHasUnsentApprovedTests(reg.id);
    if (!stillUnsent) {
      await blockBecauseStale("sent");
      void supabase.from("lims_dispatch_notify" as any).insert({ registration_id: reg.id, fully_sent: true });
      return "skip";
    }
    const claim = await (supabase as any).rpc("lims_claim_dispatch_send", {
      p_registration_id: reg.id,
      p_ready_since: new Date().toISOString(),
      p_actor: getCurrentUserName() || "staff",
    });
    if (claim.error) {
      await blockBecauseStale("unknown");
      return "skip";
    }
    if (claim.data !== true) {
      const stillThere = await registrationHasUnsentApprovedTests(reg.id);
      await blockBecauseStale(stillThere ? "inflight" : "sent");
      return "skip";
    }
    const claimedSend = !claim.error && claim.data === true;
    let finishedClaim = false;
    const releaseClaim = (ok: boolean) => {
      if (!claimedSend || finishedClaim) return;
      finishedClaim = true;
      void (supabase as any).rpc("lims_finish_dispatch_send", {
        p_registration_id: reg.id,
        p_ok: ok,
      });
    };

    const phone = String(reg.mobile_number || "").replace(/\D/g, "").slice(-10);
    if (phone.length !== 10) {
      releaseClaim(false);
      if (!batch) toast.error("No valid mobile number — cannot dispatch via WhatsApp");
      return "skip";
    }

    const reportable = entry.tests.filter((t) => t.status === "approved" || t.status === "dispatched");
    const testIds = reportable.map((t) => t.testId);
    if (testIds.length === 0) {
      releaseClaim(false);
      if (!batch) toast.error("No reports available to dispatch");
      return "skip";
    }

    if (!batch) setActionKey(`${reg.id}||dispatch`);
    try {
      if (!batch) toast.message("Queuing report PDF for WhatsApp…");
      // approved_reports.test_results ← create/backfill from live approved rows
      await startApprovedSnapshotHeal(reg.id);
      const pendingNames = entry.tests
        .filter((t) => t.status !== "approved" && t.status !== "dispatched")
        .map((t) => t.testName);
      const cached = await tryQueueCachedReportWhatsApp({
        registrationId: reg.id,
        testIds,
        phone,
        patientName: patientDisplayName(reg),
        invoiceNumber: (reg as any).invoice_number,
        pendingReportNames: pendingNames,
      });
      const queued = cached ?? await (batch ? queueApprovedReportWhatsAppInFrame : queueApprovedReportWhatsApp)({
        registrationId: reg.id,
        testIds,
        pendingReportNames: pendingNames,
      });
      if (!queued.ok) {
        throw new Error(queued.error || "Failed to queue report WhatsApp");
      }
      const fullySent = !entry.tests.some((t) => t.status !== "approved" && t.status !== "dispatched");
      applyDispatchSent(qc, reg.id, fullySent);
      void supabase.from("lims_dispatch_notify" as any).insert({
        registration_id: reg.id,
        fully_sent: fullySent,
      });

      const now = new Date().toISOString();
      const dispatcher = getCurrentUserName();
      await supabase.from("patient_results").update({
        status: "dispatched",
        dispatched_at: now,
        dispatched_by: dispatcher,
      } as any).eq("registration_id", reg.id).in("status", ["approved", "dispatched"]).in("test_id", testIds);
      await supabase.from("outsourced_test_snips").update({
        outsource_status: "dispatched",
        dispatched_at: now,
        dispatched_by: dispatcher,
      } as any).eq("registration_id", reg.id).in("outsource_status", ["approved", "dispatched"]).in("test_id", testIds);
      const stillPending = entry.tests.some((t) => t.status !== "approved" && t.status !== "dispatched");
      if (!stillPending) {
        await supabase.from("patient_registrations").update({ status: "dispatched" } as any).eq("id", reg.id);
      }
      releaseClaim(true);

      // Flip Approved → Dispatched in the open detail panel immediately (before refetch).
      const dispatchedTestIds = new Set(testIds);
      qc.setQueryData(["dispatch_detail_results", reg.id], (old: any[] | undefined) => {
        if (!Array.isArray(old)) return old;
        return old.map((row) =>
          dispatchedTestIds.has(row.test_id) && (row.status === "approved" || row.status === "dispatched")
            ? { ...row, status: "dispatched", dispatched_at: now, dispatched_by: dispatcher }
            : row,
        );
      });
      qc.setQueryData(["dispatch_detail_snips", reg.id], (old: any[] | undefined) => {
        if (!Array.isArray(old)) return old;
        return old.map((row) =>
          dispatchedTestIds.has(row.test_id) &&
          (row.outsource_status === "approved" || row.outsource_status === "dispatched")
            ? {
                ...row,
                outsource_status: "dispatched",
                dispatched_at: now,
                dispatched_by: dispatcher,
              }
            : row,
        );
      });
      // Patch every cached list page (exact key can miss when pageSize / page change).
      const nextRegStatus = stillPending ? "partially_dispatched" : "dispatched";
      qc.setQueriesData({ queryKey: ["dispatch_regs"] }, (old: unknown) => {
        if (!Array.isArray(old)) return old;
        return old.map((r: any) => (r?.id === reg.id ? { ...r, status: nextRegStatus } : r));
      });

      await propagateRegistrationChange(qc, reg.id, ["dispatch", "doctor_approval"]);
      // Ensure list status refetch completes (invalidate alone was leaving stale orange dots).
      await qc.refetchQueries({ queryKey: ["dispatch_regs"], type: "active" });
      const failed = failedWaByRegId.get(reg.id) || [];
      if (failed.length) {
        await dismissFailedWhatsAppConsoleJobs(failed.map((j: any) => j.id));
        await qc.invalidateQueries({ queryKey: ["dispatch_failed_wa_outbox"] });
      }
      let reviewNote = "";
      try {
        const review = await maybeQueueGoogleReviewAfterDispatch({
          registration: reg,
          tests: entry.tests,
          dispatchingTestIds: testIds,
          dispatchedAt: new Date(now),
          hvChargeOnly: entry.hvChargeOnly,
        });
        if (review.queued) reviewNote = " Google review request will be sent in 5 minutes.";
      } catch (reviewErr) {
        console.warn("google review queue skipped", reviewErr);
      }
      if (!batch) {
        toast.success(`Dispatched & queued WhatsApp for ${patientDisplayName(reg)}`, {
          description: (cached?.fromCache
            ? `Sent instantly from cache → ${phone}`
            : `Report PDF sending to ${phone} via WhatsApp Console`) + reviewNote,
        });
      }
      return "sent";
    } catch (err: any) {
      releaseClaim(false);
      if (!batch) toast.error(err.message || "Dispatch failed");
      else toast.error(`${patientDisplayName(reg)}: ${err.message || "Dispatch failed"}`);
      return "fail";
    } finally {
      if (!batch) setActionKey(null);
    }
  };

  const loadDispatchEntry = async (registrationId: string): Promise<DispatchEntry | null> => {
    const regSelect = "id, invoice_number, patient_name, title, mobile_number, umr_number, status, is_stat, tests, cancelled_tests, repeat_tests, visit_type, gender, dob, age_text, created_at, updated_at, bill_cancelled, registered_by, due_amount, pickup_point_id, home_visit_charges, hv_charge_only, paid_amount, final_amount, payments, gross_amount, discount_amount, net_amount, completing_phlebo_name, address, doctor_name, email, channel_id";
    const [{ data: reg }, { data: results }, { data: tubes }, { data: snips }] = await Promise.all([
      supabase.from("patient_registrations").select(regSelect).eq("id", registrationId).maybeSingle(),
      supabase.from("patient_results").select(PATIENT_RESULTS_SELECT_DISPATCH).eq("registration_id", registrationId),
      supabase.from("sample_tubes").select("id, registration_id, test_ids, collected_at, accepted_at, status, collected_by, accepted_by").eq("registration_id", registrationId),
      supabase.from("outsourced_test_snips").select("id, registration_id, test_id, outsourced_parameter_ids, outsource_status, outsourced_lab_name, result_mode, snip_image_urls, composed_pdf_url, updated_at, sent_at, entered_at, entered_by, verified_at, verified_by, approved_at, approved_by, dispatched_at, dispatched_by").eq("registration_id", registrationId),
    ]);
    if (!reg) return null;
    return buildFullDispatchEntry(reg, results || [], tubes || [], snips || [], testsMap);
  };

  const sendAllApproved = async () => {
    if (sendAllRunning.current) return;
    const ids = filteredDispatchIds.filter((id) => !isDispatchRowHidden(id, "all_approved"));
    if (ids.length === 0) return;
    sendAllRunning.current = true;
    let sent = 0;
    let skipped = 0;
    let failed = 0;
    setSendAllProgress({ current: 1, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i++) {
        setSendAllProgress({ current: i + 1, total: ids.length });
        const entry = await loadDispatchEntry(ids[i]);
        if (!entry || entry.hvChargeOnly || entry.approvedCount === 0) {
          skipped += 1;
          continue;
        }
        const result = await markAsDispatched(entry, { batch: true });
        if (result === "sent") sent += 1;
        else if (result === "fail") failed += 1;
        else skipped += 1;
        if (result === "sent" && i < ids.length - 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
        }
      }
    } finally {
      sendAllRunning.current = false;
      setSendAllProgress(null);
    }
    const parts = [`Sent ${sent}`];
    if (skipped) parts.push(`skipped ${skipped}`);
    if (failed) parts.push(`failed ${failed}`);
    toast.success(`Send all finished — ${parts.join(", ")}`, {
      description: "Collect later and not-collected tests were left out of each report.",
    });
  };

  const openSendToDialog = (entry: DispatchEntry) => {
    if (isPaymentBlocked(entry.registration)) {
      setDueBlockEntry(entry);
      return;
    }
    const reportable = entry.tests.filter((t) => t.status === "approved" || t.status === "dispatched");
    if (reportable.length === 0) {
      toast.error("No reports available to send");
      return;
    }
    setSendToPhone(registeredWhatsAppDigits(entry.registration.mobile_number));
    setSendToEntry(entry);
  };

  /** Queue another copy of the report. Works after dispatch, any number of times, and does not change status. */
  const sendReportsToNumber = async (entry: DispatchEntry, rawPhone: string) => {
    const reg = entry.registration;
    if (isPaymentBlocked(reg)) {
      setDueBlockEntry(entry);
      return;
    }
    const phone = String(rawPhone || "").replace(/\D/g, "");
    if (phone.length !== 10) {
      toast.error("Mobile number must be exactly 10 digits");
      return;
    }

    const reportable = entry.tests.filter((t) => t.status === "approved" || t.status === "dispatched");
    const testIds = reportable.map((t) => t.testId);
    if (testIds.length === 0) {
      toast.error("No reports available to send");
      return;
    }

    setActionKey(`${reg.id}||sendTo`);
    setSendToEntry(null);
    try {
      toast.message("Generating report PDF for WhatsApp…");
      await startApprovedSnapshotHeal(reg.id);
      const pendingNames = entry.tests
        .filter((t) => t.status !== "approved" && t.status !== "dispatched")
        .map((t) => t.testName);
      const cached = await tryQueueCachedReportWhatsApp({
        registrationId: reg.id,
        testIds,
        phone,
        patientName: patientDisplayName(reg),
        invoiceNumber: (reg as any).invoice_number,
        pendingReportNames: pendingNames,
      });
      const queued = cached ?? await queueApprovedReportWhatsApp({
        registrationId: reg.id,
        testIds,
        pendingReportNames: pendingNames,
        phone,
      });
      if (!queued.ok) {
        throw new Error(queued.error || "Failed to queue report WhatsApp");
      }
      const failed = failedWaByRegId.get(reg.id) || [];
      if (failed.length) {
        await dismissFailedWhatsAppConsoleJobs(failed.map((j: any) => j.id));
        await qc.invalidateQueries({ queryKey: ["dispatch_failed_wa_outbox"] });
      }
      toast.success(`Report queued for WhatsApp — ${patientDisplayName(reg)}`, {
        description: `Sending to ${phone} via WhatsApp Console`,
      });
    } catch (err: any) {
      toast.error(err.message || "Send to number failed");
    } finally {
      setActionKey(null);
    }
  };

  const getStatusBadge = (status: TestStatus) => {
    switch (status) {
      case "registered": return <Badge variant="outline" className="text-[10px]">Registered</Badge>;
      case "sample_collected": return <Badge variant="outline" className="text-[10px] border-orange-400 text-orange-600">Collected</Badge>;
      case "sample_accepted": return <Badge variant="outline" className="text-[10px] border-yellow-500 text-yellow-700">Accepted</Badge>;
      case "outsourced": return <Badge variant="outline" className="text-[10px] border-purple-500 text-purple-700">Outsourced</Badge>;
      case "collect_later": return <Badge variant="outline" className="text-[10px] border-sky-500 text-sky-700">Collect later</Badge>;
      case "repeat_collection": return <Badge variant="outline" className="text-[10px] border-rose-500 text-rose-700">Repeat</Badge>;
      case "results_entered": return <Badge className="text-[10px] bg-indigo-500">Entered</Badge>;
      case "verified": return <Badge className="text-[10px] bg-purple-600">Verified</Badge>;
      case "approved": return <Badge className="text-[10px] bg-green-600">Approved</Badge>;
      case "dispatched": return <Badge className="text-[10px] bg-blue-600">Dispatched</Badge>;
      case "cancelled": return <Badge variant="destructive" className="text-[10px]">Cancelled</Badge>;
    }
  };

  const getCompletionDot = (status: DispatchEntry["completionStatus"]) => {
    switch (status) {
      case "all_dispatched": return <Circle className="h-3 w-3 fill-blue-600 text-blue-600" />;
      case "all_done": return <Circle className="h-3 w-3 fill-green-500 text-green-500" />;
      case "partial": return <Circle className="h-3 w-3 fill-amber-500 text-amber-500" />;
      case "all_pending": return <Circle className="h-3 w-3 fill-red-500 text-red-500" />;
      case "cancelled": return <Circle className="h-3 w-3 fill-slate-400 text-slate-400" />;
    }
  };

  const openReportSelectDialog = (entry: DispatchEntry) => {
    const reportableTests = entry.tests.filter((t) => t.status === "approved" || t.status === "dispatched");
    setSelectedTestIds(new Set(reportableTests.map((t) => t.testId)));
    setReportSelectEntry(entry);
    void startApprovedSnapshotHeal(entry.registration.id);
  };

  const reportableTests = reportSelectEntry?.tests.filter((t) => t.status === "approved" || t.status === "dispatched") || [];
  const allReportableSelected = reportableTests.length > 0 && reportableTests.every((t) => selectedTestIds.has(t.testId));

  const toggleTestSelection = (testId: string) => {
    setSelectedTestIds((prev) => {
      const next = new Set(prev);
      if (next.has(testId)) next.delete(testId); else next.add(testId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allReportableSelected) setSelectedTestIds(new Set());
    else setSelectedTestIds(new Set(reportableTests.map((t) => t.testId)));
  };

  const handleGenerateReport = async () => {
    if (!reportSelectEntry || selectedTestIds.size === 0) return;
    const regId = reportSelectEntry.registration.id;
    const queryParam = Array.from(selectedTestIds).join(",");
    await startApprovedSnapshotHeal(regId);
    saveDispatchUiForReturn();
    setReportSelectEntry(null);
    navigate(`/lims/report/${regId}?tests=${encodeURIComponent(queryParam)}`, {
      state: { from: "dispatch" },
    });
  };

  const downloadAndSendManually = async (entry: DispatchEntry) => {
    const failed = failedWaByRegId.get(entry.registration.id) || [];
    const reportable = entry.tests.filter((t) => t.status === "approved" || t.status === "dispatched");
    const testIds = reportable.map((t) => t.testId);
    if (testIds.length === 0) {
      toast.error("No report PDF available to download");
      return;
    }
    setActionKey(`${entry.registration.id}||manualWa`);
    try {
      await startApprovedSnapshotHeal(entry.registration.id);
      const opened = openReportForManualWhatsApp({
        registrationId: entry.registration.id,
        testIds,
        pendingReportNames: entry.tests
          .filter((t) => t.status !== "approved" && t.status !== "dispatched")
          .map((t) => t.testName),
      });
      if (!opened.ok) throw new Error(opened.error || "Could not open report download");
      if (failed.length) {
        await dismissFailedWhatsAppConsoleJobs(failed.map((j: any) => j.id));
        await qc.invalidateQueries({ queryKey: ["dispatch_failed_wa_outbox"] });
      }
      toast.success("Downloading PDF");
    } catch (err: any) {
      toast.error(err.message || "Download failed");
    } finally {
      setActionKey(null);
    }
  };

  const clearAllFailedWaBadges = async () => {
    setActionKey("clear_failed_wa");
    try {
      const res = await dismissAllFailedWhatsAppConsoleJobs("cleared_all_failed_badges");
      if (!res.ok) throw new Error(res.error || "Clear failed");
      await qc.invalidateQueries({ queryKey: ["dispatch_failed_wa_outbox"] });
      toast.success(res.cleared ? `Cleared ${res.cleared} failed WhatsApp badge${res.cleared === 1 ? "" : "s"}` : "No failed WhatsApp badges to clear");
    } catch (err: any) {
      toast.error(err.message || "Could not clear failed badges");
    } finally {
      setActionKey(null);
    }
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "—";
    try { return format(new Date(dateStr), "dd MMM yyyy, hh:mm a"); } catch { return dateStr; }
  };

  const showingFrom = dispatchCount === 0 ? 0 : safePage * effectivePageSize + 1;
  const showingTo = Math.min((safePage + 1) * effectivePageSize, dispatchCount);

  const goToToday = () => {
    setListMode("all");
    setDateFrom(startOfDay(new Date()));
    setDateTo(endOfDay(new Date()));
    setShowAllForDay(true);
    setDispatchPage(0);
    setSelectedPatientId(null);
  };

  const toggleFilterMode = (mode: Exclude<DispatchListMode, "all">) => {
    setShowAllForDay(false);
    setListMode((prev) => (prev === mode ? "all" : mode));
  };

  return (
    <div className="space-y-3">
      <SyncingOverlay target="dispatch" visibleIds={regIds} />
      <div className="flex flex-wrap items-center gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-9 gap-1.5 text-sm font-normal">
              <CalendarIcon className="h-3.5 w-3.5" />
              {format(dateFrom, "dd MMM yyyy")}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0 z-50" align="start">
            <DatePickerCalendar
              mode="single"
              selected={dateFrom}
              onSelect={(d) => {
                if (!d) return;
                setShowAllForDay(false);
                setDateFrom(startOfDay(d));
              }}
              initialFocus
              className={cn("p-3 pointer-events-auto")}
            />
          </PopoverContent>
        </Popover>
        <span className="text-sm text-muted-foreground">To</span>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-9 gap-1.5 text-sm font-normal">
              <CalendarIcon className="h-3.5 w-3.5" />
              {format(dateTo, "dd MMM yyyy")}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0 z-50" align="start">
            <DatePickerCalendar
              mode="single"
              selected={dateTo}
              onSelect={(d) => {
                if (!d) return;
                setShowAllForDay(false);
                setDateTo(endOfDay(d));
              }}
              initialFocus
              className={cn("p-3 pointer-events-auto")}
            />
          </PopoverContent>
        </Popover>
        <Button variant="ghost" size="sm" className="text-xs" onClick={goToToday}>Today</Button>
        <div className="flex items-center rounded-md border p-0.5 gap-0.5 flex-wrap">
          <Button
            type="button"
            size="sm"
            variant={listMode === "pending_dispatch" ? "default" : "ghost"}
            className="h-7 text-xs px-2.5"
            onClick={() => toggleFilterMode("pending_dispatch")}
          >
            Pending
          </Button>
          <Button
            type="button"
            size="sm"
            variant={listMode === "all_approved" ? "default" : "ghost"}
            className="h-7 text-xs px-2.5"
            onClick={() => toggleFilterMode("all_approved")}
          >
            All Approved
          </Button>
          {listMode === "all_approved" && filteredDispatchIds.some((id) => !isDispatchRowHidden(id, "all_approved")) && (
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs px-2.5 gap-1"
              disabled={!!sendAllProgress}
              onClick={() => void sendAllApproved()}
            >
              {sendAllProgress ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Sending {sendAllProgress.current} of {sendAllProgress.total}
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Send all
                </>
              )}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={listMode === "partially_approved" ? "default" : "ghost"}
            className="h-7 text-xs px-2.5"
            onClick={() => toggleFilterMode("partially_approved")}
          >
            Partially Approved
          </Button>
        </div>
        {failedWaJobs.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs text-destructive border-destructive/40"
            disabled={actionKey === "clear_failed_wa"}
            onClick={() => void clearAllFailedWaBadges()}
          >
            {actionKey === "clear_failed_wa" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Clear failed badges
          </Button>
        )}
        <RefreshButton queryKeys={refreshKeys} className="ml-auto" />
        <PageSizeSelect value={pageSize} onChange={(n) => { setShowAllForDay(false); setPageSize(n); setDispatchPage(0); }} />
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {dispatchCount === 0
            ? "0 records"
            : todayRange
              ? `Showing all ${dispatchCount} for today`
              : `Showing ${showingFrom}–${showingTo} of ${dispatchCount}`}
        </span>
        <Button variant="outline" size="sm" disabled={safePage <= 0} onClick={() => setDispatchPage((p) => Math.max(0, p - 1))}>
          Prev
        </Button>
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          Page {safePage + 1} / {totalPages}
        </span>
        <Button variant="outline" size="sm" disabled={safePage >= totalPages - 1 || dispatchCount === 0} onClick={() => setDispatchPage((p) => p + 1)}>
          Next
        </Button>
      </div>

      <p className="text-[11px] text-muted-foreground -mt-1">
        {listMode === "all"
          ? todayRange
            ? "Today — all patients registered today (lean list)."
            : "Date range — lean patient list. Click a filter to narrow; click again to clear."
          : listMode === "pending_dispatch"
            ? "Pending — at least one test not yet dispatched (any status). Includes due bills."
            : listMode === "all_approved"
              ? "All Approved — every collected test is approved or already dispatched, with at least one still to send. Tests not collected yet, including collect later, are left out of the report. Includes due bills."
              : "Partially Approved — at least one approved (not dispatched) test, and other tests still incomplete. Includes due bills."}
      </p>

      {(
        <div className={cn("flex gap-3", isMobile && "flex-col")} style={{ height: "calc(100vh - 180px)" }}>
          {/* LEFT PANEL — Patient List (keep mounted on mobile so scroll position survives Back) */}
          <Card
            className={cn(
              "flex flex-col overflow-hidden",
              isMobile ? "w-full" : "w-[380px] shrink-0",
              isMobile && mobileShowDetail && "hidden",
            )}
          >
              <div className="p-3 border-b">
                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input placeholder="Search name, mobile, invoice..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8 h-9 text-sm" />
                </div>
              </div>
              <div
                ref={listScrollRef}
                className="flex-1 min-h-0 overflow-y-auto"
                onScroll={(e) => persistListScroll(e.currentTarget.scrollTop)}
              >
                {listLoading ? (
                  <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                ) : listEntries.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground px-3">
                    <Truck className="h-10 w-10 mx-auto mb-3 opacity-30" />
                    <p className="text-sm font-medium">
                      {listMode === "all"
                        ? "No patients in this date range"
                        : listMode === "pending_dispatch"
                          ? "No pending bills"
                          : listMode === "all_approved"
                            ? "No fully approved bills"
                            : "No partially approved bills"}
                    </p>
                    <p className="text-xs">
                      {listMode === "all"
                        ? "Adjust dates or search to find patients"
                        : "Widen the date range, clear the filter, or search by invoice"}
                    </p>
                  </div>
                ) : (
                <div className="divide-y">
                  {listEntries.map((entry) => {
                    const reg = entry.registration;
                    const isSelected = selectedPatientId === reg.id;
                    const showHeld = isSelected && detailHeld && entry.completionStatus !== "cancelled";
                    return (
                      <div
                        key={reg.id}
                        className={`px-3 py-2.5 cursor-pointer transition-colors hover:bg-muted/50 ${isSelected ? "bg-primary/5 border-l-2 border-l-primary" : "border-l-2 border-l-transparent"}`}
                        onClick={() => { markArrivalSeen(reg.id); setSelectedPatientId(reg.id); if (isMobile) setMobileShowDetail(true); }}
                      >
                        <div className="flex items-start gap-2">
                          <div className="mt-1 shrink-0">{getCompletionDot(entry.completionStatus)}</div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {reg.is_stat && entry.completionStatus !== "all_done" && entry.completionStatus !== "all_dispatched" && entry.completionStatus !== "cancelled" && <span className="relative flex h-2 w-2 shrink-0"><span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75" /><span className="relative inline-flex rounded-full h-2 w-2 bg-destructive" /></span>}
                              <span className={cn("font-semibold text-sm truncate tracking-wide", entry.completionStatus === "cancelled" && "line-through text-muted-foreground")}>{reg.invoice_number}</span>
                              <NewBadge show={isNewArrival(reg.id) && entry.completionStatus !== "all_dispatched"} />
                              {entry.completionStatus === "cancelled" && <Badge variant="destructive" className="text-[10px] px-1 py-0">Cancelled</Badge>}
                              {entry.hvChargeOnly && <Badge variant="outline" className="text-[10px] px-1 py-0 border-sky-500 text-sky-700">HV Charge</Badge>}
                              {showHeld && <Badge variant="outline" className="text-[10px] px-1 py-0 border-amber-500 text-amber-700">Held</Badge>}
                            </div>
                            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                              <span className={cn("text-xs text-muted-foreground truncate", entry.completionStatus === "cancelled" && "line-through")}>{patientDisplayName(reg)}</span>
                              <Badge variant="outline" className="text-[10px] font-mono shrink-0 px-1 py-0">{formatAgeGender(reg.dob, reg.gender, reg.age_text)}</Badge>
                            </div>
                            <div className="flex items-center gap-2 mt-0.5">
                              <span className="text-xs text-muted-foreground flex items-center gap-1"><Phone className="h-3 w-3" />{reg.mobile_number}</span>
                            </div>
                            <div className="flex items-center justify-between mt-0.5">
                              <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                                <CalendarIcon className="h-3 w-3" />
                                {formatDate(reg.created_at)}
                              </span>
                            </div>
                            {reg.due_amount > 0 && (
                              <Badge variant={isPaymentBlocked(reg) ? "destructive" : "secondary"} className="mt-1 text-[10px] px-1.5 py-0">
                                DUE ₹{reg.due_amount}{!isPaymentBlocked(reg) ? " · CREDIT" : ""}
                              </Badge>
                            )}
                            {(failedWaByRegId.get(reg.id) || []).length > 0 && (
                              <Badge variant="destructive" className="mt-1 text-[10px] px-1.5 py-0">
                                WhatsApp Sending failed
                              </Badge>
                            )}
                          </div>
                          {isMobile && <ChevronRight className="h-4 w-4 text-muted-foreground mt-2 shrink-0" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}
              </div>
            </Card>

          {/* RIGHT PANEL — Selected Patient Details */}
          {(!isMobile || mobileShowDetail) && (
            <Card className={cn("flex flex-col overflow-hidden", isMobile ? "w-full flex-1" : "flex-1")}>
              {detailLoading ? (
                <div className="flex-1 flex items-center justify-center text-muted-foreground">
                  <Loader2 className="h-8 w-8 animate-spin" />
                </div>
              ) : selectedEntry ? (
                <>
                  {/* Patient header */}
                  <div className="p-4 border-b bg-muted/20">
                    <div className={cn("flex items-start justify-between gap-3", isMobile && "flex-col")}>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          {isMobile && (
                            <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setMobileShowDetail(false)}>
                              <ArrowLeft className="h-4 w-4" />
                            </Button>
                          )}
                          <FileText className="h-5 w-5 text-muted-foreground shrink-0" />
                          <h3 className={cn("font-semibold", isMobile ? "text-base" : "text-lg", selectedEntry.completionStatus === "cancelled" && "line-through text-muted-foreground")}>{selectedEntry.registration.invoice_number}</h3>
                          {selectedEntry.hvChargeOnly && (
                            <Badge variant="outline" className="text-[10px] border-sky-500 text-sky-700">HV Charge Only</Badge>
                          )}
                          {selectedEntry.completionStatus === "cancelled" && <Badge variant="destructive" className="text-[10px]">Cancelled</Badge>}
                          {detailHeld && selectedEntry.completionStatus !== "cancelled" && <Badge variant="outline" className="text-[10px] border-amber-500 text-amber-700">Held</Badge>}
                          {selectedEntry.registration.is_stat && selectedEntry.completionStatus !== "all_done" && selectedEntry.completionStatus !== "all_dispatched" && selectedEntry.completionStatus !== "cancelled" && <Badge variant="destructive" className="text-[10px]">STAT</Badge>}
                          {getCompletionDot(selectedEntry.completionStatus)}
                        </div>
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className={cn("text-sm text-muted-foreground", selectedEntry.completionStatus === "cancelled" && "line-through")}>{patientDisplayName(selectedEntry.registration)}</span>
                          <Badge variant="outline" className="text-xs font-mono">{formatAgeGender(selectedEntry.registration.dob, selectedEntry.registration.gender, selectedEntry.registration.age_text)}</Badge>
                        </div>
                        <div className={cn("flex items-center gap-4 mt-1 text-sm text-muted-foreground flex-wrap", isMobile && "gap-2 text-xs")}>
                          <span className="flex items-center gap-1"><Phone className="h-3.5 w-3.5" />{selectedEntry.registration.mobile_number}</span>
                          {selectedEntry.registration.umr_number && <span>UMR: {selectedEntry.registration.umr_number}</span>}
                          {!isMobile && <span className="flex items-center gap-1"><CalendarIcon className="h-3.5 w-3.5" />{formatDate(selectedEntry.registration.created_at)}</span>}
                        </div>
                      </div>
                      {selectedEntry.registration.due_amount > 0 && (
                        <Badge variant={isPaymentBlocked(selectedEntry.registration) ? "destructive" : "secondary"} className="text-xs px-2 py-1 shrink-0">
                          DUE ₹{selectedEntry.registration.due_amount}{!isPaymentBlocked(selectedEntry.registration) ? " · CREDIT" : ""}
                        </Badge>
                      )}
                    </div>
                    {(failedWaByRegId.get(selectedEntry.registration.id) || []).length > 0 && (
                      <div className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 space-y-2">
                        <p className="text-sm font-semibold text-destructive">WhatsApp Sending failed</p>
                        <p className="text-xs text-muted-foreground">
                          The number may not be registered on WhatsApp. Download the report PDF and send it manually.
                        </p>
                        {selectedEntry.tests.some((t) => t.status === "approved" || t.status === "dispatched") && (
                          <Button
                            size="sm"
                            variant="destructive"
                            className="gap-1 h-8"
                            disabled={actionKey === `${selectedEntry.registration.id}||manualWa`}
                            onClick={() => void downloadAndSendManually(selectedEntry)}
                          >
                            {actionKey === `${selectedEntry.registration.id}||manualWa` ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Download className="h-4 w-4" />
                            )}
                            Download PDF
                          </Button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-2 flex-wrap mt-3">
                      {selectedEntry.hvChargeOnly ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1"
                            disabled
                            title="No lab reports for home visit charge only"
                          >
                            <Eye className="h-4 w-4" /> View Report
                          </Button>
                          <Button
                            size="sm"
                            className="gap-1"
                            onClick={() => setInvoiceReg(selectedEntry.registration)}
                          >
                            <Send className="h-4 w-4" /> Send Invoice
                          </Button>
                        </>
                      ) : (
                        <>
                      {selectedEntry.tests.some((t) => t.status === "approved" || t.status === "dispatched") && (
                        <Button size="sm" variant="outline" className="gap-1" disabled={isPaymentBlocked(selectedEntry.registration)} onClick={() => openReportSelectDialog(selectedEntry)}>
                          <Eye className="h-4 w-4" /> View Report
                        </Button>
                      )}
                      {(selectedEntry.approvedCount > 0 || selectedEntry.dispatchedCount > 0) && (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="gap-1"
                            disabled={
                              actionKey === `${selectedEntry.registration.id}||sendTo` ||
                              isPaymentBlocked(selectedEntry.registration)
                            }
                            onClick={() => openSendToDialog(selectedEntry)}
                          >
                            {actionKey === `${selectedEntry.registration.id}||sendTo` ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Phone className="h-4 w-4" />
                            )}
                            Send to
                          </Button>
                          <Button
                            size="sm"
                            className="gap-1"
                            disabled={
                              selectedEntry.approvedCount === 0 ||
                              actionKey === `${selectedEntry.registration.id}||dispatch`
                            }
                            title={
                              selectedEntry.approvedCount === 0
                                ? "All available reports are already dispatched"
                                : undefined
                            }
                            onClick={() => markAsDispatched(selectedEntry)}
                          >
                            {actionKey === `${selectedEntry.registration.id}||dispatch` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Dispatch All
                          </Button>
                        </>
                      )}
                      {selectedEntry.completionStatus !== "cancelled" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1"
                          onClick={() => {
                            setSendBillPhone(String(selectedEntry.registration.mobile_number || "").replace(/\D/g, ""));
                            setSendBillReg(selectedEntry.registration);
                          }}
                        >
                          <Send className="h-4 w-4" /> Send Bill
                        </Button>
                      )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Test details list with audit trail */}
                  <ScrollArea className="flex-1">
                    <div className="p-4 space-y-3">
                      <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
                        Tests ({selectedDetailTests.length})
                      </div>
                      {selectedDetailTests.map((test) => {
                        const testKey = `${selectedEntry.registration.id}||${test.testId}`;

                        const auditSteps = [
                          { label: "Registered", timestamp: selectedEntry.registration.created_at, by: test.registeredBy || "—" },
                          { label: "Sample Collected", timestamp: test.collectedAt, by: test.collectedBy },
                          { label: "Sample Accepted", timestamp: test.acceptedAt, by: test.acceptedBy },
                          { label: "Results Entered", timestamp: test.enteredAt, by: test.enteredBy },
                          { label: "Verified", timestamp: test.verifiedAt, by: test.verifiedBy },
                          { label: "Approved", timestamp: test.approvedAt, by: test.approvedBy },
                          { label: "Dispatched", timestamp: test.dispatchedAt, by: test.dispatchedBy },
                        ];

                        return (
                          <Collapsible key={testKey} className="border rounded-lg bg-background">
                            <div className={cn("flex items-center justify-between px-4 py-3", isMobile && "flex-wrap gap-2 px-3 py-2")}>
                              <div className="flex items-center gap-2 min-w-0">
                                <CollapsibleTrigger className="flex items-center gap-2 group cursor-pointer text-left">
                                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
                                  <span className={cn("font-medium text-sm", test.status === "cancelled" && "line-through text-muted-foreground")}>{test.testName}</span>
                                </CollapsibleTrigger>
                              </div>
                              <div className={cn("flex items-center gap-1.5 shrink-0", isMobile && "flex-wrap w-full justify-end")}>
                                {test.status === "approved" && test.snipUrls.length > 0 && (
                                  <Button size="sm" variant="ghost" className="h-8 text-xs gap-1" disabled={isPaymentBlocked(selectedEntry.registration)} onClick={() => setViewSnipImages(test.snipUrls)}>
                                    <Eye className="h-3.5 w-3.5" /> Snip
                                  </Button>
                                )}
                                {(() => {
                                  const startTime = test.collectedAt;
                                  const endTime = test.dispatchedAt;
                                  if (startTime) {
                                    const start = new Date(startTime).getTime();
                                    const end = endTime ? new Date(endTime).getTime() : Date.now();
                                    const diffMs = end - start;
                                    const totalMins = Math.floor(diffMs / 60000);
                                    const hrs = Math.floor(totalMins / 60);
                                    const mins = totalMins % 60;
                                    const label = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
                                    return (
                                      <Badge variant="outline" className={`text-xs px-2 py-0.5 h-6 font-mono ${endTime ? "border-emerald-500 text-emerald-700 bg-emerald-50" : "border-sky-400 text-sky-600 bg-sky-50"}`}>
                                        <Clock className="h-3 w-3 mr-1" />{label}
                                      </Badge>
                                    );
                                  }
                                  return null;
                                })()}
                                {getStatusBadge(test.status)}
                              </div>
                            </div>
                            <CollapsibleContent>
                              <div className="px-4 py-2.5 border-t">
                                <div className="space-y-1">
                                  {auditSteps.map((step, idx) => {
                                    const isDone = !!step.timestamp;
                                    return (
                                      <div key={idx} className={cn("grid items-center gap-1 py-0.5", isMobile ? "grid-cols-[20px_110px_1fr_1fr]" : "grid-cols-[24px_150px_1fr_1fr]")}>
                                        <div className="flex justify-center">
                                          {isDone ? (
                                            <div className="h-2.5 w-2.5 rounded-full bg-green-500" />
                                          ) : (
                                            <div className="h-2.5 w-2.5 rounded-full border-2 border-muted-foreground/30" />
                                          )}
                                        </div>
                                        <span className={`text-xs ${isDone ? "text-foreground font-medium" : "text-muted-foreground"}`}>
                                          {step.label}
                                        </span>
                                        <span className={`text-xs ${isDone ? "text-muted-foreground" : "text-muted-foreground/40"}`}>
                                          {isDone ? formatDate(step.timestamp) : "—"}
                                        </span>
                                        <span className={`text-xs ${isDone && step.by ? "text-primary font-medium" : "text-muted-foreground/40"}`}>
                                          {isDone && step.by ? `by ${step.by}` : ""}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </CollapsibleContent>
                          </Collapsible>
                        );
                      })}
                    </div>
                  </ScrollArea>
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center text-muted-foreground">
                  <div className="text-center">
                    <User className="h-12 w-12 mx-auto mb-3 opacity-30" />
                    <p className="text-sm">Select a patient to view details</p>
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {invoiceReg && (
        <InvoicePreview
          data={invoiceReg}
          open={!!invoiceReg}
          onClose={() => setInvoiceReg(null)}
          autoQueueWhatsApp
        />
      )}

      {billQueue && (
        <InvoicePreview
          data={billQueue.reg}
          open
          whatsappPhone={billQueue.phone}
          autoQueueWhatsApp
          onClose={() => setBillQueue(null)}
        />
      )}

      {/* Snip viewer dialog */}
      <Dialog open={!!viewSnipImages} onOpenChange={(open) => { if (!open) setViewSnipImages(null); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Outsourced Result — Snipped Images</DialogTitle></DialogHeader>
          <div className="space-y-4">{viewSnipImages?.map((url, idx) => (<div key={idx} className="border rounded-lg overflow-hidden"><img src={url} alt={`Snip page ${idx + 1}`} className="w-full object-contain" /></div>))}</div>
        </DialogContent>
      </Dialog>

      {/* Report select dialog */}
      <Dialog open={!!reportSelectEntry} onOpenChange={(open) => { if (!open) setReportSelectEntry(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Select Tests for Report</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <label className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted/50 cursor-pointer border-b pb-2">
              <input type="checkbox" checked={allReportableSelected} onChange={toggleSelectAll} className="h-4 w-4 rounded border-input" />
              <span className="font-medium text-sm">Select All ({reportableTests.length} tests)</span>
            </label>
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {reportableTests.map((test) => (
                <label key={test.testId} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted/50 cursor-pointer">
                  <input type="checkbox" checked={selectedTestIds.has(test.testId)} onChange={() => toggleTestSelection(test.testId)} className="h-4 w-4 rounded border-input" />
                  <span className="text-sm">{test.testName}</span>
                  {getStatusBadge(test.status)}
                </label>
              ))}
            </div>
            <Button className="w-full" disabled={selectedTestIds.size === 0 || isPaymentBlocked(reportSelectEntry?.registration)} onClick={handleGenerateReport}>
              <Eye className="h-4 w-4 mr-1" /> Generate Report ({selectedTestIds.size} test{selectedTestIds.size !== 1 ? "s" : ""})
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!sendBillReg}
        onOpenChange={(open) => {
          if (!open) {
            setSendBillReg(null);
            setSendBillPhone("");
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Send bill to number</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {sendBillReg && (
              <p className="text-sm text-muted-foreground">
                {patientDisplayName(sendBillReg)}
                {sendBillReg.invoice_number ? ` · ${sendBillReg.invoice_number}` : ""}
              </p>
            )}
            <div className="space-y-1.5">
              <label htmlFor="dispatch-send-bill-phone" className="text-sm font-medium">
                WhatsApp number
              </label>
              <Input
                id="dispatch-send-bill-phone"
                inputMode="numeric"
                autoFocus
                placeholder="10-digit mobile"
                value={sendBillPhone}
                onChange={(e) => setSendBillPhone(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !sendBillReg) return;
                  e.preventDefault();
                  const digits = sendBillPhone.replace(/\D/g, "");
                  if (digits.length !== 10) return;
                  setBillQueue({ reg: sendBillReg, phone: digits });
                  setSendBillReg(null);
                  setSendBillPhone("");
                }}
              />
              <p className="text-xs text-muted-foreground">
                {sendBillPhone.replace(/\D/g, "").length === 10
                  ? "Registered number is filled in. Edit it if the bill should go somewhere else."
                  : "Enter exactly 10 digits."}
              </p>
            </div>
            <div className="flex gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSendBillReg(null);
                  setSendBillPhone("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="gap-1"
                disabled={sendBillPhone.replace(/\D/g, "").length !== 10}
                onClick={() => {
                  const digits = sendBillPhone.replace(/\D/g, "");
                  if (!sendBillReg || digits.length !== 10) return;
                  setBillQueue({ reg: sendBillReg, phone: digits });
                  setSendBillReg(null);
                  setSendBillPhone("");
                }}
              >
                <Phone className="h-4 w-4" />
                Send
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Send to alternate WhatsApp number */}
      <Dialog
        open={!!sendToEntry}
        onOpenChange={(open) => {
          if (!open) {
            setSendToEntry(null);
            setSendToPhone("");
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Send report to number</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {sendToEntry && (
              <p className="text-sm text-muted-foreground">
                {patientDisplayName(sendToEntry.registration)}
                {sendToEntry.registration.invoice_number
                  ? ` · ${sendToEntry.registration.invoice_number}`
                  : ""}
              </p>
            )}
            <div className="space-y-1.5">
              <label htmlFor="dispatch-send-to-phone" className="text-sm font-medium">
                WhatsApp number
              </label>
              <Input
                id="dispatch-send-to-phone"
                inputMode="numeric"
                autoFocus
                placeholder="10-digit mobile"
                maxLength={15}
                value={sendToPhone}
                onChange={(e) => setSendToPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && sendToEntry) {
                    e.preventDefault();
                    void sendReportsToNumber(sendToEntry, sendToPhone);
                  }
                }}
              />
              <p className="text-xs text-muted-foreground">
                The registered number is filled in. Change it to send to someone else. This can be used again after the report is dispatched, as many times as you need. Dispatch status is not changed.
              </p>
            </div>
            <div className="flex gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSendToEntry(null);
                  setSendToPhone("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="gap-1"
                disabled={!sendToEntry || sendToPhone.replace(/\D/g, "").length !== 10}
                onClick={() => sendToEntry && void sendReportsToNumber(sendToEntry, sendToPhone)}
              >
                <Phone className="h-4 w-4" />
                Send
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!dueBlockEntry} onOpenChange={(open) => { if (!open) setDueBlockEntry(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Payment due — cannot dispatch</AlertDialogTitle>
            <AlertDialogDescription>
              {dueBlockEntry
                ? `${patientDisplayName(dueBlockEntry.registration)} has a due amount of ₹${Number(dueBlockEntry.registration.due_amount || 0).toLocaleString("en-IN")}. Collect payment before dispatching reports.`
                : "Collect payment before dispatching reports."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => setDueBlockEntry(null)}>OK</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default Dispatch;
