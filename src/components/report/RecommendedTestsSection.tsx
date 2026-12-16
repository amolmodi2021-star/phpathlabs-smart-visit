import { useState } from "react";
import { format } from "date-fns";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  bookRecommendedTestsMessage,
  existingSampleOfferOpen,
  recommendedAgoLabel,
  recommendedTestsWhatsAppMessage,
  type RecommendedTest,
} from "@/lib/recommendedTests";
import { shareOnWhatsApp } from "@/lib/whatsapp";

const LAB_WHATSAPP = "6356556699";

function dayLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "dd MMM yy");
}

function TestLine({
  name,
  iso,
  indent = false,
  added,
  onToggle,
}: {
  name: string;
  iso: string | null;
  indent?: boolean;
  added: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 px-2 py-1.5 md:grid-cols-[minmax(0,1fr)_5.25rem_minmax(8.5rem,auto)_4.25rem] md:items-center ${indent ? "py-1" : ""}`}>
      <div className={`col-start-1 row-start-1 min-w-0 text-sm leading-snug break-words ${indent ? "pl-3" : ""}`}>
        {name}
      </div>
      <div className="col-start-1 row-start-2 mt-0.5 grid grid-cols-[5.4rem_minmax(0,1fr)] gap-x-2 text-xs text-muted-foreground md:contents">
        <span className="whitespace-nowrap md:col-start-2 md:row-start-1">{dayLabel(iso)}</span>
        <span className="md:col-start-3 md:row-start-1">{recommendedAgoLabel(iso)}</span>
      </div>
      <div className="col-start-2 row-start-1 md:col-start-4">
        <Button
          type="button"
          size="sm"
          variant={added ? "secondary" : "outline"}
          className="h-7 w-[4.25rem] shrink-0 px-2 text-xs"
          onClick={onToggle}
        >
          {added ? "Added" : "Add"}
        </Button>
      </div>
    </div>
  );
}

const EXISTING_SAMPLE_NOTE = "Select the tests which you would like to add and send us on whatsapp, we will quickly check and let you know if the tests can be processed from existing sample";
const FRESH_SAMPLE_NOTE = "You need to give fresh samples.";

export default function RecommendedTestsSection({
  tests,
  invoiceNumber,
  sampleGivenAt,
}: {
  tests: RecommendedTest[];
  invoiceNumber?: string | null;
  sampleGivenAt?: string | null;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  if (tests.length === 0) return null;

  const toggle = (testId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(testId)) next.delete(testId);
      else next.add(testId);
      return next;
    });
  };

  const chosen: { id: string; name: string }[] = [];
  for (const test of tests) {
    if (selected.has(test.testId)) chosen.push({ id: test.testId, name: test.testName });
    for (const member of test.included) {
      if (selected.has(member.testId)) chosen.push({ id: member.testId, name: member.testName });
    }
  }
  const whatsAppReady = chosen.length > 0;
  const fromExistingSample = existingSampleOfferOpen(sampleGivenAt);
  const names = chosen.map((test) => test.name);

  return (
    <Card className="p-4">
      <h2 className="mb-3 text-sm font-semibold">Recommended Tests</h2>
      <div className="divide-y overflow-hidden rounded-md border bg-background">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 px-2 py-1 text-[11px] text-muted-foreground md:grid-cols-[minmax(0,1fr)_5.25rem_minmax(8.5rem,auto)_4.25rem] md:items-center">
          <span className="col-start-1 row-start-1">Test</span>
          <div className="col-start-1 row-start-2 mt-0.5 grid grid-cols-[5.4rem_minmax(0,1fr)] gap-x-2 md:contents">
            <span className="md:col-start-2 md:row-start-1">Last</span>
            <span className="md:col-start-3 md:row-start-1">Ago</span>
          </div>
        </div>
        {tests.map((test) => (
          <div key={test.testId}>
            <div className={!test.isPackage ? "bg-warning/10" : undefined}>
              <TestLine
                name={test.isPackage ? `(${test.testName})` : test.testName}
                iso={test.lastBookedOn}
                added={selected.has(test.testId)}
                onToggle={() => toggle(test.testId)}
              />
            </div>
            {test.included.map((member) => (
              <div key={member.testId} className="bg-warning/10">
                <TestLine
                  indent
                  name={member.testName}
                  iso={member.lastBookedOn}
                  added={selected.has(member.testId)}
                  onToggle={() => toggle(member.testId)}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
      {fromExistingSample ? (
        <p className="mt-3 text-xs leading-snug text-muted-foreground">{EXISTING_SAMPLE_NOTE}</p>
      ) : whatsAppReady ? (
        <p className="mt-3 text-xs leading-snug text-muted-foreground">{FRESH_SAMPLE_NOTE}</p>
      ) : null}
      <Button
        type="button"
        disabled={!whatsAppReady}
        className="mt-3 w-full gap-2"
        onClick={() => shareOnWhatsApp(
          LAB_WHATSAPP,
          fromExistingSample
            ? recommendedTestsWhatsAppMessage(invoiceNumber || "", names)
            : bookRecommendedTestsMessage(names),
        )}
      >
        {fromExistingSample ? "WhatsApp" : "Book My Tests"}
      </Button>
    </Card>
  );
}
