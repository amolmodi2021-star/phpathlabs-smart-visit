import { useEffect, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FolderOpen, Download, Loader2 } from "lucide-react";
import { format } from "date-fns";
import { previousReportTestCount, sortPreviousReports } from "@/lib/portalTracking";

interface Row {
  id: string;
  registration_id: string;
  invoice_number: string | null;
  registration_date: string | null;
  approval_date: string | null;
  test_results: any;
}

interface Props {
  reports: Row[];
  token: string;
  onDownload: (registrationId: string) => void;
  /** When a balance remains, older reports stay listed but cannot be opened. */
  downloadLocked?: boolean;
}

const DOWNLOAD_MSG = "lims-portal-pdf";

const PreviousReportsSection = ({ reports, token, onDownload, downloadLocked = false }: Props) => {
  const [showAll, setShowAll] = useState(false);
  const [job, setJob] = useState<{ id: string; percent: number; error: string | null } | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearFrame = () => {
    frameRef.current?.remove();
    frameRef.current = null;
  };

  const clearTimer = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        registrationId?: string;
        status?: string;
        percent?: number;
        message?: string;
        filename?: string;
        buffer?: ArrayBuffer;
      } | null;
      if (!data || data.type !== DOWNLOAD_MSG) return;
      const activeId = jobIdRef.current;
      if (!activeId || data.registrationId !== activeId) return;
      if (data.status === "error") {
        clearTimer();
        jobIdRef.current = null;
        clearFrame();
        setJob({ id: activeId, percent: 0, error: data.message || "Download failed" });
        window.setTimeout(() => setJob((current) => (current?.id === activeId ? null : current)), 4000);
        return;
      }
      const percent = Math.max(0, Math.min(100, Number(data.percent) || 0));
      setJob({ id: activeId, percent, error: null });
      if (data.status === "done") {
        if (data.buffer) {
          const blob = new Blob([data.buffer], { type: "application/pdf" });
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = data.filename || "Report.pdf";
          document.body.appendChild(link);
          link.click();
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        clearTimer();
        window.setTimeout(() => {
          if (jobIdRef.current === activeId) {
            jobIdRef.current = null;
            clearFrame();
            setJob(null);
          }
        }, 1200);
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimer();
      clearFrame();
    };
  }, []);

  const startDownload = (registrationId: string) => {
    if (downloadLocked || jobIdRef.current) return;
    clearTimer();
    clearFrame();
    jobIdRef.current = registrationId;
    setJob({ id: registrationId, percent: 5, error: null });
    const frame = document.createElement("iframe");
    frame.title = "Report download";
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;left:-12000px;top:0;width:900px;height:1400px;border:0;opacity:0;pointer-events:none;";
    frame.src = `/lims/report/${encodeURIComponent(registrationId)}?public=${encodeURIComponent(token)}&dl=1`;
    document.body.appendChild(frame);
    frameRef.current = frame;
    void onDownload(registrationId);
    timerRef.current = window.setTimeout(() => {
      if (jobIdRef.current !== registrationId) return;
      jobIdRef.current = null;
      clearFrame();
      setJob({ id: registrationId, percent: 0, error: "Download timed out" });
      window.setTimeout(() => setJob((current) => (current?.id === registrationId ? null : current)), 4000);
    }, 6 * 60 * 1000);
  };
  if (!reports || reports.length === 0) return null;
  const ordered = sortPreviousReports(reports);
  const visible = showAll ? ordered : ordered.slice(0, 5);

  const fmt = (iso: string | null) => {
    if (!iso) return "—";
    try {
      return format(new Date(iso), "dd-MM-yyyy");
    } catch {
      return "—";
    }
  };

  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 mb-3">
        <FolderOpen className="h-4 w-4 text-primary" />
        <h3 className="font-semibold text-sm">Previous Reports</h3>
        <Badge variant="secondary" className="text-[10px]">
          {ordered.length}
        </Badge>
      </div>
      <p className="text-[11px] text-muted-foreground mb-3">
        {downloadLocked
          ? "Previous reports open after the pending balance is cleared."
          : "Download previously approved reports for this patient."}
      </p>
      <div className="divide-y">
        {visible.map((r) => {
          const tests = previousReportTestCount(r.test_results);
          return (
          <div key={r.id} className="py-2 flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {fmt(r.registration_date || r.approval_date)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Invoice {r.invoice_number || "—"} · {tests} test
                {tests === 1 ? "" : "s"}
              </p>
            </div>
            {downloadLocked ? (
              <span className="text-[11px] text-muted-foreground">Payment pending</span>
            ) : job?.id === r.registration_id ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {job.error ? (
                  <span className="text-destructive">{job.error}</span>
                ) : (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Downloading {job.percent}%
                  </>
                )}
              </span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="gap-1"
                disabled={!!job && !job.error}
                onClick={() => startDownload(r.registration_id)}
              >
                <Download className="h-3.5 w-3.5" /> Download
              </Button>
            )}
          </div>
          );
        })}
      </div>
      {ordered.length > 5 && (
        <div className="mt-2 text-center">
          <Button variant="ghost" size="sm" onClick={() => setShowAll((s) => !s)}>
            {showAll ? "Show less" : `Show ${ordered.length - 5} more`}
          </Button>
        </div>
      )}
    </Card>
  );
};

export default PreviousReportsSection;
