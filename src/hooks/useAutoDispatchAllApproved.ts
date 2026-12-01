import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isAuthenticated } from "@/lib/auth";
import { runAutoDispatchTick } from "@/lib/autoDispatchAllApproved";
import { applyDispatchSent } from "@/lib/dispatchSentSignal";

/** While someone is signed in, send All Approved reports that have waited 30 minutes, and refresh Dispatch when a report goes out. */
export function useAutoDispatchAllApproved() {
  const qc = useQueryClient();

  useEffect(() => {
    if (typeof window === "undefined" || window.parent !== window) return;
    let stopped = false;

    const tick = () => {
      if (stopped || !isAuthenticated()) return;
      void runAutoDispatchTick(qc);
    };

    const first = window.setTimeout(tick, 20_000);
    const every = window.setInterval(tick, 60_000);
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
      window.clearTimeout(first);
      window.clearInterval(every);
      void supabase.removeChannel(channel);
    };
  }, [qc]);
}
