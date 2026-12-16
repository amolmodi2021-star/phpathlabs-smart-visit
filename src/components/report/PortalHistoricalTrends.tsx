import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import ReportTrendCharts from "@/components/report/ReportTrendCharts";
import { fetchPortalHistoricalTrends } from "@/lib/reportShareLinks";
import { buildReportHistoricalTrends, type TrendSeries } from "@/lib/reportHistoricalTrends";

/** Every trend chart this patient has up to this visit, not only tests booked today. Hidden when there is nothing to plot. */
export default function PortalHistoricalTrends({ token }: { token: string }) {
  const [trends, setTrends] = useState<TrendSeries[] | null>(null);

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
        const built = await buildReportHistoricalTrends({
          umrNumber: payload.umr_number,
          registrationId: payload.registration_id,
          reportParameterIds: parameterIds,
          frozenTrends: payload.frozen_trends,
          asOfIso: payload.as_of,
          gender: payload.gender,
          dob: payload.dob,
          preloaded: {
            analyticsParams: payload.analytics_params || [],
            rangeRows: payload.range_rows || [],
            approvedRows: payload.approved_rows || [],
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
  }, [token]);

  if (!trends || trends.length === 0) return null;

  return (
    <Card className="p-4 overflow-x-auto">
      <ReportTrendCharts trends={trends} forPdf={false} stackOnMobile />
    </Card>
  );
}
