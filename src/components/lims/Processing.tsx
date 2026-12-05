import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  ChevronDown,
  Loader2,
  Search,
  ExternalLink,
  ArrowRight,
  MapPin,
  Cpu,
  Inbox,
  CheckCircle2,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  fetchResultsEntryCandidateIds,
  fetchFilteredSortedIds,
} from "@/lib/limsPendingCandidates";
import {
  fetchProcessingBoardForIds,
  PROCESSING_CANDIDATE_CAP,
} from "@/lib/processingFetch";
import {
  addDaysToDayString,
  localDayString,
} from "@/lib/workflowWorksheet";
import type {
  ProcessingInterfaceStatus,
  ProcessingMachineSection,
  ProcessingOutsourcedLine,
  ProcessingTubeCard,
} from "@/lib/processingBoard";

function InterfaceStatusBadge({
  status,
  label,
}: {
  status: ProcessingInterfaceStatus;
  label: string;
}) {
  if (status === "processing") {
    return (
      <Badge className="gap-1 text-[10px] font-medium bg-sky-100 text-sky-900 hover:bg-sky-100 border border-sky-200">
        <Cpu className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === "results_arrived") {
    return (
      <Badge className="gap-1 text-[10px] font-medium bg-emerald-100 text-emerald-900 hover:bg-emerald-100 border border-emerald-200">
        <Inbox className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  if (status === "results_entered") {
    return (
      <Badge className="gap-1 text-[10px] font-medium bg-violet-100 text-violet-900 hover:bg-violet-100 border border-violet-200">
        <CheckCircle2 className="h-3 w-3" />
        {label}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-[10px] font-normal text-muted-foreground">
      <Clock className="h-3 w-3" />
      {label}
    </Badge>
  );
}

const TUBE_COLOR_MAP: Record<string, string> = {
  red: "#e53e3e",
  lavender: "#b794f4",
  purple: "#9f7aea",
  yellow: "#ecc94b",
  green: "#48bb78",
  blue: "#4299e1",
  grey: "#a0aec0",
  gray: "#a0aec0",
  white: "#ffffff",
  orange: "#ed8936",
  pink: "#ed64a6",
  black: "#1a202c",
};

function getTubeColorHex(colorName: string | null | undefined): string {
  if (!colorName) return "";
  if (colorName.startsWith("#")) return colorName;
  return TUBE_COLOR_MAP[colorName.toLowerCase()] || "";
}

function TubeColorDot({ color }: { color: string | null | undefined }) {
  const hex = getTubeColorHex(color);
  if (!hex) {
    return (
      <span
        className="inline-block w-3 h-3 rounded-full border border-dashed border-muted-foreground/50 shrink-0"
        aria-hidden
      />
    );
  }
  return (
    <span
      className="inline-block w-3 h-3 rounded-full border shrink-0"
      style={{
        backgroundColor: hex,
        borderColor: hex === "#ffffff" ? "#ccc" : hex,
      }}
      aria-hidden
    />
  );
}

function TubeRow({
  tube,
  onOpenResults,
}: {
  tube: ProcessingTubeCard;
  onOpenResults: (invoice: string) => void;
}) {
  const hex = getTubeColorHex(tube.tubeColor);
  return (
    <div
      className="flex flex-wrap items-start gap-3 px-3 py-2.5 border-b last:border-b-0"
      style={
        hex
          ? { borderLeftWidth: 4, borderLeftColor: hex, borderLeftStyle: "solid" }
          : undefined
      }
    >
      <div className="flex items-center gap-2 min-w-[140px]">
        <TubeColorDot color={tube.tubeColor} />
        <div>
          <div className="text-sm font-medium font-mono">{tube.sampleId}</div>
          <div className="text-[11px] text-muted-foreground uppercase tracking-wide">
            {tube.tubeType}
            {tube.sampleType ? ` · ${tube.sampleType}` : ""}
          </div>
        </div>
      </div>

      <div className="flex-1 min-w-[160px]">
        <div className="text-sm font-medium">
          {tube.patientLabel}
          {tube.isRepeat && (
            <Badge variant="outline" className="ml-1.5 text-[10px] h-4 px-1">
              Repeat
            </Badge>
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          {tube.invoiceNumber}
          {tube.ageGender ? ` · ${tube.ageGender}` : ""}
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {tube.pendingTests.map((t) => (
            <Badge key={t.testId} variant="secondary" className="text-[10px] font-normal">
              {t.testName}
            </Badge>
          ))}
        </div>
      </div>

      <div className="min-w-[180px] space-y-1.5">
        <InterfaceStatusBadge status={tube.interfaceStatus} label={tube.interfaceStatusLabel} />
        {tube.lastProcessedMachine ? (
          <div className="flex items-start gap-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
            <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span>
              Collect from <span className="font-semibold">{tube.lastProcessedMachine}</span>
              {tube.lastProcessedOutcome === "results_entered"
                ? " · results entered"
                : tube.lastProcessedOutcome === "results_arrived"
                  ? " · results arrived"
                  : ""}
            </span>
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground">First machine for this tube</div>
        )}
        {tube.nextMachines.length > 0 && (
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <ArrowRight className="h-3 w-3" />
            Then: {tube.nextMachines.join(" → ")}
          </div>
        )}
      </div>

      <Button
        size="sm"
        variant="ghost"
        className="h-7 gap-1 text-xs"
        onClick={() => onOpenResults(tube.invoiceNumber)}
      >
        Results
        <ExternalLink className="h-3 w-3" />
      </Button>
    </div>
  );
}

const Processing = () => {
  const [, setSearchParams] = useSearchParams();
  const today = localDayString();
  const [fromDay, setFromDay] = useState(() => addDaysToDayString(today, -1));
  const [toDay, setToDay] = useState(today);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [machineFilter, setMachineFilter] = useState<string>("all");
  const [includeRepeat, setIncludeRepeat] = useState(false);
  /** Accordion: only one section open at a time; null = all collapsed. */
  const [openSection, setOpenSection] = useState<string | null>(null);

  const toggleSection = (id: string) => {
    setOpenSection((prev) => (prev === id ? null : id));
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const { data: candidateIds = [], isLoading: loadingIds } = useQuery({
    queryKey: ["processing_candidate_ids", debouncedSearch],
    queryFn: async () => {
      const candidates = await fetchResultsEntryCandidateIds();
      return fetchFilteredSortedIds(candidates, debouncedSearch);
    },
    staleTime: 60_000,
  });

  const {
    data: boardPayload,
    isLoading: loadingBoard,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: [
      "processing_board",
      candidateIds.join(","),
      fromDay,
      toDay,
      includeRepeat,
    ],
    enabled: true,
    queryFn: () =>
      fetchProcessingBoardForIds(candidateIds, {
        acceptedFromDay: fromDay || null,
        acceptedToDay: toDay || null,
        includeRepeat,
      }),
    staleTime: 30_000,
  });

  const board = boardPayload?.board ?? {
    machines: [] as ProcessingMachineSection[],
    outsourced: [] as ProcessingOutsourcedLine[],
    totalTubes: 0,
    totalOutsourced: 0,
    totalMachinesWithWork: 0,
  };

  const machineNames = useMemo(
    () => board.machines.map((m) => m.machineName),
    [board.machines],
  );

  const filteredMachines = useMemo(() => {
    if (machineFilter === "all") return board.machines;
    if (machineFilter === "OUTSOURCED") return [];
    return board.machines.filter((m) => m.machineName === machineFilter);
  }, [board.machines, machineFilter]);

  const filteredOutsourced = useMemo(() => {
    if (machineFilter !== "all" && machineFilter !== "OUTSOURCED") return [];
    return board.outsourced;
  }, [board.outsourced, machineFilter]);

  const openResults = (invoice: string) => {
    setSearchParams({ tab: "results", q: invoice }, { replace: true });
  };

  const loading = loadingIds || loadingBoard;
  const capped = !!boardPayload?.capped;
  const totalCandidates = boardPayload?.totalCandidates ?? candidateIds.length;

  return (
    <div className="space-y-4">
      <div className="rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
        Pending tests appear under their machine in hierarchy order (blank/unknown instruments
        under <span className="font-medium text-foreground">Others</span>). Status follows the
        analyzer interface:{" "}
        <span className="text-foreground">Waiting</span> →{" "}
        <span className="text-foreground">Processing in machine</span> (queried) →{" "}
        <span className="text-foreground">Results arrived</span> →{" "}
        <span className="text-foreground">Results entered</span> (manual or auto). Change order
        under Settings → Processing Machines.
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Accepted from</Label>
          <Input
            type="date"
            className="h-8 w-[150px]"
            value={fromDay}
            onChange={(e) => setFromDay(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Accepted to</Label>
          <Input
            type="date"
            className="h-8 w-[150px]"
            value={toDay}
            onChange={(e) => setToDay(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Machine</Label>
          <Select value={machineFilter} onValueChange={setMachineFilter}>
            <SelectTrigger className="h-8 w-[200px]">
              <SelectValue placeholder="All machines" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All machines</SelectItem>
              {machineNames.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
              {board.outsourced.length > 0 && (
                <SelectItem value="OUTSOURCED">Outsourced tests</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            className="h-8 pl-8"
            placeholder="Search bill / name / mobile…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2 h-8">
          <Switch id="proc-repeat" checked={includeRepeat} onCheckedChange={setIncludeRepeat} />
          <Label htmlFor="proc-repeat" className="text-xs cursor-pointer">
            Include repeats
          </Label>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          onClick={() => refetch()}
          disabled={isFetching}
        >
          {isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Refresh"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="secondary">{board.totalTubes} tubes in queue</Badge>
        <Badge variant="outline">{filteredMachines.length} machines</Badge>
        {filteredOutsourced.length > 0 && (
          <Badge variant="outline">{filteredOutsourced.length} outsourced</Badge>
        )}
        {capped && (
          <span className="text-xs text-amber-700">
            Showing first {PROCESSING_CANDIDATE_CAP} of {totalCandidates} candidates
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading processing queue…
        </div>
      ) : filteredMachines.length === 0 && filteredOutsourced.length === 0 ? (
        <p className="text-sm text-muted-foreground py-10 text-center">
          No accepted tubes waiting for machine processing in this filter.
        </p>
      ) : (
        <div className="space-y-3">
          {filteredMachines.map((machine) => {
            const open = openSection === machine.machineName;
            return (
              <Collapsible
                key={machine.machineName}
                open={open}
                onOpenChange={() => toggleSection(machine.machineName)}
                className="border rounded-lg bg-background"
              >
                <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b bg-muted/30">
                  <CollapsibleTrigger className="flex items-center gap-2 text-left font-medium text-sm group">
                    <ChevronDown
                      className={`h-4 w-4 transition-transform ${open ? "" : "-rotate-90"}`}
                    />
                    {machine.machineName}
                  </CollapsibleTrigger>
                  <Badge variant="secondary" className="text-[10px]">
                    {machine.tubes.length} tube{machine.tubes.length === 1 ? "" : "s"}
                  </Badge>
                </div>
                <CollapsibleContent>
                  <div>
                    {machine.tubes.map((tube) => (
                      <TubeRow
                        key={tube.tubeId}
                        tube={tube}
                        onOpenResults={openResults}
                      />
                    ))}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            );
          })}

          {filteredOutsourced.length > 0 && (
            <Collapsible
              open={openSection === "OUTSOURCED"}
              onOpenChange={() => toggleSection("OUTSOURCED")}
              className="border rounded-lg bg-background"
            >
              <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b bg-muted/30">
                <CollapsibleTrigger className="flex items-center gap-2 text-left font-medium text-sm group">
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${
                      openSection === "OUTSOURCED" ? "" : "-rotate-90"
                    }`}
                  />
                  Outsourced tests
                </CollapsibleTrigger>
                <Badge variant="secondary" className="text-[10px]">
                  {filteredOutsourced.length} test
                  {filteredOutsourced.length === 1 ? "" : "s"}
                </Badge>
              </div>
              <CollapsibleContent>
                <div>
                  {filteredOutsourced.map((row) => {
                    const hex = getTubeColorHex(row.tubeColor);
                    return (
                      <div
                        key={`${row.tubeId}||${row.testId}`}
                        className="flex flex-wrap items-start gap-3 px-3 py-2.5 border-b last:border-b-0"
                        style={
                          hex
                            ? {
                                borderLeftWidth: 4,
                                borderLeftColor: hex,
                                borderLeftStyle: "solid",
                              }
                            : undefined
                        }
                      >
                        <div className="flex items-center gap-2 min-w-[140px]">
                          <TubeColorDot color={row.tubeColor} />
                          <div>
                            <div className="text-sm font-medium font-mono">{row.sampleId}</div>
                            <div className="text-[11px] text-muted-foreground uppercase tracking-wide">
                              {row.tubeType}
                            </div>
                          </div>
                        </div>
                        <div className="flex-1 min-w-[160px]">
                          <div className="text-sm font-medium">
                            {row.patientLabel}
                            {row.isRepeat && (
                              <Badge
                                variant="outline"
                                className="ml-1.5 text-[10px] h-4 px-1"
                              >
                                Repeat
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {row.invoiceNumber}
                            {row.ageGender ? ` · ${row.ageGender}` : ""}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            <Badge variant="secondary" className="text-[10px] font-normal">
                              {row.testName}
                            </Badge>
                          </div>
                        </div>
                        <div className="min-w-[160px] space-y-1">
                          <Badge
                            variant="outline"
                            className="text-[10px] font-medium border-amber-300 text-amber-900 bg-amber-50"
                          >
                            {row.labName}
                          </Badge>
                          <div className="text-[11px] text-muted-foreground capitalize">
                            {row.outsourceStatus.replace(/_/g, " ")}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 gap-1 text-xs"
                          onClick={() => openResults(row.invoiceNumber)}
                        >
                          Results
                          <ExternalLink className="h-3 w-3" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      )}
    </div>
  );
};

export default Processing;
