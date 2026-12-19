import { useState, useMemo, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { Search, X, Save, Printer, Send, ChevronDown, ChevronUp, AlertTriangle, RotateCcw } from "lucide-react";
import { getTests, TestItem } from "@/lib/tests";
import { getCurrentUserName } from "@/lib/auth";
import { getAllSelectableTests } from "@/lib/allSelectableTests";
import { buildSampleTubeGroups } from "@/lib/sampleTubeGrouping";
import { registerPatientAtomic } from "@/lib/registerPatientAtomic";
import { canSaveHvChargeOnly } from "@/lib/hvChargeOnly";
import { useParamConflictHighlight } from "@/hooks/useParamConflictHighlight";
import { useLimsTabActive } from "@/lib/limsTabActive";
import SelectedTestContentsButton from "@/components/lims/SelectedTestContentsButton";
import InvoicePreview from "./InvoicePreview";
import PatientSelectDialog, { type PatientPick } from "./PatientSelectDialog";
import DoctorAutocomplete, { ensureDoctor } from "./DoctorAutocomplete";
import { EstimateReturnHistory } from "@/components/EstimateReturnPanel";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { isoToDmy, maskDmyDob, normalizeGender, normalizeTitle, genderFromTitle, PATIENT_TITLES, toDateInputValue } from "@/lib/normalizePatientFields";
import {
  clearRegistrationDraft,
  loadRegistrationDraft,
  saveRegistrationDraft,
  type RegistrationDraft,
} from "@/lib/registrationDraft";
import {
  applyRoundUpToNextTen,
  withEffectiveDiscountPct,
} from "@/lib/roundUpDiscount";
import {
  OVERPAYMENT_MESSAGE,
  collectedExceedsBill,
  isOverpaymentMessage,
} from "@/lib/billPayment";
import { useResetPaymentsWhenBillChanges } from "@/hooks/useResetPaymentsWhenBillChanges";
import OverpaymentAlertDialog from "@/components/lims/OverpaymentAlertDialog";

const TITLES = [...PATIENT_TITLES];
const PAYMENT_MODES = ["Cash", "GPay", "Paytm", "Credit Card", "NEFT"];

interface SelectedTest {
  test_id: string;
  test_name: string;
  price: number;
  fasting_required: boolean;
  discount_applicable: boolean;
  individual_discount_type: "percent" | "amount" | null;
  individual_discount_value: number;
  item_type?: "test" | "profile" | "package" | "combo";
}

export type HomeVisitPrefill = {
  homeVisitId: string;
  mobile?: string;
  title?: string;
  patientName?: string;
  gender?: string;
  dob?: string;
  email?: string;
  doctorName?: string;
  address?: string;
  umr?: string | null;
  tests?: SelectedTest[];
  homeVisitCharges?: number;
  globalDiscountType?: "percent" | "amount";
  globalDiscountValue?: number;
  completingPhleboName?: string | null;
  /** Primary patient may have HV charges; additional patients must not. */
  allowHomeVisitCharges?: boolean;
};

export type RegistrationSessionDraft = {
  mobile: string;
  title: string;
  patientName: string;
  gender: string;
  dob: string | null;
  email: string | null;
  doctorName: string;
  umr: string | null;
  address: string;
  tests: SelectedTest[];
  homeVisitCharges: number;
  globalDiscountType: "percent" | "amount";
  globalDiscountValue: number;
  isStat: boolean;
  reportLanguage: string;
  remarks: string | null;
  channelId: string | null;
  completingPhleboName: string | null;
  calculations: {
    totalAmount: number;
    totalDiscount: number;
    homeVisitCharges: number;
    finalAmount: number;
    testDetails: any[];
  };
};

export interface PatientRegistrationProps {
  /** Dialog / HV completion mode — same form, trimmed fields. */
  homeVisitOnly?: boolean;
  homeVisitPrefill?: HomeVisitPrefill | null;
  /** Hide payment; parent collects cumulative payment then registers. */
  deferPayment?: boolean;
  /** Called when deferPayment and user continues (patient added to session). */
  onSessionContinue?: (draft: RegistrationSessionDraft) => void;
  submitLabel?: string;
  /** Compact layout inside a dialog */
  embedded?: boolean;
  onClose?: () => void;
}

interface PatientMatch {
  source: string;
  patient_name: string;
  title?: string;
  gender?: string;
  dob?: string;
  email?: string;
  doctor_name?: string;
  umr_number?: string;
  address?: string;
  mobile_number: string;
}

const PatientRegistration = ({
  homeVisitOnly = false,
  homeVisitPrefill = null,
  deferPayment = false,
  onSessionContinue,
  submitLabel,
  embedded = false,
  onClose,
}: PatientRegistrationProps = {}) => {
  const tabActive = useLimsTabActive();
  const qc = useQueryClient();
  const searchRef = useRef<HTMLInputElement>(null);
  const draftBoot = useRef<RegistrationDraft | null | undefined>(undefined);
  // Never restore walk-in draft when completing a home visit from the HV tab
  if (draftBoot.current === undefined) {
    draftBoot.current = homeVisitOnly ? null : loadRegistrationDraft();
  }
  const d = draftBoot.current;
  const prefillApplied = useRef(false);

  // Patient fields
  const [mobileNumber, setMobileNumber] = useState(d?.mobileNumber ?? "");
  const [patientMatches, setPatientMatches] = useState<PatientMatch[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [showPatientPicker, setShowPatientPicker] = useState(false);
  const [pickerMobile, setPickerMobile] = useState("");
  const [patientLocked, setPatientLocked] = useState(d?.patientLocked ?? false);
  /** Count of existing patients last seen on this mobile (from picker search). */
  const [existingOnMobileCount, setExistingOnMobileCount] = useState<number | null>(null);
  const [showNewUmrConfirm, setShowNewUmrConfirm] = useState(false);
  const pendingSubmitRef = useRef<"save" | "session" | null>(null);
  const [filledOnLock, setFilledOnLock] = useState(
    d?.filledOnLock ?? { title: false, gender: false, dob: false, address: false },
  );
  const [title, setTitle] = useState(d?.title ?? "");
  const [patientName, setPatientName] = useState(d?.patientName ?? "");
  const [gender, setGender] = useState(d?.gender ?? "");
  const [dob, setDob] = useState(d?.dob ?? "");
  const [dobDisplay, setDobDisplay] = useState(d?.dobDisplay ?? "");
  const [email, setEmail] = useState(d?.email ?? "");
  const [showEmail, setShowEmail] = useState(d?.showEmail ?? false);
  const [doctorName, setDoctorName] = useState(d?.doctorName ?? "SELF");
  const [umrNumber, setUmrNumber] = useState(d?.umrNumber ?? "");
  const [address, setAddress] = useState(d?.address ?? "");
  const [manualAge, setManualAge] = useState(d?.manualAge ?? "");
  const [remarks, setRemarks] = useState(d?.remarks ?? "");
  const [isStat, setIsStat] = useState(d?.isStat ?? false);
  const [showHvcConfirm, setShowHvcConfirm] = useState(false);
  const [overpaymentInfo, setOverpaymentInfo] = useState<{ collected: number; bill: number } | null>(null);
  const [duplicateRegInfo, setDuplicateRegInfo] = useState<{ umr: string; invoices: string[] } | null>(null);

  // Channel
  const [channelId, setChannelId] = useState(d?.channelId ?? "");
  const [reportLanguage, setReportLanguage] = useState(d?.reportLanguage ?? "English");

  // Visit type
  const [visitType, setVisitType] = useState(
    homeVisitOnly ? "home_visit" : (d?.visitType ?? "lab_visit"),
  );
  const [pickupPointId, setPickupPointId] = useState(homeVisitOnly ? "" : (d?.pickupPointId ?? ""));

  // Tests
  const [testSearch, setTestSearch] = useState("");
  /** Applied filter — delayed so typing is not interrupted by instant result flicker. */
  const [debouncedTestSearch, setDebouncedTestSearch] = useState("");
  const [selectedTests, setSelectedTests] = useState<SelectedTest[]>(d?.selectedTests ?? []);
  const [testHighlightIndex, setTestHighlightIndex] = useState(-1);
  const [globalDiscountType, setGlobalDiscountType] = useState<"percent" | "amount">(d?.globalDiscountType ?? "percent");
  const [globalDiscountValue, setGlobalDiscountValue] = useState(d?.globalDiscountValue ?? 0);
  /** When on, discount applies even to tests/packages marked not discount-eligible. */
  const [allowIneligibleDiscount, setAllowIneligibleDiscount] = useState(d?.allowIneligibleDiscount ?? false);
  const [roundUpSelected, setRoundUpSelected] = useState(false);
  const allowHvCharges = !homeVisitOnly || homeVisitPrefill?.allowHomeVisitCharges !== false;
  const [homeVisitCharges, setHomeVisitCharges] = useState(
    allowHvCharges ? (d?.homeVisitCharges ?? 0) : 0,
  );
  const [completingPhleboName, setCompletingPhleboName] = useState(
    () => (homeVisitOnly ? (getCurrentUserName()?.trim() || homeVisitPrefill?.completingPhleboName?.trim() || "") : ""),
  );

  // Payment
  const [selectedModes, setSelectedModes] = useState<Set<string>>(
    () => new Set(d?.selectedModes ?? []),
  );
  const [modeAmounts, setModeAmounts] = useState<Record<string, number>>(d?.modeAmounts ?? {});

  // Validation
  const [triedSave, setTriedSave] = useState(false);

  // Invoice preview
  const [invoiceData, setInvoiceData] = useState<any>(null);

  // Delay test filter so the user can finish typing before the list updates.
  useEffect(() => {
    const term = testSearch.trim();
    if (!term) {
      setDebouncedTestSearch("");
      return;
    }
    const t = window.setTimeout(() => setDebouncedTestSearch(term), 600);
    return () => window.clearTimeout(t);
  }, [testSearch]);

  // Persist incomplete form across LIMS tab switches / remounts (not in HV dialog mode).
  useEffect(() => {
    if (homeVisitOnly) return;
    const t = window.setTimeout(() => {
      saveRegistrationDraft({
        mobileNumber,
        title,
        patientName,
        gender,
        dob,
        dobDisplay,
        email,
        showEmail,
        doctorName,
        umrNumber,
        address,
        manualAge,
        remarks,
        isStat,
        channelId,
        reportLanguage,
        visitType,
        pickupPointId,
        selectedTests,
        globalDiscountType,
        globalDiscountValue,
        allowIneligibleDiscount,
        homeVisitCharges,
        selectedModes: Array.from(selectedModes),
        modeAmounts,
        patientLocked,
        filledOnLock,
      });
    }, 400);
    return () => window.clearTimeout(t);
  }, [
    homeVisitOnly,
    mobileNumber, title, patientName, gender, dob, dobDisplay, email, showEmail,
    doctorName, umrNumber, address, manualAge, remarks, isStat, channelId,
    reportLanguage, visitType, pickupPointId, selectedTests, globalDiscountType,
    globalDiscountValue, allowIneligibleDiscount, homeVisitCharges, selectedModes,
    modeAmounts, patientLocked, filledOnLock,
  ]);

  // Prefill booked home-visit details + open patient picker when mobile is known.
  useEffect(() => {
    if (!homeVisitOnly || !homeVisitPrefill || prefillApplied.current) return;
    prefillApplied.current = true;
    setVisitType("home_visit");
    setPickupPointId("");
    const digits = String(homeVisitPrefill.mobile || "").replace(/\D/g, "").slice(-10);
    if (digits) setMobileNumber(digits);
    if (homeVisitPrefill.title) setTitle(normalizeTitle(homeVisitPrefill.title) || homeVisitPrefill.title);
    if (homeVisitPrefill.patientName) setPatientName(homeVisitPrefill.patientName.toUpperCase());
    if (homeVisitPrefill.gender) setGender(normalizeGender(homeVisitPrefill.gender) || homeVisitPrefill.gender);
    if (homeVisitPrefill.dob) {
      const iso = toDateInputValue(homeVisitPrefill.dob);
      if (iso) {
        setDob(iso);
        setDobDisplay(isoToDmy(iso));
      }
    }
    if (homeVisitPrefill.email) {
      setEmail(homeVisitPrefill.email);
      setShowEmail(true);
    }
    if (homeVisitPrefill.doctorName) setDoctorName(homeVisitPrefill.doctorName.toUpperCase());
    if (homeVisitPrefill.address) setAddress(homeVisitPrefill.address.toUpperCase());
    if (homeVisitPrefill.umr) setUmrNumber(homeVisitPrefill.umr);
    if (homeVisitPrefill.tests?.length) setSelectedTests(homeVisitPrefill.tests);
    if (homeVisitPrefill.globalDiscountType) setGlobalDiscountType(homeVisitPrefill.globalDiscountType);
    if (typeof homeVisitPrefill.globalDiscountValue === "number") {
      setGlobalDiscountValue(homeVisitPrefill.globalDiscountValue);
    }
    if (allowHvCharges && typeof homeVisitPrefill.homeVisitCharges === "number") {
      setHomeVisitCharges(homeVisitPrefill.homeVisitCharges);
    } else if (!allowHvCharges) {
      setHomeVisitCharges(0);
    }
    if (homeVisitOnly) {
      setCompletingPhleboName(getCurrentUserName()?.trim() || homeVisitPrefill?.completingPhleboName?.trim() || "");
    } else if (homeVisitPrefill.completingPhleboName) {
      setCompletingPhleboName(homeVisitPrefill.completingPhleboName.trim());
    }
    if (digits.length === 10) {
      setPickerMobile(digits);
      setShowPatientPicker(true);
    }
  }, [homeVisitOnly, homeVisitPrefill, allowHvCharges]);

  // Queries
  const { data: tests = [] } = useQuery({ queryKey: ["all_selectable_tests"], queryFn: getAllSelectableTests, enabled: tabActive });
  const { data: pickupPoints = [] } = useQuery({
    queryKey: ["pickup_points"],
    queryFn: async () => {
      const { data } = await supabase.from("pickup_points").select("*").eq("status", "active").order("name");
      return (data || []) as any[];
    },
    enabled: tabActive,
  });
  const { data: channels = [] } = useQuery({
    queryKey: ["channels"],
    queryFn: async () => {
      const { data } = await supabase.from("channels").select("*").eq("status", "active").order("name");
      return (data || []) as any[];
    },
    enabled: tabActive,
  });
  const { data: pickupPrices = [] } = useQuery({
    queryKey: ["pickup_point_prices", pickupPointId],
    queryFn: async () => {
      if (!pickupPointId) return [];
      const { data } = await supabase.from("pickup_point_prices").select("*").eq("pickup_point_id", pickupPointId);
      return (data || []) as any[];
    },
    enabled: tabActive && !!pickupPointId,
  });
  const { data: channelPrices = [] } = useQuery({
    queryKey: ["channel_prices", channelId],
    queryFn: async () => {
      if (!channelId) return [];
      const { data } = await supabase.from("channel_prices").select("*").eq("channel_id", channelId);
      return (data || []) as any[];
    },
    enabled: tabActive && !!channelId,
  });

  const selectedPickup = pickupPoints.find((p: any) => p.id === pickupPointId);
  const selectedChannel = channels.find((c: any) => c.id === channelId);
  const isCreditPickup = visitType === "pickup_point" && selectedPickup?.billing_type === "credit";
  const isCreditChannel = !!channelId && selectedChannel?.billing_type === "credit";
  const isPickup = visitType === "pickup_point";

  // Auto-populate mobile from pickup point phone
  useEffect(() => {
    if (isPickup && pickupPointId && selectedPickup?.phone) {
      const cleanPhone = selectedPickup.phone.replace(/\D/g, "").slice(-10);
      if (cleanPhone.length === 10) setMobileNumber(cleanPhone);
    }
  }, [pickupPointId, isPickup, selectedPickup]);

  // Title → Gender auto-link
  useEffect(() => {
    const g = genderFromTitle(title);
    if (g) setGender(g);
    else if (["Baby Of", "Dr."].includes(title)) setGender("");
  }, [title]);

  // Age calc - from DOB for non-pickup, manual for pickup
  const age = useMemo(() => {
    if (isPickup) return manualAge;
    if (!dob) return "";
    const diff = Date.now() - new Date(dob).getTime();
    return `${Math.floor(diff / (365.25 * 24 * 60 * 60 * 1000))} Years`;
  }, [dob, isPickup, manualAge]);

  // Patient search — registered patients appear first
  const searchPatients = async (mobile: string) => {
    const digits = mobile.replace(/\D/g, "");
    if (digits.length < 4) { setPatientMatches([]); setShowDropdown(false); return; }

    const priority: PatientMatch[] = [];
    const others: PatientMatch[] = [];
    const seen = new Set<string>();
    const key = (name: string, mob: string) => `${(name || "").toUpperCase()}|${mob}`;

    // 1. Search patient_master (canonical source — includes legacy imports)
    const { data: pm } = await supabase.from("patient_master").select("patient_name, title, gender, date_of_birth, email, umr_id, mobile_number, address, source").ilike("mobile_number", `%${digits}%`).limit(10);
    (pm || []).forEach((p: any) => {
      const k = key(p.patient_name, p.mobile_number);
      if (!seen.has(k)) {
        seen.add(k);
        priority.push({
          source: p.source === "legacy" ? "Legacy" : "Patient Master",
          patient_name: p.patient_name, title: p.title, gender: p.gender,
          dob: p.date_of_birth, email: p.email,
          umr_number: p.umr_id, mobile_number: p.mobile_number, address: p.address,
        });
      }
    });

    // 2. Search patient_registrations (fallback for any UMR not yet in master)
    const { data: regs } = await supabase.from("patient_registrations").select("patient_name, title, gender, dob, email, doctor_name, umr_number, mobile_number, address").ilike("mobile_number", `%${digits}%`).eq("bill_cancelled", false).order("created_at", { ascending: false }).limit(10);
    (regs || []).forEach((r: any) => {
      const k = key(r.patient_name, r.mobile_number);
      if (!seen.has(k)) {
        seen.add(k);
        others.push({
          source: "Registered", patient_name: r.patient_name, title: r.title,
          gender: r.gender, dob: r.dob, email: r.email, doctor_name: r.doctor_name,
          umr_number: r.umr_number, mobile_number: r.mobile_number, address: r.address,
        });
      }
    });

    // 3. crm_contacts lookup removed — CRM module disabled (cost optimization 2026-04-28)

    // 4. Search estimates
    const { data: est } = await supabase.from("estimates").select("patient_name, title, gender, dob, email, doctor_name, whatsapp_number").ilike("whatsapp_number", `%${digits}%`).limit(10);
    (est || []).forEach((e: any) => {
      const k = key(e.patient_name, e.whatsapp_number);
      if (!seen.has(k)) {
        seen.add(k);
        others.push({
          source: "Estimates", patient_name: e.patient_name || "", title: e.title,
          gender: e.gender, dob: e.dob, email: e.email, doctor_name: e.doctor_name,
          umr_number: undefined, mobile_number: e.whatsapp_number,
        });
      }
    });

    const results = [...priority, ...others];
    setPatientMatches(results);
    setShowDropdown(results.length > 0);
  };

  const checkSameDayDuplicate = async (umr: string | null | undefined) => {
    const u = (umr || "").trim();
    if (!u) return;
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(); end.setHours(23, 59, 59, 999);
    const { data } = await supabase
      .from("patient_registrations")
      .select("invoice_number")
      .eq("umr_number", u)
      .eq("bill_cancelled", false)
      .gte("created_at", start.toISOString())
      .lte("created_at", end.toISOString());
    if (data && data.length > 0) {
      setDuplicateRegInfo({ umr: u, invoices: data.map((r: any) => r.invoice_number).filter(Boolean) });
    }
  };

  const applyPickedDemographics = (p: {
    mobile_number?: string | null;
    patient_name?: string | null;
    title?: string | null;
    gender?: string | null;
    dob?: string | null;
    email?: string | null;
    doctor_name?: string | null;
    umr_number?: string | null;
    address?: string | null;
  }) => {
    if (p.mobile_number) setMobileNumber(p.mobile_number.replace(/\D/g, "").slice(-10) || p.mobile_number);
    if (p.patient_name) setPatientName(String(p.patient_name).toUpperCase());
    setTitle(normalizeTitle(p.title));
    setGender(normalizeGender(p.gender));
    const nextDob = toDateInputValue(p.dob);
    setDob(nextDob);
    setDobDisplay(isoToDmy(nextDob));
    setAddress(String(p.address || "").replace(/\s+/g, " ").trim().toUpperCase());
    if (p.email) { setEmail(p.email); setShowEmail(true); }
    if (p.doctor_name) setDoctorName(p.doctor_name);
    setUmrNumber(p.umr_number || "");
  };

  const selectPatient = (p: PatientMatch) => {
    applyPickedDemographics(p);
    setShowDropdown(false);
    checkSameDayDuplicate(p.umr_number);
  };

  // Get test price (channel/pickup custom price or default)
  const getTestPrice = (test: { id: string; price: number }): number => {
    if (channelId) {
      const custom = channelPrices.find((cp: any) => cp.test_id === test.id);
      if (custom) return Number(custom.custom_price);
    }
    if (visitType === "pickup_point" && pickupPointId) {
      const custom = pickupPrices.find((pp: any) => pp.test_id === test.id);
      if (custom) return Number(custom.custom_price);
    }
    return Number(test.price);
  };

  const addTest = (testId: string) => {
    const t = tests.find((x) => x.id === testId);
    if (!t || selectedTests.find(s => s.test_id === testId)) return;
    setSelectedTests(prev => [...prev, {
      test_id: t.id, test_name: t.test_name, price: getTestPrice(t),
      fasting_required: t.fasting_required, discount_applicable: t.discount_applicable,
      individual_discount_type: null, individual_discount_value: 0,
      item_type: (t as any).item_type || "test",
    }]);
    setTestSearch("");
    setDebouncedTestSearch("");
    setTimeout(() => searchRef.current?.focus(), 50);
  };

  const removeTest = (testId: string) => setSelectedTests(prev => prev.filter(t => t.test_id !== testId));

  const updateTestDiscount = (testId: string, field: string, value: any) => {
    setSelectedTests(prev => prev.map(t => t.test_id === testId ? { ...t, [field]: value } : t));
  };

  // Pickup-point eligibility filter: when a pickup point is selected and it does NOT
  // allow all tests, restrict the catalog to tests that have a configured custom price.
  const restrictToPickupPrices =
    visitType === "pickup_point" && !!pickupPointId && !selectedPickup?.allow_all_tests;
  const eligiblePickupTestIds = restrictToPickupPrices
    ? new Set(pickupPrices.map((pp: any) => pp.test_id))
    : null;

  const availableTests = tests.filter((t) =>
    !selectedTests.find(s => s.test_id === t.id) &&
    (debouncedTestSearch === "" || t.test_name.toLowerCase().includes(debouncedTestSearch.toLowerCase())) &&
    (!eligiblePickupTestIds || eligiblePickupTestIds.has(t.id))
  );

  // Highlight tests that share parameters with a larger selected test (fewer params → red).
  // Does not auto-remove; save remains allowed.
  const paramConflictSet = useParamConflictHighlight(selectedTests, "reg-param-conflicts");

  // Auto-apply channel discount when channel is selected
  const effectiveDiscountType = channelId && selectedChannel ? "percent" : globalDiscountType;
  const effectiveDiscountValue = channelId && selectedChannel ? Number(selectedChannel.default_discount_pct || 0) : globalDiscountValue;
  const isDiscountAllowed = (t: { discount_applicable?: boolean }) =>
    !!t.discount_applicable || allowIneligibleDiscount;

  // Calculations (same logic as CreateEstimate)
  const calculations = useMemo(() => {
    let totalAmount = 0;
    let totalDiscount = 0;
    const testDetails = selectedTests.map(t => {
      totalAmount += t.price;
      let discount = 0;
      const discountOk = isDiscountAllowed(t);
      const hasIndividual = t.individual_discount_type && t.individual_discount_value > 0 && discountOk;
      if (hasIndividual) {
        discount = t.individual_discount_type === "percent"
          ? (t.price * t.individual_discount_value) / 100 : t.individual_discount_value;
      } else if (discountOk && effectiveDiscountValue > 0) {
        discount = effectiveDiscountType === "percent"
          ? (t.price * effectiveDiscountValue) / 100 : effectiveDiscountValue;
      }
      discount = Math.min(discount, t.price);
      totalDiscount += discount;
      return { ...t, discountedPrice: t.price - discount, discount };
    });
    const hvc = visitType === "home_visit" && allowHvCharges ? homeVisitCharges : 0;
    const finalAmount = totalAmount - totalDiscount + hvc;
    return { totalAmount, totalDiscount, finalAmount, testDetails, homeVisitCharges: hvc };
  }, [selectedTests, effectiveDiscountType, effectiveDiscountValue, homeVisitCharges, visitType, allowIneligibleDiscount, allowHvCharges]);

  const effectiveVisitType = homeVisitOnly ? "home_visit" : visitType;
  const isHvChargeOnlyDraft = canSaveHvChargeOnly({
    visitType: effectiveVisitType,
    selectedTestCount: selectedTests.length,
    homeVisitCharges,
    allowHvCharges,
  });

  // Payment
  const toggleMode = (mode: string) => {
    setSelectedModes(prev => {
      const next = new Set(prev);
      if (next.has(mode)) { next.delete(mode); setModeAmounts(a => { const n = { ...a }; delete n[mode]; return n; }); }
      else next.add(mode);
      return next;
    });
  };

  const roundUpOffer = useMemo(() => {
    if (!(calculations.totalDiscount > 0)) return null;
    return applyRoundUpToNextTen(calculations.testDetails, calculations.homeVisitCharges);
  }, [calculations]);

  useEffect(() => {
    setRoundUpSelected(false);
  }, [calculations.finalAmount, calculations.totalDiscount, calculations.homeVisitCharges, selectedTests.length]);

  const billing = useMemo(() => {
    if (roundUpSelected && roundUpOffer) {
      return {
        totalAmount: calculations.totalAmount,
        totalDiscount: roundUpOffer.totalDiscount,
        finalAmount: roundUpOffer.finalAmount,
        homeVisitCharges: calculations.homeVisitCharges,
        testDetails: roundUpOffer.testDetails,
        roundUpApplied: true as const,
        roundUpTarget: roundUpOffer.finalAmount,
      };
    }
    return {
      totalAmount: calculations.totalAmount,
      totalDiscount: calculations.totalDiscount,
      finalAmount: calculations.finalAmount,
      homeVisitCharges: calculations.homeVisitCharges,
      testDetails: withEffectiveDiscountPct(calculations.testDetails),
      roundUpApplied: false as const,
      roundUpTarget: roundUpOffer?.finalAmount ?? null,
    };
  }, [calculations, roundUpSelected, roundUpOffer]);

  const paidAmount = useMemo(() =>
    Array.from(selectedModes).reduce((sum, mode) => sum + (modeAmounts[mode] || 0), 0),
    [selectedModes, modeAmounts]
  );
  const dueAmount = Math.max(0, billing.finalAmount - paidAmount);

  useResetPaymentsWhenBillChanges(
    billing.finalAmount,
    selectedModes,
    modeAmounts,
    setSelectedModes,
    setModeAmounts,
  );

  useEffect(() => {
    if (!roundUpSelected || !roundUpOffer) return;
    if (selectedModes.size !== 1) return;
    const mode = Array.from(selectedModes)[0];
    setModeAmounts({ [mode]: roundUpOffer.finalAmount });
  }, [roundUpSelected, selectedModes.size, roundUpOffer]);

  const blockIfOverpaid = (collected: number, bill: number) => {
    if (!collectedExceedsBill(collected, bill)) return false;
    setOverpaymentInfo({ collected, bill });
    setSelectedModes(new Set());
    setModeAmounts({});
    return true;
  };

  const buildSessionDraft = (): RegistrationSessionDraft => ({
    mobile: mobileNumber.replace(/\D/g, "").slice(-10),
    title,
    patientName: patientName.replace(/\s+/g, " ").trim().toUpperCase(),
    gender,
    dob: dob || null,
    email: email || null,
    doctorName: (doctorName || "SELF").toUpperCase(),
    umr: umrNumber || null,
    address: address.replace(/\s+/g, " ").trim().toUpperCase(),
    tests: selectedTests,
    homeVisitCharges: allowHvCharges ? calculations.homeVisitCharges : 0,
    globalDiscountType,
    globalDiscountValue,
    isStat,
    reportLanguage,
    remarks: remarks.replace(/\s+/g, " ").trim().toUpperCase() || null,
    channelId: channelId || null,
    completingPhleboName: homeVisitOnly
      ? (getCurrentUserName()?.trim() || completingPhleboName.trim() || null)
      : (completingPhleboName.trim() || null),
    calculations: {
      totalAmount: billing.totalAmount,
      totalDiscount: billing.totalDiscount,
      homeVisitCharges: allowHvCharges ? billing.homeVisitCharges : 0,
      finalAmount: allowHvCharges
        ? billing.finalAmount
        : billing.totalAmount - billing.totalDiscount,
      testDetails: billing.testDetails,
    },
  });

  const validateBeforeSave = () => {
    const cleanMobile = mobileNumber.replace(/\D/g, "").slice(-10);
    if (!cleanMobile || cleanMobile.length < 10) throw new Error("Valid mobile number required");
    if (!patientName.trim()) throw new Error("Patient name is required");
    if (!title) throw new Error("Title is required");
    if (!gender) throw new Error("Gender is required");
    if (!isPickup && !dob) throw new Error("Date of birth is required");
    if (isPickup && !manualAge.trim()) throw new Error("Age is required for pickup point registrations");
    if (selectedTests.length === 0) {
      if (!isHvChargeOnlyDraft) {
        throw new Error("Select at least one test, or enter Home Visit Charges only (no tests)");
      }
    }
    if (isHvChargeOnlyDraft && Number(homeVisitCharges || 0) <= 0) {
      throw new Error("Home Visit Charges are required when no tests are selected");
    }
    if (visitType !== "pickup_point" && !address.trim()) throw new Error("Address is required");
    if ((homeVisitOnly || isHvChargeOnlyDraft) && !(getCurrentUserName()?.trim() || completingPhleboName.trim())) {
      throw new Error("Signed-in user name required for Completed by (Phlebo)");
    }
    if (!deferPayment && collectedExceedsBill(paidAmount, billing.finalAmount)) {
      throw new Error(OVERPAYMENT_MESSAGE);
    }
  };

  const continueToSession = () => {
    try {
      setTriedSave(true);
      validateBeforeSave();
      if (!onSessionContinue) throw new Error("Session continue handler missing");
      onSessionContinue(buildSessionDraft());
    } catch (e: any) {
      if (isOverpaymentMessage(e?.message)) {
        setOverpaymentInfo({ collected: paidAmount, bill: billing.finalAmount });
        return;
      }
      toast.error(e?.message || "Please fill required fields");
    }
  };

  // Save
  const saveMutation = useMutation({
    mutationFn: async () => {
      validateBeforeSave();
      const cleanMobile = mobileNumber.replace(/\D/g, "").slice(-10);
      if (!deferPayment && collectedExceedsBill(paidAmount, billing.finalAmount)) {
        throw new Error(OVERPAYMENT_MESSAGE);
      }

      const stampedBy = getCurrentUserName();
      if (!stampedBy) throw new Error("Please sign in again before saving the registration");

      // Invoice + new-patient UMR are allocated server-side inside
      // register_patient_atomic (same DB transaction) so concurrent
      // receptionists never clash. Existing patients keep their UMR.

      // Pickup point registrations skip UMR entirely.
      const finalUmr: string | null =
        visitType === "pickup_point" ? null : (umrNumber || null);

      const payments = Array.from(selectedModes)
        .filter(m => (modeAmounts[m] || 0) > 0)
        .map(m => ({ mode: m, amount: modeAmounts[m] || 0 }));

      const hvc = allowHvCharges ? billing.homeVisitCharges : 0;
      const hvOnly = isHvChargeOnlyDraft;
      const finalAmt = hvOnly ? hvc : (billing.totalAmount - billing.totalDiscount + hvc);

      const regData = {
        mobile_number: cleanMobile,
        patient_name: patientName.replace(/\s+/g, ' ').trim().toUpperCase(),
        title,
        gender,
        dob: dob || null,
        age_text: isPickup ? manualAge.trim() || null : null,
        email: email || null,
        address: visitType === "pickup_point" ? (selectedPickup?.address || "") : address.replace(/\s+/g, ' ').trim().toUpperCase(),
        doctor_name: (doctorName || "SELF").toUpperCase(),
        umr_number: finalUmr,
        visit_type: homeVisitOnly || hvOnly ? "home_visit" : visitType,
        pickup_point_id: visitType === "pickup_point" ? pickupPointId : null,
        channel_id: channelId || null,
        tests: hvOnly ? [] : billing.testDetails.map(t => ({
          test_id: t.test_id, test_name: t.test_name, price: t.price,
          discount: t.discount, discounted_price: t.discountedPrice,
          fasting_required: t.fasting_required,
          item_type: t.item_type || "test",
        })),
        gross_amount: hvOnly ? 0 : billing.totalAmount,
        discount_amount: hvOnly ? 0 : billing.totalDiscount,
        net_amount: hvOnly ? 0 : billing.totalAmount - billing.totalDiscount,
        home_visit_charges: hvc,
        final_amount: finalAmt,
        hv_charge_only: hvOnly,
        payments,
        paid_amount: (isCreditPickup || isCreditChannel) ? 0 : paidAmount,
        due_amount: (isCreditPickup || isCreditChannel) ? finalAmt : Math.max(0, finalAmt - paidAmount),
        global_discount_type: hvOnly || billing.roundUpApplied
          ? null
          : (globalDiscountValue > 0 ? globalDiscountType : null),
        // After ₹10 round-up, per-test `discount` amounts are authoritative; keep global %
        // would make Edit Registration recompute a higher discount and false overpayment.
        global_discount_value: hvOnly || billing.roundUpApplied ? 0 : globalDiscountValue,
        remarks: remarks.replace(/\s+/g, ' ').trim().toUpperCase() || null,
        is_stat: hvOnly ? false : isStat,
        report_language: visitType === "pickup_point" ? "ENGLISH" : reportLanguage.toUpperCase(),
        registered_by: stampedBy,
        completing_phlebo_name: homeVisitOnly || hvOnly
          ? (getCurrentUserName()?.trim() || completingPhleboName.trim() || homeVisitPrefill?.completingPhleboName?.trim() || null)
          : null,
        home_visit_id: homeVisitOnly ? (homeVisitPrefill?.homeVisitId || null) : null,
      };

      const tubeGroups = hvOnly
        ? []
        : await buildSampleTubeGroups(
          billing.testDetails.map((t: any) => ({
            test_id: t.test_id,
            test_name: t.test_name,
            item_type: t.item_type || "test",
          })),
        );

      const reg = await registerPatientAtomic({
        registration: regData,
        tubes: tubeGroups,
        payment: {
          payments,
          total_amount: regData.paid_amount,
          gross_amount: regData.gross_amount,
          discount_amount: regData.discount_amount,
          final_amount: finalAmt,
          paid_amount: regData.paid_amount,
          due_amount: regData.due_amount,
        },
        homeVisitId: homeVisitOnly ? (homeVisitPrefill?.homeVisitId || null) : null,
        homeVisitPatch: homeVisitOnly && homeVisitPrefill?.homeVisitId
          ? {
              status: "Completed",
              address: regData.address,
              payment_mode: payments.map((p) => `${p.mode}: ₹${p.amount}`).join(", ") || null,
              paid_amount: regData.paid_amount,
              due_amount: regData.due_amount,
            }
          : null,
      });

      // Add doctor to master list (history) — non-fatal
      ensureDoctor(doctorName);

      // Upsert patient_master keyed by UMR — skip for pickup_point (no UMR, B2B aggregator)
      const assignedUmr = (reg?.umr_number as string | null | undefined) || finalUmr;
      if (assignedUmr && !umrNumber) setUmrNumber(assignedUmr);
      if (visitType !== "pickup_point" && assignedUmr) {
        const { data: existing } = await supabase.from("patient_master").select("id").eq("umr_id", assignedUmr).limit(1).maybeSingle();
        const cleanName = patientName.replace(/\s+/g, ' ').trim().toUpperCase();
        const cleanAddr = address ? address.replace(/\s+/g, ' ').trim().toUpperCase() : "";
        if (existing) {
          const upd: any = { last_visit_date: new Date().toISOString() };
          if (cleanName) upd.patient_name = cleanName;
          if (title) upd.title = title;
          if (cleanMobile) upd.mobile_number = cleanMobile;
          if (gender) upd.gender = gender;
          if (dob) upd.date_of_birth = dob;
          if (email) upd.email = email;
          if (cleanAddr) upd.address = cleanAddr;
          await supabase.from("patient_master").update(upd).eq("id", existing.id);
        } else {
          await supabase.from("patient_master").insert({
            patient_name: cleanName,
            title: title || null,
            mobile_number: cleanMobile,
            gender,
            date_of_birth: dob || null,
            email: email || null,
            address: cleanAddr || null,
            umr_id: assignedUmr,
            source: "lims",
            last_visit_date: new Date().toISOString(),
            first_visit_date: new Date().toISOString(),
          } as any);
        }

        // Sync demographics across all previous registrations with same UMR
        const demoUpdates: any = {
          patient_name: patientName.replace(/\s+/g, ' ').trim().toUpperCase(),
          title,
          gender,
          dob: dob || null,
          email: email || null,
          address: cleanAddr,
          doctor_name: (doctorName || "SELF").toUpperCase(),
          mobile_number: cleanMobile,
        };
        await supabase
          .from("patient_registrations")
          .update(demoUpdates)
          .eq("umr_number", assignedUmr)
          .neq("id", reg.id);
      }

      return reg;
    },
    onSuccess: (reg: any) => {
      if (!homeVisitOnly) {
        clearRegistrationDraft();
        draftBoot.current = null;
      }
      qc.invalidateQueries({ queryKey: ["patient_registrations"] });
      qc.invalidateQueries({ queryKey: ["patient_master"] });
      qc.invalidateQueries({ queryKey: ["home_visits"] });
      toast.success(`Registration saved! Invoice: ${reg.invoice_number}`);
      setInvoiceData({
        ...reg,
        tests: billing.testDetails,
        calculations: billing,
      });
    },
    onError: (e: Error) => {
      if (isOverpaymentMessage(e.message)) {
        setOverpaymentInfo({ collected: paidAmount, bill: billing.finalAmount });
        setSelectedModes(new Set());
        setModeAmounts({});
        return;
      }
      toast.error(e.message);
    },
  });

  const resetForm = (opts?: { silent?: boolean }) => {
    clearRegistrationDraft();
    draftBoot.current = null;
    setMobileNumber(""); setPatientMatches([]); setShowDropdown(false);
    setPatientName(""); setTitle(""); setGender("");
    setDob(""); setDobDisplay(""); setEmail(""); setShowEmail(false); setDoctorName("SELF"); setUmrNumber("");
    setAddress(""); setChannelId(""); setReportLanguage("English");
    setVisitType(homeVisitOnly ? "home_visit" : "lab_visit"); setPickupPointId("");
    setSelectedTests([]); setTestSearch(""); setDebouncedTestSearch(""); setTestHighlightIndex(-1);
    setGlobalDiscountType("percent"); setGlobalDiscountValue(0); setHomeVisitCharges(0);
    setAllowIneligibleDiscount(false);
    setSelectedModes(new Set()); setModeAmounts({}); setInvoiceData(null); setTriedSave(false);
    setManualAge(""); setRemarks(""); setIsStat(false); setShowHvcConfirm(false);
    setOverpaymentInfo(null);
    setPatientLocked(false);
    setFilledOnLock({ title: false, gender: false, dob: false, address: false });
    setShowPatientPicker(false); setPickerMobile("");
    setExistingOnMobileCount(null);
    setShowNewUmrConfirm(false);
    pendingSubmitRef.current = null;
    setDuplicateRegInfo(null);
    if (homeVisitOnly) {
      setCompletingPhleboName(homeVisitPrefill?.completingPhleboName?.trim() || "");
    } else {
      setCompletingPhleboName("");
    }
    if (!opts?.silent) toast.success("Form cleared");
  };

  const handlePatientPicked = (p: PatientPick) => {
    applyPickedDemographics({
      mobile_number: p.mobile_number,
      patient_name: p.patient_name,
      title: p.title,
      gender: p.gender,
      dob: p.dob,
      email: p.email,
      doctor_name: p.doctor_name,
      umr_number: p.umr_number,
      address: p.address,
    });
    setFilledOnLock({
      title: !!normalizeTitle(p.title),
      gender: !!normalizeGender(p.gender),
      dob: !!toDateInputValue(p.dob),
      address: !!String(p.address || "").trim(),
    });
    setPatientLocked(true);
    setShowPatientPicker(false);
    checkSameDayDuplicate(p.umr_number);
  };

  const handleNewPatient = (mobile10: string) => {
    setMobileNumber(mobile10);
    setUmrNumber("");
    setPatientLocked(false);
    setFilledOnLock({ title: false, gender: false, dob: false, address: false });
    setShowPatientPicker(false);
  };

  const openPatientPicker = () => {
    const digits = mobileNumber.replace(/\D/g, "").slice(-10);
    if (digits.length !== 10) {
      toast.error("Enter a valid 10-digit mobile first");
      return;
    }
    setPickerMobile(digits);
    setShowPatientPicker(true);
  };

  const willCreateNewUmr =
    visitType !== "pickup_point" &&
    mobileNumber.replace(/\D/g, "").slice(-10).length === 10 &&
    !String(umrNumber || "").trim();

  const runAfterUmrGuard = (kind: "save" | "session") => {
    if (!willCreateNewUmr) {
      if (kind === "session") continueToSession();
      else saveMutation.mutate();
      return;
    }
    pendingSubmitRef.current = kind;
    setShowNewUmrConfirm(true);
  };

  const confirmCreateNewUmr = () => {
    const kind = pendingSubmitRef.current;
    pendingSubmitRef.current = null;
    setShowNewUmrConfirm(false);
    if (kind === "session") continueToSession();
    else if (kind === "save") saveMutation.mutate();
  };

  return (
    <div className={embedded ? "space-y-4" : "space-y-4 max-w-2xl"}>
      {invoiceData && !deferPayment && (
        <InvoicePreview
          data={invoiceData}
          open={!!invoiceData}
          onClose={() => { setInvoiceData(null); resetForm({ silent: true }); onClose?.(); }}
        />
      )}

      <PatientSelectDialog
        open={showPatientPicker}
        mobile10={pickerMobile}
        onClose={() => setShowPatientPicker(false)}
        onSelect={handlePatientPicked}
        onNewPatient={handleNewPatient}
        onPatientsLoaded={setExistingOnMobileCount}
      />

      <AlertDialog
        open={showNewUmrConfirm}
        onOpenChange={(o) => {
          if (!o) {
            setShowNewUmrConfirm(false);
            pendingSubmitRef.current = null;
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <div className="mx-auto mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <AlertDialogTitle className="text-center">New UMR will be created</AlertDialogTitle>
            <AlertDialogDescription className="text-center space-y-2">
              <span className="block">
                No existing patient is selected. Saving will allocate a <span className="font-semibold text-destructive">new UMR number</span>.
              </span>
              {(existingOnMobileCount ?? 0) > 0 ? (
                <span className="block text-destructive font-medium">
                  {existingOnMobileCount} patient{(existingOnMobileCount ?? 0) === 1 ? "" : "s"} already exist on this mobile — select them to reuse their UMR.
                </span>
              ) : (
                <span className="block">
                  If this person already visited before, open the patient list and select them instead of creating a duplicate UMR.
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:justify-center flex-col sm:flex-row gap-2">
            <AlertDialogCancel className="mt-0">Go Back</AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setShowNewUmrConfirm(false);
                pendingSubmitRef.current = null;
                openPatientPicker();
              }}
            >
              Select Existing Patient
            </Button>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmCreateNewUmr}
            >
              Create New UMR Anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!duplicateRegInfo} onOpenChange={(o) => { if (!o) setDuplicateRegInfo(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Duplicate Registration Today</AlertDialogTitle>
            <AlertDialogDescription>
              This patient (UMR <span className="font-mono">{duplicateRegInfo?.umr}</span>) has already been registered today
              {duplicateRegInfo && duplicateRegInfo.invoices.length > 0 && (
                <> under invoice <span className="font-mono">{duplicateRegInfo.invoices.join(", ")}</span></>
              )}
              . Do you still want to continue with a new registration?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { setDuplicateRegInfo(null); resetForm({ silent: true }); }}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => setDuplicateRegInfo(null)}>Continue</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Card>
        <CardHeader className="p-4 pb-0 flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base font-semibold">
            {homeVisitOnly ? "Home visit registration" : "Patient details"}
          </CardTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={resetForm}
            disabled={saveMutation.isPending}
          >
            <RotateCcw className="h-4 w-4 mr-2" />Reset Form
          </Button>
        </CardHeader>
        <CardContent className="p-4 space-y-4">
          {/* Mobile Number (+ Pickup Point for walk-in only) */}
          <div className={homeVisitOnly ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 gap-3"}>
            <div className="relative">
              <Label className={triedSave && (!mobileNumber || mobileNumber.replace(/\D/g, "").slice(-10).length < 10) ? "text-destructive" : ""}>Mobile Number *</Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  value={mobileNumber}
                  onChange={(e) => {
                    if (patientLocked) return;
                    const v = e.target.value;
                    setMobileNumber(v);
                    const digits = v.replace(/\D/g, "").slice(-10);
                    if (digits.length === 10) {
                      setPickerMobile(digits);
                      setShowPatientPicker(true);
                    } else {
                      setExistingOnMobileCount(null);
                    }
                  }}
                  placeholder="Paste number (any format)"
                  className="pl-8"
                  type="text"
                  inputMode="tel"
                  name="lims-mobile-search"
                  autoComplete="new-password"
                  data-form-type="other"
                  data-lpignore="true"
                  readOnly={patientLocked}
                />
              </div>
              {mobileNumber && (
                <p className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>
                    Formatted: {mobileNumber.replace(/\D/g, "").slice(-10) || "Need 10+ digits"}
                    {mobileNumber.replace(/\D/g, "").slice(-10).length === 10 && " ✓"}
                  </span>
                  {mobileNumber.replace(/\D/g, "").slice(-10).length === 10 && visitType !== "pickup_point" && (
                    <button
                      type="button"
                      className="text-primary underline font-medium"
                      onClick={openPatientPicker}
                    >
                      {patientLocked ? "Change Patient" : "Select Existing Patient"}
                    </button>
                  )}
                  {patientLocked && umrNumber ? (
                    <span className="text-emerald-700 font-medium">UMR: {umrNumber}</span>
                  ) : null}
                </p>
              )}
            </div>
            {!homeVisitOnly && (
            <div>
              <Label>Pickup Point</Label>
              <Select
                value={pickupPointId || "__none__"}
                onValueChange={(v) => {
                  if (v === "__none__") {
                    setPickupPointId("");
                    if (visitType === "pickup_point") setVisitType("lab_visit");
                  } else {
                    setPickupPointId(v);
                    setVisitType("pickup_point");
                    setChannelId("");
                  }
                }}
              >
                <SelectTrigger><SelectValue placeholder="Select pickup point (optional)" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None</SelectItem>
                  {pickupPoints.map((pp: any) => (
                    <SelectItem key={pp.id} value={pp.id}>{pp.name} ({pp.billing_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedPickup && visitType === "pickup_point" && (
                <p className="text-xs text-muted-foreground mt-1">
                  {selectedPickup.billing_type === "credit" ? "Credit billing — no payment now" : `Debit • ${selectedPickup.default_discount_pct}% disc`}
                </p>
              )}
            </div>
            )}
          </div>

          {willCreateNewUmr && (existingOnMobileCount ?? 0) > 0 && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded border border-destructive/70 bg-destructive/10 text-destructive px-2.5 py-1.5 text-xs font-medium"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <p className="min-w-0 flex-1 leading-snug">
                <span className="underline underline-offset-2">NEW UMR WILL BE CREATED</span>
                {" — "}
                {existingOnMobileCount} existing patient{(existingOnMobileCount ?? 0) === 1 ? "" : "s"} on this mobile. Select them to reuse UMR.
              </p>
              <button
                type="button"
                className="shrink-0 underline font-semibold whitespace-nowrap"
                onClick={openPatientPicker}
              >
                Select Existing
              </button>
            </div>
          )}

          {/* Demographics — existing UMR locks filled fields; blanks stay editable and save back to master */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className={triedSave && !title ? "text-destructive" : ""}>Title *</Label>
              <Select value={title || undefined} onValueChange={setTitle} disabled={patientLocked && filledOnLock.title}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>{TITLES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label className={triedSave && !gender ? "text-destructive" : ""}>Gender *</Label>
              <Select key={gender || "empty"} value={gender || undefined} onValueChange={setGender} disabled={patientLocked && filledOnLock.gender}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Male">Male</SelectItem>
                  <SelectItem value="Female">Female</SelectItem>
                  <SelectItem value="Unspecified">Unspecified</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label className={triedSave && !patientName.trim() ? "text-destructive" : ""}>Patient Name *</Label>
            <Input value={patientName} onChange={e => setPatientName(e.target.value.toUpperCase())} placeholder="Full name" className="uppercase" disabled={patientLocked} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            {isPickup ? (
              <div>
                <Label className={triedSave && !manualAge.trim() ? "text-destructive" : ""}>Age *</Label>
                <Input value={manualAge} onChange={e => setManualAge(e.target.value)} placeholder="e.g. 35 Years" />
              </div>
            ) : (
              <div>
                <Label className={triedSave && !dob ? "text-destructive" : ""}>DOB * (dd-mm-yyyy)</Label>
                <Input
                  type="text"
                  inputMode="numeric"
                  value={dobDisplay}
                  maxLength={10}
                  placeholder="dd-mm-yyyy"
                  autoComplete="off"
                  disabled={patientLocked && filledOnLock.dob}
                  onChange={(e) => {
                    const next = maskDmyDob(e.target.value);
                    setDobDisplay(next.display);
                    setDob(next.iso);
                  }}
                />
                {age && <p className="text-xs text-muted-foreground mt-1">Age: {age}</p>}
              </div>
            )}
            {!isPickup && (
              <div>
                <Label>Doctor Name</Label>
                <DoctorAutocomplete value={doctorName} onChange={setDoctorName} placeholder="SELF" />
              </div>
            )}
          </div>

          {/* Email toggle */}
          <div>
            <button type="button" className="text-xs text-primary flex items-center gap-1" onClick={() => setShowEmail(!showEmail)}>
              {showEmail ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              {showEmail ? "Hide Email" : "Add Email (optional)"}
            </button>
            {showEmail && (
              <Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="patient@email.com" className="mt-1" />
            )}
          </div>

          {/* Address (above visit type, hidden for pickup point) */}
          {visitType !== "pickup_point" && (
            <div>
              <Label className={triedSave && !address.trim() ? "text-destructive" : ""}>Address *</Label>
              <Input value={address} onChange={e => setAddress(e.target.value.toUpperCase())} placeholder="Patient address" className="uppercase" disabled={patientLocked && filledOnLock.address} />
            </div>
          )}

          {/* Channel - hidden for pickup point */}
          {!isPickup && (
            <div>
              <Label>Channel (optional)</Label>
              <Select value={channelId} onValueChange={(v) => { setChannelId(v === "__none__" ? "" : v); }}>
                <SelectTrigger><SelectValue placeholder="No channel selected" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None</SelectItem>
                  {channels.map((ch: any) => (
                    <SelectItem key={ch.id} value={ch.id}>{ch.name} ({ch.billing_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedChannel && (
                <p className="text-xs text-muted-foreground mt-1">
                  {selectedChannel.billing_type === "credit" ? "Credit channel — no payment required now" : `Debit channel • Default discount: ${selectedChannel.default_discount_pct}%`}
                </p>
              )}
            </div>
          )}

          {/* Visit Type */}
          <div>
            <Label>Visit Type</Label>
            {homeVisitOnly ? (
              <p className="mt-1 text-sm font-medium">Home Visit</p>
            ) : (
              <RadioGroup value={visitType} onValueChange={(v) => { setVisitType(v); if (v !== "pickup_point") setPickupPointId(""); }} className="flex gap-4 mt-1">
                <div className="flex items-center gap-1.5">
                  <RadioGroupItem value="lab_visit" id="lab" /><Label htmlFor="lab" className="cursor-pointer text-sm">Lab Visit</Label>
                </div>
                <div className="flex items-center gap-1.5">
                  <RadioGroupItem value="home_visit" id="home" /><Label htmlFor="home" className="cursor-pointer text-sm">Home Visit</Label>
                </div>
                <div className="flex items-center gap-1.5">
                  <RadioGroupItem value="pickup_point" id="pickup" disabled={!!channelId} /><Label htmlFor="pickup" className={`cursor-pointer text-sm ${channelId ? "opacity-50" : ""}`}>Pickup Point</Label>
                </div>
              </RadioGroup>
            )}
          </div>

          {homeVisitOnly && (
            <div>
              <Label>Completed by (Phlebo)</Label>
              <Input
                value={completingPhleboName}
                readOnly
                disabled
                className="bg-muted"
              />
              <p className="text-[10px] text-muted-foreground mt-1">Locked to signed-in user</p>
            </div>
          )}

          {/* Report Language - hidden for pickup point */}
          {visitType !== "pickup_point" && (
            <div>
              <Label>Report Language</Label>
              <Select value={reportLanguage} onValueChange={setReportLanguage}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="English">English</SelectItem>
                  <SelectItem value="Hindi">Hindi</SelectItem>
                  <SelectItem value="Gujarati">Gujarati</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}



          {visitType !== "pickup_point" && !pickupPointId && (
            <EstimateReturnHistory
              mobile={mobileNumber}
              catalog={tests}
              selectedIds={selectedTests.map((test) => test.test_id)}
              onAddTest={addTest}
              umr={umrNumber}
              followUmr
              onUseName={(name) => {
                if (patientLocked) return;
                if (!patientName.trim() && name && name !== "—") setPatientName(name.toUpperCase());
              }}
            />
          )}

          {/* Test Selection */}
          <div>
            <Label>Select Tests *</Label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={testSearch}
                onChange={e => { setTestSearch(e.target.value); setTestHighlightIndex(0); }}
                placeholder="Search tests... (↑↓ to navigate, Enter to select)"
                className="pl-8"
                onKeyDown={(e) => {
                  const visible = debouncedTestSearch ? availableTests.slice(0, 20) : [];
                  if (visible.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setTestHighlightIndex(prev => Math.min(prev + 1, visible.length - 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setTestHighlightIndex(prev => Math.max(prev - 1, 0));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const idx = testHighlightIndex >= 0 && testHighlightIndex < visible.length ? testHighlightIndex : 0;
                    addTest(visible[idx].id);
                    setTestHighlightIndex(0);
                  }
                }}
              />
            </div>
            {restrictToPickupPrices && pickupPrices.length === 0 && (
              <p className="text-xs text-destructive mt-1">
                No tests configured for this pickup point. Add prices in Settings → Pickup Points → Custom Pricing, or enable "Allow all tests during registration".
              </p>
            )}
            {restrictToPickupPrices && pickupPrices.length > 0 && (
              <p className="text-xs text-muted-foreground mt-1">
                Showing only tests configured for this pickup point ({pickupPrices.length} eligible).
              </p>
            )}
            {debouncedTestSearch && availableTests.length > 0 && (
              <div className="border rounded-md mt-1 max-h-48 overflow-y-auto">
                {availableTests.slice(0, 20).map((t, i) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`w-full text-left px-3 py-2 text-sm transition-colors ${i === testHighlightIndex ? "bg-accent" : "hover:bg-accent"}`}
                    onClick={() => { addTest(t.id); setTestHighlightIndex(0); }}
                    onMouseEnter={() => setTestHighlightIndex(i)}
                  >
                    {t.test_name} — ₹{getTestPrice(t)}{t.item_type === "package" ? " 📦" : t.item_type === "combo" ? " 🧩" : t.item_type === "profile" ? " 📋" : ""}
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedTests.length > 0 && (
            <div className="space-y-1">
              {paramConflictSet.size > 0 && (
                <p className="text-xs text-destructive flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Red tests share parameters with a larger test — prefer removing them (saving without removal is allowed).
                </p>
              )}
              {selectedTests.map(t => {
                const conflicted = paramConflictSet.has(t.test_id);
                return (
                  <div
                    key={t.test_id}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 ${
                      conflicted ? "border-destructive bg-destructive/10" : ""
                    }`}
                  >
                    <span className={`text-sm font-medium whitespace-nowrap ${conflicted ? "text-destructive" : ""}`}>
                      {t.test_name}
                    </span>
                    <span className={`text-sm ${conflicted ? "text-destructive/80" : "text-muted-foreground"}`}>₹{t.price}</span>
                    {(() => {
                      const row = billing.testDetails.find((d: any) => d.test_id === t.test_id);
                      if (!row || !(row.discount > 0)) return null;
                      return (
                        <span className="text-[10px] text-primary whitespace-nowrap">
                          −₹{row.discount} ({row.effectiveDiscountPct}%)
                        </span>
                      );
                    })()}
                    {conflicted && (
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-destructive">
                        Duplicate params
                      </span>
                    )}
                    {t.fasting_required && <span className="text-xs text-destructive">Fasting</span>}
                    <div className="ml-auto flex items-center gap-1.5">
                      {isDiscountAllowed(t) && !isCreditPickup && !(channelId && selectedChannel) && (
                        <>
                          <Select value={t.individual_discount_type || ""} onValueChange={v => updateTestDiscount(t.test_id, "individual_discount_type", v || null)}>
                            <SelectTrigger className="w-16 h-7 text-xs"><SelectValue placeholder="—" /></SelectTrigger>
                            <SelectContent><SelectItem value="percent">%</SelectItem><SelectItem value="amount">₹</SelectItem></SelectContent>
                          </Select>
                          {t.individual_discount_type && (
                            <Input type="number" className="w-16 h-7 text-xs" value={t.individual_discount_value || ""}
                              onChange={e => updateTestDiscount(t.test_id, "individual_discount_value", parseFloat(e.target.value) || 0)} />
                          )}
                        </>
                      )}
                      {!t.discount_applicable && !allowIneligibleDiscount && (
                        <span className="text-[10px] text-destructive whitespace-nowrap">No disc.</span>
                      )}
                      <SelectedTestContentsButton item={t} />
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => removeTest(t.test_id)}><X className="h-3.5 w-3.5" /></Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Global Discount - hidden for credit pickup / HV charge-only (discount never on HVC) */}
          {isCreditPickup ? (
            <div className="rounded-lg border border-muted bg-muted/30 p-3">
              <p className="text-xs text-muted-foreground">Credit pickup point — discount not applicable</p>
            </div>
          ) : isHvChargeOnlyDraft ? (
            <div className="rounded-lg border border-muted bg-muted/30 p-3">
              <p className="text-xs text-muted-foreground">Home visit charge only — discount is not applicable</p>
            </div>
          ) : selectedTests.length > 0 ? (
            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded-lg border p-3 bg-muted/20">
                <Switch
                  checked={allowIneligibleDiscount}
                  onCheckedChange={setAllowIneligibleDiscount}
                  id="allow-ineligible-discount"
                />
                <div className="space-y-0.5">
                  <Label htmlFor="allow-ineligible-discount" className="cursor-pointer">
                    Allow discount on non-eligible items
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    When on, global/channel and per-item discounts apply to tests, packages, combos, and profiles
                    marked as not discount-eligible. Off by default for each new registration.
                  </p>
                </div>
              </div>

              {channelId && selectedChannel ? (
                <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 space-y-1">
                  <Label className="text-sm font-semibold">Channel Discount Applied</Label>
                  <p className="text-xs text-muted-foreground">
                    {selectedChannel.name} — {selectedChannel.default_discount_pct}% discount auto-applied
                    {allowIneligibleDiscount ? " to all selected items" : " to eligible tests"}
                  </p>
                  {!allowIneligibleDiscount && selectedTests.some(t => !t.discount_applicable) && (
                    <p className="text-xs text-destructive">
                      * {selectedTests.filter(t => !t.discount_applicable).map(t => t.test_name).join(", ")} — discount not applicable
                      (turn on the toggle above to include them)
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex items-end gap-3">
                  <div className="flex-1">
                    <Label>Global Discount</Label>
                    <div className="flex gap-2">
                      <Select value={globalDiscountType} onValueChange={(v: any) => setGlobalDiscountType(v)}>
                        <SelectTrigger className="w-20"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="percent">%</SelectItem><SelectItem value="amount">₹</SelectItem></SelectContent>
                      </Select>
                      <Input type="number" value={globalDiscountValue || ""} onChange={e => setGlobalDiscountValue(parseFloat(e.target.value) || 0)} />
                    </div>
                    {!allowIneligibleDiscount && selectedTests.some(t => !t.discount_applicable) && (
                      <p className="text-xs text-destructive mt-1">
                        * {selectedTests.filter(t => !t.discount_applicable).map(t => t.test_name).join(", ")} — discount not applicable
                        (turn on the toggle above to include them)
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* Home Visit Charges — primary patient only in HV multi-patient sessions */}
          {(visitType === "home_visit" || homeVisitOnly) && allowHvCharges && (
            <div>
              <Label>Home Visit Charges (₹)</Label>
              <Input type="number" value={homeVisitCharges || ""} onChange={e => setHomeVisitCharges(parseFloat(e.target.value) || 0)} />
              {selectedTests.length === 0 && (
                <p className="text-xs text-muted-foreground mt-1">
                  Leave tests empty and enter charges to create a home-visit-charge-only invoice.
                </p>
              )}
            </div>
          )}

          {/* Summary */}
          {(selectedTests.length > 0 || isHvChargeOnlyDraft) && (
            <div className="rounded-lg bg-muted p-4 space-y-1 text-sm">
              {isHvChargeOnlyDraft ? (
                <>
                  <div className="text-xs text-muted-foreground mb-1">
                    Home visit charge only — no tests selected (no lab pipeline)
                  </div>
                  <div className="flex justify-between"><span>Home Visit Charge</span><span className="font-medium">₹{billing.homeVisitCharges}</span></div>
                  <div className="flex justify-between border-t pt-1 font-bold"><span>Final Amount</span><span>₹{billing.finalAmount}</span></div>
                </>
              ) : (
                <>
                  <div className="flex justify-between"><span>Gross Amount</span><span className="font-medium">₹{billing.totalAmount}</span></div>
                  {billing.totalDiscount > 0 && <div className="flex justify-between text-primary"><span>Discount</span><span>-₹{billing.totalDiscount}</span></div>}
                  {billing.homeVisitCharges > 0 && <div className="flex justify-between"><span>Home Visit</span><span>+₹{billing.homeVisitCharges}</span></div>}
                  <div className="flex justify-between border-t pt-1 font-bold"><span>Final Amount</span><span>₹{billing.finalAmount}</span></div>
                  {billing.roundUpTarget != null && calculations.totalDiscount > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t mt-1">
                      <span className="text-xs text-muted-foreground">Round collect:</span>
                      <Button
                        type="button"
                        size="sm"
                        variant={billing.roundUpApplied ? "default" : "outline"}
                        className="h-7 text-xs"
                        onClick={() => setRoundUpSelected((v) => !v)}
                      >
                        {billing.roundUpApplied ? `Using ₹${billing.finalAmount}` : `Collect ₹${billing.roundUpTarget}`}
                      </Button>
                      {billing.roundUpApplied && (
                        <span className="text-[10px] text-muted-foreground">
                          Exact was ₹{calculations.finalAmount} — discount reduced so payable is a ₹10 multiple
                        </span>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Payment Section — deferred for HV multi-patient wizard */}
          {!deferPayment && !isCreditPickup && (selectedTests.length > 0 || isHvChargeOnlyDraft) && (
            <div className="space-y-3">
              <Label className="text-base font-semibold">Payment</Label>
              <div className="grid grid-cols-3 gap-2">
                {PAYMENT_MODES.map(mode => (
                  <label key={mode} className={`flex items-center gap-2 rounded-lg border p-2 cursor-pointer transition-colors text-sm ${selectedModes.has(mode) ? "border-primary bg-primary/5" : "border-border"}`}>
                    <Checkbox checked={selectedModes.has(mode)} onCheckedChange={() => toggleMode(mode)} />
                    {mode}
                  </label>
                ))}
              </div>
              {selectedModes.size > 0 && (
                <div className="space-y-2">
                  {Array.from(selectedModes).map(mode => {
                    const otherModesTotal = Array.from(selectedModes)
                      .filter(m => m !== mode)
                      .reduce((sum, m) => sum + (modeAmounts[m] || 0), 0);
                    const maxForThisMode = Math.max(0, billing.finalAmount - otherModesTotal);
                    return (
                      <div key={mode}>
                        <Label className="text-xs">{mode} Amount</Label>
                        <Input
                          type="number"
                          min={0}
                          max={maxForThisMode}
                          value={modeAmounts[mode] || ""}
                          onChange={e => {
                            const val = parseFloat(e.target.value) || 0;
                            setModeAmounts(prev => ({ ...prev, [mode]: Math.min(val, maxForThisMode) }));
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span>Paid: <strong>₹{paidAmount}</strong></span>
                {dueAmount > 0 && (
                  <span className="text-destructive flex items-center gap-2">
                    Due: <strong>₹{dueAmount}</strong>
                    {billing.roundUpTarget != null && !billing.roundUpApplied && calculations.totalDiscount > 0 && (
                      <Button type="button" size="sm" variant="outline" className="h-6 text-[11px]" onClick={() => setRoundUpSelected(true)}>
                        Collect ₹{billing.roundUpTarget}
                      </Button>
                    )}
                  </span>
                )}
              </div>
            </div>
          )}

          {deferPayment && (selectedTests.length > 0 || isHvChargeOnlyDraft) && (
            <div className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">
              Payment is collected once for all patients on this visit (after you finish adding patients).
            </div>
          )}

          {isCreditPickup && (selectedTests.length > 0 || isHvChargeOnlyDraft) && (
            <div className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">
              Credit billing — Payment will be collected in monthly billing cycle from <strong>{selectedPickup?.name}</strong>
            </div>
          )}

          {/* Remarks — isolated form so browser/site autofill cannot dump "PH PATHLABS" here */}
          <form autoComplete="off" onSubmit={(e) => e.preventDefault()}>
            <Label htmlFor="lims-reg-remarks">Remarks</Label>
            <Input
              id="lims-reg-remarks"
              name="lims_registration_remarks"
              value={remarks}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              onChange={e => setRemarks(e.target.value.toUpperCase())}
              placeholder="Optional remarks"
              className="uppercase"
            />
          </form>

          {/* STAT Toggle */}
          <div className="flex items-center justify-between rounded-lg border border-destructive/30 p-3">
            <div className="flex items-center gap-2">
              {isStat && <span className="relative flex h-3 w-3"><span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75"></span><span className="relative inline-flex rounded-full h-3 w-3 bg-destructive"></span></span>}
              <Label className="text-destructive font-semibold cursor-pointer" htmlFor="stat-toggle">STAT (Urgent)</Label>
            </div>
            <Switch id="stat-toggle" checked={isStat} onCheckedChange={setIsStat} className="data-[state=checked]:bg-destructive" />
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              className="shrink-0"
              onClick={resetForm}
              disabled={saveMutation.isPending}
            >
              <RotateCcw className="h-4 w-4 mr-2" />Reset Form
            </Button>
            <Button
              className="flex-1"
              onClick={() => {
                setTriedSave(true);
                if (homeVisitOnly && !(getCurrentUserName()?.trim() || completingPhleboName.trim())) {
                  toast.error("Signed-in user name required");
                  return;
                }
                if (!deferPayment && blockIfOverpaid(paidAmount, billing.finalAmount)) return;
                if (deferPayment) {
                  if (allowHvCharges && visitType === "home_visit" && (!homeVisitCharges || homeVisitCharges === 0)) {
                    setShowHvcConfirm(true);
                    return;
                  }
                  runAfterUmrGuard("session");
                  return;
                }
                if (visitType === "home_visit" && allowHvCharges && (!homeVisitCharges || homeVisitCharges === 0)) {
                  setShowHvcConfirm(true);
                  return;
                }
                runAfterUmrGuard("save");
              }}
              disabled={saveMutation.isPending || (selectedTests.length === 0 && !isHvChargeOnlyDraft)}
            >
              <Save className="h-4 w-4 mr-2" />
              {submitLabel || (deferPayment ? "Continue" : "Save & Generate Invoice")}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Home Visit Charges Confirmation Dialog */}
      <AlertDialog open={showHvcConfirm} onOpenChange={setShowHvcConfirm}>
        <AlertDialogContent className="max-w-sm">
          <AlertDialogHeader>
            <div className="mx-auto mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-600 dark:bg-amber-950 dark:text-amber-400">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <AlertDialogTitle className="text-center">Home Visit Charges Missing</AlertDialogTitle>
            <AlertDialogDescription className="text-center">
              Home Visit Charges are blank (₹0). Do you want to save without adding charges?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:justify-center gap-2">
            <AlertDialogCancel className="mt-0">Go Back</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                setShowHvcConfirm(false);
                if (!deferPayment && blockIfOverpaid(paidAmount, billing.finalAmount)) return;
                if (deferPayment) runAfterUmrGuard("session");
                else runAfterUmrGuard("save");
              }}
            >
              Save Without Charges
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <OverpaymentAlertDialog
        open={!!overpaymentInfo}
        onOpenChange={(o) => { if (!o) setOverpaymentInfo(null); }}
        collected={overpaymentInfo?.collected}
        billAmount={overpaymentInfo?.bill}
      />
    </div>
  );
};

export default PatientRegistration;
