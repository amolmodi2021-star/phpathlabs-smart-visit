import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { ensureApprovedReportSnapshotHealed } from "@/lib/patientResultLookup";
import { maybeQueueGoogleReviewAfterDispatch } from "@/lib/googleReviewRequest";
import { propagateRegistrationChange } from "@/lib/limsPropagation";
import { patientDisplayName } from "@/lib/patientDisplayName";
import { toast } from "sonner";

type DueRow = {
  registration_id: string;
  ready_since: string;
  mobile_number: string | null;
  patient_name: string | null;
  title: string | null;
  gender: string | null;
  invoice_number: string | null;
  due_amount: number | null;
  pickup_point_id: string | null;
  visit_type: string | null;
  created_at: string | null;
  hv_charge_only: boolean | null;
  approved_test_ids: string[] | null;
  reportable_test_ids: string[] | null;
};

let ticking = false;
let creditIds: Set<string> | null = null;
let creditLoadedAt = 0;

function sendablePhone(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(-10);
  return "";
}

async function creditPickupIds(): Promise<Set<string>> {
  if (creditIds && Date.now() - creditLoadedAt < 10 * 60 * 1000) return creditIds;
  const { data } = await supabase.from("pickup_points").select("id").eq("billing_type", "credit");
  creditIds = new Set((data || []).map((row: { id: string }) => row.id));
  creditLoadedAt = Date.now();
  return creditIds;
}

function paymentBlocked(row: DueRow, credits: Set<string>): boolean {
  if (Number(row.due_amount || 0) <= 0) return false;
  if (row.pickup_point_id && credits.has(row.pickup_point_id)) return false;
  return true;
}

function actorId(): string {
  const key = "phpl-auto-dispatch-actor";
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const next = `auto-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(key, next);
    return next;
  } catch {
    return "auto-dispatch";
  }
}

export async function registrationHasUnsentApprovedTests(registrationId: string): Promise<boolean> {
  const [{ data: results }, { data: snips }] = await Promise.all([
    supabase.from("patient_results").select("test_id").eq("registration_id", registrationId).eq("status", "approved").limit(1),
    supabase.from("outsourced_test_snips").select("test_id").eq("registration_id", registrationId).eq("outsource_status", "approved").limit(1),
  ]);
  return (results || []).length > 0 || (snips || []).length > 0;
}

function queueReportInFrame(registrationId: string, testIds: string[], phone: string): Promise<boolean> {
  const tests = testIds.filter(Boolean).join(",");
  if (!registrationId || !tests) return Promise.resolve(false);
  const url =
    `/lims/report/${registrationId}?tests=${encodeURIComponent(tests)}&queueWa=1&waPhone=${encodeURIComponent(phone)}`;

  return new Promise((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-10000px;top:0;border:0";
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      iframe.remove();
      resolve(ok);
    };
    const onMsg = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.type !== "lims-report-wa-queue") return;
      if (data.registrationId !== registrationId) return;
      finish(!!data.ok);
    };
    const timer = window.setTimeout(() => finish(false), 240_000);
    window.addEventListener("message", onMsg);
    iframe.src = url;
    document.body.appendChild(iframe);
  });
}

async function markTestsDispatched(qc: QueryClient, row: DueRow) {
  const ids = (row.approved_test_ids || []).filter(Boolean);
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  await supabase.from("patient_results").update({
    status: "dispatched",
    dispatched_at: now,
    dispatched_by: "Auto dispatch",
  } as any).eq("registration_id", row.registration_id).eq("status", "approved").in("test_id", ids);
  await supabase.from("outsourced_test_snips").update({
    outsource_status: "dispatched",
    dispatched_at: now,
    dispatched_by: "Auto dispatch",
  } as any).eq("registration_id", row.registration_id).eq("outsource_status", "approved").in("test_id", ids);
  await supabase.from("patient_registrations").update({ status: "dispatched" } as any).eq("id", row.registration_id);

  const approved = new Set(ids);
  const tests = (row.reportable_test_ids || ids).map((testId) => ({
    testId,
    status: approved.has(testId) ? "approved" : "dispatched",
  }));
  try {
    await maybeQueueGoogleReviewAfterDispatch({
      registration: row,
      tests,
      dispatchingTestIds: ids,
      dispatchedAt: new Date(now),
      hvChargeOnly: !!row.hv_charge_only,
    });
  } catch (err) {
    console.warn("auto dispatch google review skipped", err);
  }
  try {
    await propagateRegistrationChange(qc, row.registration_id, ["dispatch", "doctor_approval"]);
  } catch (err) {
    console.warn("auto dispatch propagate skipped", err);
  }
}

/** Send at most one All Approved report that has been waiting 30 minutes. */
export async function runAutoDispatchTick(qc: QueryClient): Promise<void> {
  if (ticking) return;
  if (typeof window === "undefined" || window.parent !== window) return;
  ticking = true;
  try {
    const { data, error } = await (supabase as any).rpc("lims_auto_dispatch_due");
    if (error || !Array.isArray(data) || data.length === 0) return;
    const credits = await creditPickupIds();
    for (const row of data as DueRow[]) {
      if (!row?.registration_id || paymentBlocked(row, credits)) continue;
      const phone = sendablePhone(row.mobile_number);
      if (!phone) continue;
      const reportable = (row.reportable_test_ids || []).filter(Boolean);
      const approved = (row.approved_test_ids || []).filter(Boolean);
      if (approved.length === 0 || reportable.length === 0) continue;

      const claim = await (supabase as any).rpc("lims_claim_dispatch_send", {
        p_registration_id: row.registration_id,
        p_ready_since: row.ready_since,
        p_actor: actorId(),
      });
      if (claim.error || claim.data !== true) continue;

      let ok = false;
      try {
        toast.message(`Sending approved report automatically — ${patientDisplayName(row)}`);
        await ensureApprovedReportSnapshotHealed(supabase, row.registration_id).catch(() => 0);
        ok = await queueReportInFrame(row.registration_id, reportable, phone);
        if (ok) {
          await markTestsDispatched(qc, row);
          await supabase.from("lims_dispatch_notify" as any).insert({ registration_id: row.registration_id });
          await qc.invalidateQueries({ queryKey: ["dispatch_regs"] });
          await qc.invalidateQueries({ queryKey: ["dispatch_filtered_ids"] });
          await qc.invalidateQueries({ queryKey: ["dispatch_detail_results", row.registration_id] });
          await qc.invalidateQueries({ queryKey: ["dispatch_detail_snips", row.registration_id] });
          toast.success(`Report sent automatically — ${patientDisplayName(row)}`);
        }
      } catch (err) {
        console.warn("auto dispatch failed", err);
        if (!ok) ok = false;
      } finally {
        await (supabase as any).rpc("lims_finish_dispatch_send", {
          p_registration_id: row.registration_id,
          p_ok: ok,
        });
      }
      break;
    }
  } catch (err) {
    console.warn("auto dispatch tick failed", err);
  } finally {
    ticking = false;
  }
}
