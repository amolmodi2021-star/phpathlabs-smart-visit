import type { QueryClient } from "@tanstack/react-query";
import type { DispatchListMode } from "@/lib/limsPendingCandidates";

type SentMark = { at: number; fullySent: boolean };

const sent = new Map<string, SentMark>();
const listeners = new Set<() => void>();
let version = 0;

function bump() {
  version += 1;
  listeners.forEach((fn) => fn());
}

/** Remember a report that just went out, so open Dispatch screens can drop it without downloading the list again. */
export function applyDispatchSent(qc: QueryClient, registrationId: string, fullySent: boolean) {
  if (!registrationId) return;
  sent.set(registrationId, { at: Date.now(), fullySent });
  patchDispatchCaches(qc, registrationId, fullySent);
  bump();
}

export function subscribeDispatchSent(onChange: () => void) {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export function getDispatchSentVersion() {
  return version;
}

export function isDispatchRowHidden(registrationId: string, listMode: DispatchListMode) {
  const mark = sent.get(registrationId);
  if (!mark) return false;
  if (listMode === "all_approved" || listMode === "partially_approved") return true;
  if (listMode === "pending_dispatch" && mark.fullySent) return true;
  return false;
}

/**
 * A newer server list that still contains this registration means it is genuinely
 * waiting again (a later test was approved). Show it. Ignore a list fetched before the send.
 */
export function releaseDispatchSentIfListed(listMode: DispatchListMode, ids: string[], fetchedAt: number) {
  if (listMode === "all") return;
  if (!fetchedAt || ids.length === 0) return;
  let changed = false;
  const present = new Set(ids);
  for (const [id, mark] of sent) {
    if (fetchedAt > mark.at + 8000 && present.has(id)) {
      sent.delete(id);
      changed = true;
    }
  }
  if (changed) bump();
}

function patchDispatchCaches(qc: QueryClient, registrationId: string, fullySent: boolean) {
  const nextStatus = fullySent ? "dispatched" : "partially_dispatched";
  qc.setQueriesData({ queryKey: ["dispatch_regs"] }, (old: unknown) => {
    if (!Array.isArray(old)) return old;
    let changed = false;
    const next = old.map((row: any) => {
      if (row?.id !== registrationId || row.status === nextStatus) return row;
      changed = true;
      return { ...row, status: nextStatus };
    });
    return changed ? next : old;
  });

  for (const [key, data] of qc.getQueriesData<any[]>({ queryKey: ["dispatch_detail_results"] })) {
    if (key[1] !== registrationId || !Array.isArray(data)) continue;
    qc.setQueryData(
      key,
      data.map((row) => (row?.status === "approved" ? { ...row, status: "dispatched" } : row)),
    );
  }
  for (const [key, data] of qc.getQueriesData<any[]>({ queryKey: ["dispatch_detail_snips"] })) {
    if (key[1] !== registrationId || !Array.isArray(data)) continue;
    qc.setQueryData(
      key,
      data.map((row) =>
        row?.outsource_status === "approved" ? { ...row, outsource_status: "dispatched" } : row,
      ),
    );
  }
}
