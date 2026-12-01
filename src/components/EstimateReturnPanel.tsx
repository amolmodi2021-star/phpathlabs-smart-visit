import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { differenceInMonths, format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mobileLast10 } from "@/lib/knownAddresses";
import {
  attachPackageContents,
  buildUmrReturnHistory,
  fetchAbnormalVisits,
  fetchLastAbnormal,
  fetchPackageContents,
  fetchVisitAbnormal,
  fetchRegistrationsForMobile,
  fetchUmrRegistrations,
  summarizeMobileRegistrations,
  type LastAbnormalRow,
  type LifetimeTest,
  type PackageMember,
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

function agoLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const total = differenceInMonths(new Date(), date);
  if (total <= 0) return "0mo";
  const years = Math.floor(total / 12);
  const months = total % 12;
  if (years === 0) return `${months}mo`;
  if (months === 0) return `${years}yr`;
  return `${years}yr ${months}mo`;
}

function LifetimeFacts({ iso, times }: { iso: string; times: number }) {
  return (
    <div className="mt-0.5 grid grid-cols-[5.4rem_4.6rem_2.4rem] gap-x-2 text-xs text-muted-foreground">
      <span className="whitespace-nowrap">{dayLabel(iso)}</span>
      <span className="whitespace-nowrap">{agoLabel(iso)}</span>
      <span className="whitespace-nowrap text-right tabular-nums">{times}×</span>
    </div>
  );
}

function flagLabel(flag: string, abnormal: boolean): string {
  const value = flag.trim().toUpperCase();
  if (value === "H" || value === "HH" || value === "HIGH" || value.includes("HH")) return "High";
  if (value === "L" || value === "LL" || value === "LOW" || value.includes("LL")) return "Low";
  return abnormal ? "Abnormal" : "";
}

function resultText(row: LastAbnormalRow): string {
  const value = row.value;
  if (!row.unit || value.toLowerCase().includes(row.unit.toLowerCase())) return value;
  return `${value} ${row.unit}`;
}

function nameText(row: LastAbnormalRow): string {
  return row.parameterName || row.testName || "—";
}

function ResultTable({ rows, empty }: { rows: LastAbnormalRow[]; empty: string }) {
  if (rows.length === 0) {
    return <p className="px-2 pb-2 text-xs text-muted-foreground">{empty}</p>;
  }
  return (
    <div className="overflow-x-auto px-1 pb-2">
      <table className="w-full min-w-[34rem] border-collapse text-left text-[11px]">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="px-1 py-1 font-medium">Date</th>
            <th className="px-1 py-1 font-medium">Parameter</th>
            <th className="px-1 py-1 font-medium">Result</th>
            <th className="px-1 py-1 font-medium">Reference range</th>
            <th className="px-1 py-1 font-medium">High / Low</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.parameterName}-${index}`} className="border-b border-border/60 align-top">
              <td className="whitespace-nowrap px-1 py-1">{dayLabel(row.registeredOn)}</td>
              <td className="px-1 py-1">{nameText(row)}</td>
              <td className="whitespace-nowrap px-1 py-1">{resultText(row)}</td>
              <td className="px-1 py-1">{row.referenceRange || "—"}</td>
              <td className="whitespace-nowrap px-1 py-1 font-medium text-warning">{flagLabel(row.flag, true)}</td>
            </tr>
          ))}
        </tbody>
      </table>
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

  useEffect(() => {
    if (!selectedUmr && (mobileQuery.data?.patients.length || 0) > 0) setListOpen(true);
  }, [mobileQuery.data, selectedUmr]);

  const mobileQuery = useQuery({
    queryKey: ["estimate_return_mobile", readyMobile],
    enabled: readyMobile.length === 10,
    queryFn: async () => summarizeMobileRegistrations(await fetchRegistrationsForMobile(readyMobile)),
  });

  const historyQuery = useQuery({
    queryKey: ["estimate_return_umr", selectedUmr],
    enabled: !!selectedUmr,
    queryFn: async () => {
      const [regs, abnormalVisits] = await Promise.all([
        fetchUmrRegistrations(selectedUmr),
        fetchAbnormalVisits(selectedUmr),
      ]);
      const history = buildUmrReturnHistory(regs, abnormalVisits);
      const packages = await fetchPackageContents(history.tests.map((test) => test.testId));
      return attachPackageContents(history, packages, abnormalVisits);
    },
  });

  const history = historyQuery.data;
  const visits = history?.visits || [];
  const safeIndex = visits.length === 0 ? 0 : Math.min(visitIndex, visits.length - 1);
  const visit = visits[safeIndex];
  const visitRegistrationId = openTest?.where === "visit" ? visit?.registrationId || "" : "";

  const resultQuery = useQuery({
    queryKey: ["estimate_abnormal_rows", selectedUmr, openTest?.where, openTest?.key, visitRegistrationId],
    enabled: !!selectedUmr && !!openTest?.key && (openTest.where !== "visit" || !!visitRegistrationId),
    queryFn: () => openTest?.where === "visit"
      ? fetchVisitAbnormal(selectedUmr, openTest.key, visitRegistrationId)
      : fetchLastAbnormal(selectedUmr, openTest!.key),
  });

  if (mobile10.length !== 10) return null;

  const summary = mobileQuery.data;
  const selected = summary?.patients.find((patient) => patient.umr === selectedUmr);
  const visitFirst = visits[0]?.registeredOn;
  const visitLast = visits[visits.length - 1]?.registeredOn;
  const selectedFirst = !selected?.firstVisit || (visitFirst && Date.parse(visitFirst) < Date.parse(selected.firstVisit)) ? visitFirst || selected?.firstVisit : selected.firstVisit;
  const selectedLast = !selected?.lastVisit || (visitLast && Date.parse(visitLast) > Date.parse(selected.lastVisit)) ? visitLast || selected?.lastVisit : selected.lastVisit;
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
    setOpenTest((prev) => (prev?.key === key && prev.where === where ? null : { key, where }));
  };

  const showVisit = (index: number) => {
    const next = visits[index];
    setVisitIndex(index);
    setOpenTest((prev) => {
      if (!prev || prev.where !== "visit") return prev;
      if (next?.tests.some((test) => test.key === prev.key || test.includedTests.some((child) => child.testId === prev.key))) return prev;
      return null;
    });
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
        className="h-7 w-[4.25rem] shrink-0 px-2 text-xs"
        disabled={!match || added}
        onClick={() => addCatalogTest(testId, testName)}
      >
        {added ? "Added" : "Add"}
      </Button>
    );
  };

  const renderHistory = (testId: string, where: "visit" | "life") => {
    if (openTest?.key !== testId || openTest.where !== where) return null;
    if (resultQuery.isLoading) {
      return <p className="px-2 pb-2 text-xs text-muted-foreground">{where === "visit" ? "Loading this visit…" : "Loading last abnormal result…"}</p>;
    }
    if (resultQuery.isError) return <p className="px-2 pb-2 text-xs text-destructive">Could not load this result.</p>;
    return <ResultTable rows={resultQuery.data || []} empty={where === "visit" ? "No abnormal result on this visit" : "No abnormal result"} />;
  };

  const renderIncluded = (members: PackageMember[], where: "visit" | "life") => (
    members.length > 0 ? (
      <div className="pb-1">
        {members.map((member) => {
          const abnormal = where === "visit" ? member.abnormalThisVisit : member.everAbnormal;
          return (
            <div key={member.testId} className={abnormal ? "bg-warning/10" : undefined}>
              {where === "life" ? (
                <div className="px-2 py-1">
                  <div className="flex items-start gap-2">
                    <button type="button" className="min-w-0 flex-1 break-words pl-3 text-left text-sm leading-snug" onClick={() => toggleResults(member.testId, where)}>
                      {member.testName}
                    </button>
                    {renderAdd(member.testId, member.testName)}
                  </div>
                  <LifetimeFacts iso={member.lastBookedOn} times={member.timesBooked} />
                </div>
              ) : (
                <div className="flex items-center gap-2 px-2 py-0.5">
                  <button type="button" className="min-w-0 flex-1 truncate pl-3 text-left text-sm" onClick={() => toggleResults(member.testId, where)}>
                    {member.testName}
                  </button>
                  {renderAdd(member.testId, member.testName)}
                </div>
              )}
              {renderHistory(member.testId, where)}
            </div>
          );
        })}
      </div>
    ) : null
  );

  const renderLifetimeRow = (test: LifetimeTest) => (
    <div key={test.key} className={!test.isPackage && test.everAbnormal ? "bg-warning/10" : undefined}>
      <div className="px-2 py-1.5">
        <div className="flex items-start gap-2">
          {test.isPackage ? (
            <span className="min-w-0 flex-1 break-words text-sm leading-snug" title={test.testName}>{`(${test.testName})`}</span>
          ) : (
            <button type="button" className="min-w-0 flex-1 break-words text-left text-sm leading-snug" title={test.testName} onClick={() => toggleResults(test.key, "life")}>
              {test.testName}
            </button>
          )}
          {renderAdd(test.testId, test.testName)}
        </div>
        <LifetimeFacts iso={test.lastBookedOn} times={test.timesBooked} />
      </div>
      {renderIncluded(test.includedTests, "life")}
      {!test.isPackage && renderHistory(test.key, "life")}
    </div>
  );

  return (
    <div className="rounded-md border bg-muted/40 p-2 space-y-2">
      {mobileQuery.isLoading && <p className="text-xs text-muted-foreground">Checking this number…</p>}
      {mobileQuery.isError && <p className="text-xs text-destructive">Could not load earlier visits.</p>}
      {summary && summary.patients.length === 0 && !summary.firstVisit && (
        <p className="text-xs text-muted-foreground">No earlier visit on this number.</p>
      )}
      {summary && summary.patients.length > 0 && !selected && (
        <p className="text-sm font-semibold">
          {summary.patients.length} patient{summary.patients.length === 1 ? "" : "s"}
        </p>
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
              <p className="text-xs text-muted-foreground">First {dayLabel(selectedFirst)} · Last {dayLabel(selectedLast)}</p>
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
                <Button type="button" size="icon" variant="outline" className="h-8 w-8" disabled={safeIndex === 0} onClick={() => showVisit(safeIndex - 1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <p className="text-center text-xs">
                  Visit {safeIndex + 1} of {visits.length}
                  <span className="block text-muted-foreground">{dayLabel(visit.registeredOn)}</span>
                </p>
                <Button type="button" size="icon" variant="outline" className="h-8 w-8" disabled={safeIndex >= visits.length - 1} onClick={() => showVisit(safeIndex + 1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              {visit.tests.map((test) => (
                <div key={test.key} className={`rounded-md border ${!test.isPackage && test.abnormalThisVisit ? "border-warning/50 bg-warning/10" : "bg-background"}`}>
                  <div className="flex items-start gap-2 px-2 py-1.5">
                    {test.isPackage ? (
                      <span className="min-w-0 flex-1 text-left text-sm">{`(${test.testName})`}</span>
                    ) : (
                      <button type="button" className="min-w-0 flex-1 text-left text-sm" onClick={() => toggleResults(test.key, "visit")}>
                        {test.testName}
                      </button>
                    )}
                    {renderAdd(test.testId, test.testName)}
                  </div>
                  {renderIncluded(test.includedTests, "visit")}
                  {!test.isPackage && renderHistory(test.key, "visit")}
                </div>
              ))}
            </div>
          )}

          {history && history.tests.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Lifetime</p>
              <div className="divide-y overflow-hidden rounded-md border bg-background">
                <div className="px-2 py-1 text-[11px] text-muted-foreground">
                  <span>Test</span>
                  <div className="mt-0.5 grid grid-cols-[5.4rem_4.6rem_2.4rem] gap-x-2">
                    <span>Last</span>
                    <span>Ago</span>
                    <span className="text-right">Times</span>
                  </div>
                </div>
                {abnormal.map(renderLifetimeRow)}
                {other.length > 0 && abnormal.length > 0 && (
                  <button type="button" className="block w-full px-2 py-1.5 text-left text-xs text-primary" onClick={() => setShowOther((open) => !open)}>
                    {showOther ? "Hide" : "Other tests"} ({other.length})
                  </button>
                )}
                {(showOther || abnormal.length === 0) && other.map(renderLifetimeRow)}
              </div>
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
