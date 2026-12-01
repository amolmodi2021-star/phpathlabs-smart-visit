import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isAuthenticated } from "@/lib/auth";
import { runAutoDispatchTick } from "@/lib/autoDispatchAllApproved";

/** While someone is signed in, send All Approved reports that have waited 30 minutes, and refresh Dispatch when a report goes out. */
export function useAutoDispatchAllApproved() {
  const qc = useQueryClient();

  useEffect(() => {
    if (typeof window === "undefined" || window.parent !== window) return;
    let stopped = false;
    let refreshTimer: number | null = null;

    const tick = () => {
      if (stopped || !isAuthenticated()) return;
      void runAutoDispatchTick(qc);
    };

    const refreshDispatch = () => {
      if (refreshTimer != null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (stopped) return;
        void qc.invalidateQueries({ queryKey: ["dispatch_regs"] });
        void qc.invalidateQueries({ queryKey: ["dispatch_filtered_ids"] });
        void qc.invalidateQueries({ queryKey: ["dispatch_detail_results"] });
        void qc.invalidateQueries({ queryKey: ["dispatch_detail_snips"] });
      }, 400);
    };

    const first = window.setTimeout(tick, 20_000);
    const every = window.setInterval(tick, 60_000);
    const channel = supabase
      .channel("lims-dispatch-notify")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "lims_dispatch_notify" },
        () => refreshDispatch(),
      )
      .subscribe();

    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(every);
      if (refreshTimer != null) window.clearTimeout(refreshTimer);
      void supabase.removeChannel(channel);
    };
  }, [qc]);
}
