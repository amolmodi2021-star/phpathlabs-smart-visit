import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar as DatePickerCalendar } from "@/components/ui/calendar";
import { Calendar as CalendarIcon, Search, Loader2 } from "lucide-react";
import { format, startOfDay, endOfDay, subDays } from "date-fns";

const PAGE_SIZE = 50;
const MAX_RANGE_MS = 92 * 24 * 60 * 60 * 1000;

type AnalyticsRow = {
  patient_name: string | null;
  invoice_number: string | null;
  sent_at: string;
  opens: number | string | null;
  last_open: string | null;
  downloads: number | string | null;
  due_amount: number | string | null;
};

function countOf(value: number | string | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function stamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "dd MMM yy, hh:mm a");
}

const ReportAnalytics = () => {
  const [dateFrom, setDateFrom] = useState<Date>(startOfDay(subDays(new Date(), 30)));
  const [dateTo, setDateTo] = useState<Date>(endOfDay(new Date()));
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  const rangeFrom = dateTo.getTime() - dateFrom.getTime() > MAX_RANGE_MS
    ? new Date(dateTo.getTime() - MAX_RANGE_MS)
    : dateFrom;

  const { data: rows = [], isLoading, isError } = useQuery({
    queryKey: ["report_analytics_list", rangeFrom.toISOString(), dateTo.toISOString()],
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("report_analytics_list", {
        p_from: rangeFrom.toISOString(),
        p_to: dateTo.toISOString(),
      });
      if (error) throw error;
      return (data || []) as AnalyticsRow[];
    },
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      String(row.patient_name || "").toLowerCase().includes(q)
      || String(row.invoice_number || "").toLowerCase().includes(q),
    );
  }, [rows, search]);

  const paged = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Report Analytics</h1>
        <p className="text-sm text-muted-foreground">Links sent to patients, newest invoice first</p>
      </div>

      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 gap-1.5">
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
                  setDateFrom(startOfDay(d));
                  setPage(0);
                }}
                initialFocus
                className="p-3 pointer-events-auto"
              />
            </PopoverContent>
          </Popover>
          <span className="text-sm text-muted-foreground">to</span>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 gap-1.5">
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
                  setDateTo(endOfDay(d));
                  setPage(0);
                }}
                initialFocus
                className="p-3 pointer-events-auto"
              />
            </PopoverContent>
          </Popover>
          <div className="relative ml-auto">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Patient or invoice"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              className="pl-8 h-9 w-64"
            />
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {isLoading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : isError ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Could not load report analytics.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-xs uppercase">
                <tr>
                  <th className="text-left p-2 font-medium">Patient</th>
                  <th className="text-left p-2 font-medium">Invoice</th>
                  <th className="text-left p-2 font-medium">Sent</th>
                  <th className="text-center p-2 font-medium">Opens</th>
                  <th className="text-left p-2 font-medium">Last open</th>
                  <th className="text-center p-2 font-medium">Downloads</th>
                  <th className="text-right p-2 font-medium">Due</th>
                </tr>
              </thead>
              <tbody>
                {paged.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-8 text-muted-foreground text-xs">
                      No links in this period.
                    </td>
                  </tr>
                ) : (
                  paged.map((row, index) => {
                    const due = countOf(row.due_amount);
                    return (
                      <tr key={`${row.invoice_number || "inv"}-${row.sent_at}-${index}`} className="border-t">
                        <td className="p-2 font-medium">{row.patient_name || "—"}</td>
                        <td className="p-2 font-mono text-xs">{row.invoice_number || "—"}</td>
                        <td className="p-2 text-xs whitespace-nowrap">{stamp(row.sent_at)}</td>
                        <td className="p-2 text-center">{countOf(row.opens)}</td>
                        <td className="p-2 text-xs whitespace-nowrap">{stamp(row.last_open)}</td>
                        <td className="p-2 text-center">{countOf(row.downloads)}</td>
                        <td className="p-2 text-right text-xs">
                          {due > 0 ? <span className="text-destructive font-medium">₹{due}</span> : <span className="text-muted-foreground">—</span>}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 && (
          <div className="p-2 border-t flex items-center justify-between">
            <Button variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              Prev
            </Button>
            <span className="text-xs text-muted-foreground">
              {page + 1} / {totalPages}
            </span>
            <Button variant="ghost" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
};

export default ReportAnalytics;
