import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, Circle } from "lucide-react";
import { cn } from "@/lib/utils";
import { format } from "date-fns";

export interface TimelineStep {
  label: string;
  shortLabel: string;
  timestamp: string | null;
}

interface Props {
  steps: TimelineStep[];
  compact?: boolean;
}

const TestStatusTimeline = ({ steps, compact = false }: Props) => {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [moreOnRight, setMoreOnRight] = useState(false);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => {
      setMoreOnRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 12);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [steps.length, compact]);

  const revealMore = () => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: Math.max(96, Math.round(el.clientWidth * 0.7)), behavior: "smooth" });
  };

  return (
    <div className="relative w-full min-w-0">
    <div
      ref={scrollerRef}
      className="w-full min-w-0 overflow-x-auto overscroll-x-contain touch-pan-x pb-1"
    >
      <div className="flex w-max min-w-full items-center sm:w-full">
        {steps.map((step, idx) => {
          const isDone = !!step.timestamp;
          const isLast = idx === steps.length - 1;
          const nextDone = !isLast && !!steps[idx + 1].timestamp;
          return (
            <div key={idx} className="flex shrink-0 items-center sm:min-w-0 sm:flex-1">
              <div className="flex w-[4.75rem] shrink-0 flex-col items-center px-0.5 sm:w-auto sm:min-w-[4.75rem] sm:flex-1">
                <div
                  className={cn(
                    "rounded-full flex items-center justify-center transition-colors shrink-0",
                    compact ? "h-5 w-5" : "h-7 w-7",
                    isDone
                      ? "bg-emerald-500 text-white"
                      : "bg-muted border-2 border-border text-muted-foreground"
                  )}
                >
                  {isDone ? (
                    <CheckCircle2 className={compact ? "h-3 w-3" : "h-4 w-4"} />
                  ) : (
                    <Circle className={compact ? "h-2 w-2" : "h-3 w-3"} />
                  )}
                </div>
                <span
                  className={cn(
                    "mt-1 whitespace-nowrap text-[10px] font-medium text-center leading-tight",
                    isDone ? "text-foreground" : "text-muted-foreground"
                  )}
                >
                  {compact ? step.shortLabel : step.label}
                </span>
                {step.timestamp && !compact && (
                  <span className="mt-0.5 whitespace-nowrap text-[9px] text-muted-foreground">
                    {format(new Date(step.timestamp), "dd MMM, hh:mm a")}
                  </span>
                )}
              </div>
              {!isLast && (
                <div
                  className={cn(
                    "h-0.5 w-3 shrink-0 transition-colors sm:w-auto sm:min-w-3 sm:flex-1",
                    nextDone ? "bg-emerald-500" : "bg-border"
                  )}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
    {moreOnRight && (
      <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center bg-gradient-to-l from-card from-45% to-transparent pl-8">
        <button
          type="button"
          onClick={revealMore}
          className="pointer-events-auto mr-0.5 inline-flex h-8 items-center gap-0.5 rounded-full bg-primary px-2.5 text-[11px] font-semibold text-primary-foreground shadow-sm"
          aria-label="More statuses to the right"
        >
          More
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    )}
    </div>
  );
};

export default TestStatusTimeline;
