import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import ReportTrendCharts from "@/components/report/ReportTrendCharts";
import { portalTrendApprovedRows } from "@/lib/portalTracking";
import { fetchPortalHistoricalTrends } from "@/lib/reportShareLinks";
import { buildReportHistoricalTrends, type TrendSeries } from "@/lib/reportHistoricalTrends";

/** Every trend chart this patient has up to this visit, not only tests booked today. Hidden when there is nothing to plot. */
export default function PortalHistoricalTrends({
  token,
  hideCurrentVisit = false,
  currentVisitIds = [],
}: {
  token: string;
  /** Due on this visit: keep the approved current result off the chart. */
  hideCurrentVisit?: boolean;
  currentVisitIds?: string[];
}) {
  const [trends, setTrends] = useState<TrendSeries[] | null>(null);
  const visitKey = currentVisitIds.map((id) => String(id || "").trim()).filter(Boolean).join("\n");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = await fetchPortalHistoricalTrends(token);
        if (cancelled) return;
        const parameterIds = Array.isArray(payload?.parameter_ids) ? payload.parameter_ids.map(String) : [];
        if (!payload?.umr_number || !payload?.registration_id || parameterIds.length === 0) {
          setTrends([]);
          return;
        }
        const visitIds = visitKey ? visitKey.split("\n") : [];
        if (payload.registration_id) visitIds.push(String(payload.registration_id));
        const built = await buildReportHistoricalTrends({
          umrNumber: payload.umr_number,
          registrationId: payload.registration_id,
          reportParameterIds: parameterIds,
          asOfIso: payload.as_of,
          gender: payload.gender,
          dob: payload.dob,
          preloaded: {
            analyticsParams: payload.analytics_params || [],
            rangeRows: payload.range_rows || [],
            approvedRows: portalTrendApprovedRows(payload.approved_rows || [], hideCurrentVisit, visitIds),
          },
        });
        if (!cancelled) setTrends(built.trends);
      } catch (error) {
        console.error("Failed to load historical trends:", error);
        if (!cancelled) setTrends([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, hideCurrentVisit, visitKey]);

  if (!trends || trends.length === 0) return null;

  return (
    <Card className="p-4 overflow-x-auto">
      <ReportTrendCharts trends={trends} forPdf={false} stackOnMobile />
    </Card>
  );
}
