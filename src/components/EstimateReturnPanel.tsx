import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mobileLast10 } from "@/lib/knownAddresses";
import {
  buildUmrReturnHistory,
  fetchRegistrationsForMobile,
  fetchUmrReturnRows,
  summarizeMobileRegistrations,
  type LifetimeTest,
  type ResultPoint,
} from "@/lib/estimateReturnHistory";

type CatalogTest = { id: string; test_name?: string };

interface EstimateReturnPanelProps {
  mobile: string;
  catalog: CatalogTest[];
  selectedIds: string[];
  onAddTest: (testId: string) => void;
  onUseName: (name: string) => void;
}

function dayLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "dd MMM yy");
}

function flagLabel(flag: string, abnormal: boolean): string {
  const value = flag.trim().toUpperCase();
  if (value === "H" || value === "HH" || value === "HIGH" || value.includes("HH")) return "High";
  if (value === "L" || value === "LL" || value === "LOW" || value.includes("LL")) return "Low";
  return abnormal ? "Abnormal" : "";
}

function ResultLines({ test, points }: { test: LifetimeTest; points: ResultPoint[] }) {
  if (points.length === 0) {
    return <p className="px-2 pb-2 text-xs text-muted-foreground">No approved result yet</p>;
  }
  return (
    <div className="space-y-1 px-2 pb-2">
      {points.map((point, index) => {
        const showParameter = point.parameterName && point.parameterName.toLowerCase() !== test.testName.toLowerCase();
        const mark = flagLabel(point.flag, point.abnormal);
        return (
          <p key={`${point.registrationId}-${point.parameterName}-${index}`} className={`text-xs leading-snug ${point.abnormal ? "font-medium text-warning" : "text-muted-foreground"}`}>
            {dayLabel(point.registeredOn)}
            {showParameter ? ` · ${point.parameterName}` : ""}
            {` · ${point.value}${point.unit ? ` ${point.unit}` : ""}`}
            {` · ${point.referenceRange || "—"}`}
            {mark ? ` · ${mark}` : ""}
          </p>
        );
      })}
    </div>
  );
}

export default function EstimateReturnPanel({ mobile, catalog, selectedIds, onAddTest, onUseName }: EstimateReturnPanelProps) {
  const mobile10 = mobileLast10(mobile);
  const [readyMobile, setReadyMobile] = useState(mobile10);
  const [listOpen, setListOpen] = useState(false);
  const [selectedUmr, setSelectedUmr] = useState("");
  const [visitIndex, setVisitIndex] = useState(Number.MAX_SAFE_INTEGER);
  const [openTest, setOpenTest] = useState<{ key: string; where: "visit" | "life" } | null>(null);
  const [showOther, setShowOther] = useState(false);
  const [showAllResults, setShowAllResults] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setReadyMobile(mobile10), 350);
    return () => clearTimeout(timer);
  }, [mobile10]);

  useEffect(() => {
    setListOpen(false);
    setSelectedUmr("");
    setVisitIndex(Number.MAX_SAFE_INTEGER);
    setOpenTest(null);
    setShowOther(false);
  }, [readyMobile]);

  const mobileQuery = useQuery({
    queryKey: ["estimate_return_mobile", readyMobile],
    enabled: readyMobile.length === 10,
    queryFn: async () => summarizeMobileRegistrations(await fetchRegistrationsForMobile(readyMobile)),
  });

  const historyQuery = useQuery({
    queryKey: ["estimate_return_umr", selectedUmr],
    enabled: !!selectedUmr,
    queryFn: async () => {
      const { regs, reports } = await fetchUmrReturnRows(selectedUmr);
      return buildUmrReturnHistory(regs, reports);
    },
  });

  if (mobile10.length !== 10) return null;

  const summary = mobileQuery.data;
  const history = historyQuery.data;
  const visits = history?.visits || [];
  const safeIndex = visits.length === 0 ? 0 : Math.min(visitIndex, visits.length - 1);
  const visit = visits[safeIndex];
  const selected = summary?.patients.find((patient) => patient.umr === selectedUmr);
  const abnormal = (history?.tests || []).filter((test) => test.everAbnormal);
  const other = (history?.tests || []).filter((test) => !test.everAbnormal);
  const selectedSet = new Set(selectedIds);

  const addCatalogTest = (testId: string, testName: string) => {
    const byId = catalog.find((item) => item.id === testId);
    const byName = catalog.find((item) => String(item.test_name || "").trim().toLowerCase() === testName.trim().toLowerCase());
    const match = byId || byName;
    if (!match) return;
    if (!selectedSet.has(match.id)) onAddTest(match.id);
  };

  const toggleResults = (key: string, where: "visit" | "life") => {
    setShowAllResults(false);
    setOpenTest((prev) => (prev?.key === key && prev.where === where ? null : { key, where }));
  };

  const renderAdd = (testId: string, testName: string) => {
    const byId = catalog.find((item) => item.id === testId);
    const byName = catalog.find((item) => String(item.test_name || "").trim().toLowerCase() === testName.trim().toLowerCase());
    const match = byId || byName;
    const added = !!match && selectedSet.has(match.id);
    return (
      <Button
        type="button"
        size="sm"
        variant={added ? "secondary" : "outline"}
        className="h-7 shrink-0 px-2 text-xs"
        disabled={!match || added}
        onClick={() => addCatalogTest(testId, testName)}
      >
        {added ? "Added" : "Add"}
      </Button>
    );
  };

  const renderHistory = (test: LifetimeTest | undefined, where: "visit" | "life") => {
    if (!test || openTest?.key !== test.key || openTest.where !== where) return null;
    const points = test.points;
    const visible = points.length <= 8 || showAllResults ? points : points.filter((point) => point.abnormal);
    return (
      <div>
        <ResultLines test={test} points={visible} />
        {points.length > 8 && !showAllResults && (
          <button type="button" className="px-2 pb-2 text-xs text-primary" onClick={() => setShowAllResults(true)}>
            Show all {points.length} results
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="rounded-md border bg-muted/40 p-2 space-y-2">
      {mobileQuery.isLoading && <p className="text-xs text-muted-foreground">Checking this number…</p>}
      {mobileQuery.isError && <p className="text-xs text-destructive">Could not load earlier visits.</p>}
      {summary && summary.patients.length === 0 && !summary.firstVisit && (
        <p className="text-xs text-muted-foreground">No earlier visit on this number.</p>
      )}
      {summary && (summary.patients.length > 0 || summary.firstVisit) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {summary.patients.length > 0 ? (
            <button
              type="button"
              className="min-h-8 font-semibold underline-offset-2 hover:underline"
              onClick={() => setListOpen((open) => !open)}
            >
              {summary.patients.length} patient{summary.patients.length === 1 ? "" : "s"}
            </button>
          ) : (
            <span className="font-semibold">0 patients</span>
          )}
          <span className="text-xs text-muted-foreground">First {dayLabel(summary.firstVisit)}</span>
          <span className="text-xs text-muted-foreground">Last {dayLabel(summary.lastVisit)}</span>
        </div>
      )}

      {listOpen && summary && summary.patients.length > 0 && (
        <div className="divide-y rounded-md border bg-background">
          {summary.patients.map((patient) => (
            <button
              key={patient.umr}
              type="button"
              className="block w-full px-2 py-2 text-left"
              onClick={() => {
                setSelectedUmr(patient.umr);
                setListOpen(false);
                setVisitIndex(Number.MAX_SAFE_INTEGER);
                setOpenTest(null);
                setShowOther(false);
                onUseName(patient.displayName);
              }}
            >
              <span className="block text-sm font-medium">{patient.umr}</span>
              <span className="block text-xs text-muted-foreground">{patient.displayName}</span>
            </button>
          ))}
        </div>
      )}

      {selected && (
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{selected.displayName}</p>
              <p className="text-xs text-muted-foreground">{selected.umr}</p>
            </div>
            <button type="button" className="shrink-0 text-xs text-primary" onClick={() => { setSelectedUmr(""); setListOpen(true); }}>
              Change
            </button>
          </div>

          {historyQuery.isLoading && <p className="text-xs text-muted-foreground">Loading tests…</p>}
          {historyQuery.isError && <p className="text-xs text-destructive">Could not load this patient's tests.</p>}

          {visit && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <Button type="button" size="icon" variant="outline" className="h-8 w-8" disabled={safeIndex === 0} onClick={() => { setVisitIndex(safeIndex - 1); setOpenTest(null); }}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <p className="text-center text-xs">
                  Visit {safeIndex + 1} of {visits.length}
                  <span className="block text-muted-foreground">{dayLabel(visit.registeredOn)}</span>
                </p>
                <Button type="button" size="icon" variant="outline" className="h-8 w-8" disabled={safeIndex >= visits.length - 1} onClick={() => { setVisitIndex(safeIndex + 1); setOpenTest(null); }}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              {visit.tests.map((test) => {
                const full = history?.tests.find((item) => item.key === test.key);
                return (
                  <div key={test.key} className={`rounded-md border ${test.everAbnormal ? "border-warning/50 bg-warning/10" : "bg-background"}`}>
                    <div className="flex items-center gap-2 px-2 py-1.5">
                      <button type="button" className="min-w-0 flex-1 text-left text-sm" onClick={() => full && toggleResults(test.key, "visit")}>
                        {test.testName}
                        {test.everAbnormal && <span className="text-warning"> · was abnormal</span>}
                      </button>
                      {renderAdd(test.testId, test.testName)}
                    </div>
                    {renderHistory(full, "visit")}
                  </div>
                );
              })}
            </div>
          )}

          {history && history.tests.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Lifetime</p>
              {abnormal.map((test) => (
                <div key={test.key} className="rounded-md border border-warning/50 bg-warning/10">
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <button type="button" className="min-w-0 flex-1 text-left text-sm" onClick={() => toggleResults(test.key, "life")}>
                      {test.testName}
                      <span className="text-warning"> · was abnormal</span>
                      <span className="text-muted-foreground"> · {test.timesBooked}×</span>
                    </button>
                    {renderAdd(test.testId, test.testName)}
                  </div>
                  {renderHistory(test, "life")}
                </div>
              ))}
              {other.length > 0 && abnormal.length > 0 && (
                <button type="button" className="text-xs text-primary" onClick={() => setShowOther((open) => !open)}>
                  {showOther ? "Hide" : "Other tests"} ({other.length})
                </button>
              )}
              {(showOther || abnormal.length === 0) && other.map((test) => (
                <div key={test.key} className="rounded-md border bg-background">
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <button type="button" className="min-w-0 flex-1 text-left text-sm" onClick={() => toggleResults(test.key, "life")}>
                      {test.testName}
                      <span className="text-muted-foreground"> · {test.timesBooked}×</span>
                    </button>
                    {renderAdd(test.testId, test.testName)}
                  </div>
                  {renderHistory(test, "life")}
                </div>
              ))}
            </div>
          )}
          {history && history.tests.length === 0 && !historyQuery.isLoading && (
            <p className="text-xs text-muted-foreground">No tests booked for this UMR.</p>
          )}
        </div>
      )}
    </div>
  );
}
