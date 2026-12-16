import { differenceInMonths, format } from "date-fns";
import { Card } from "@/components/ui/card";
import type { RecommendedTest } from "@/lib/recommendedTests";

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

function TestLine({
  name,
  iso,
  times,
  indent = false,
}: {
  name: string;
  iso: string | null;
  times: number;
  indent?: boolean;
}) {
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 px-2 py-1.5 md:grid-cols-[minmax(0,1fr)_5.25rem_4.5rem_2.25rem] md:items-center ${indent ? "py-1" : ""}`}>
      <div className={`col-start-1 row-start-1 min-w-0 text-sm leading-snug break-words ${indent ? "pl-3" : ""}`}>
        {name}
      </div>
      <div className="col-start-1 row-start-2 mt-0.5 grid grid-cols-[5.4rem_4.6rem_2.4rem] gap-x-2 text-xs text-muted-foreground md:contents">
        <span className="whitespace-nowrap md:col-start-2 md:row-start-1">{dayLabel(iso)}</span>
        <span className="whitespace-nowrap md:col-start-3 md:row-start-1">{agoLabel(iso)}</span>
        <span className="whitespace-nowrap text-right tabular-nums md:col-start-4 md:row-start-1">{times}×</span>
      </div>
    </div>
  );
}

export default function RecommendedTestsSection({ tests }: { tests: RecommendedTest[] }) {
  if (tests.length === 0) return null;

  return (
    <Card className="p-4">
      <h2 className="mb-3 text-sm font-semibold">Recommended Tests</h2>
      <div className="divide-y overflow-hidden rounded-md border bg-background">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 px-2 py-1 text-[11px] text-muted-foreground md:grid-cols-[minmax(0,1fr)_5.25rem_4.5rem_2.25rem] md:items-center">
          <span className="col-start-1 row-start-1">Test</span>
          <div className="col-start-1 row-start-2 mt-0.5 grid grid-cols-[5.4rem_4.6rem_2.4rem] gap-x-2 md:contents">
            <span className="md:col-start-2 md:row-start-1">Last</span>
            <span className="md:col-start-3 md:row-start-1">Ago</span>
            <span className="text-right md:col-start-4 md:row-start-1">Times</span>
          </div>
        </div>
        {tests.map((test) => (
          <div key={test.testId}>
            <div className={!test.isPackage ? "bg-warning/10" : undefined}>
              <TestLine
                name={test.isPackage ? `(${test.testName})` : test.testName}
                iso={test.lastBookedOn}
                times={test.timesBooked}
              />
            </div>
            {test.included.map((member) => (
              <div key={member.testId} className="bg-warning/10">
                <TestLine indent name={member.testName} iso={member.lastBookedOn} times={member.timesBooked} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}
