import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { applyDispatchSent } from "@/lib/dispatchSentSignal";

/** When a report is sent, drop it from other open Dispatch screens. No timer and no list download. */
export function useAutoDispatchAllApproved() {
  const qc = useQueryClient();

  useEffect(() => {
    if (typeof window === "undefined" || window.parent !== window) return;
    let stopped = false;

    const channel = supabase
      .channel("lims-dispatch-notify")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "lims_dispatch_notify" },
        (payload) => {
          const row = (payload as { new?: { registration_id?: string; fully_sent?: boolean } }).new;
          if (stopped || !row?.registration_id) return;
          applyDispatchSent(qc, row.registration_id, row.fully_sent !== false);
        },
      )
      .subscribe();

    return () => {
      stopped = true;
      void supabase.removeChannel(channel);
    };
  }, [qc]);
}
