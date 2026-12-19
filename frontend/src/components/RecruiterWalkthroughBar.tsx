import { ArrowRight, CheckCircle2, Compass, X } from "lucide-react";

export type GuidedDemoStep = 1 | 2 | 3;

interface RecruiterWalkthroughBarProps {
  activeStep: GuidedDemoStep | null;
  completedSteps: GuidedDemoStep[];
  onSelectStep: (step: GuidedDemoStep) => void;
  onDismiss: () => void;
}

const STEPS: Array<{
  step: GuidedDemoStep;
  title: string;
  hint: string;
}> = [
  {
    step: 1,
    title: "Set Privacy Boundary",
    hint: "Amma's Tablet",
  },
  {
    step: 2,
    title: "Test Family Q&A",
    hint: "Priya (Blocked) vs Rahul",
  },
  {
    step: 3,
    title: "Inspect Latency & Audit",
    hint: "17-Case Suite",
  },
];

export function RecruiterWalkthroughBar({
  activeStep,
  completedSteps,
  onSelectStep,
  onDismiss,
}: RecruiterWalkthroughBarProps) {
  return (
    <div
      role="region"
      aria-label="30-Second Guided Demo"
      className="border-b border-[#E4DDD0] bg-[#EFEAE0]/85 backdrop-blur-sm"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2.5 px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C5DDD1] bg-[#FFFDF9] px-2.5 py-1 text-[11px] font-bold tracking-tight text-[#1B4D3E] shadow-sm">
            <Compass className="h-3.5 w-3.5 text-[#1B4D3E]" />
            <span>30-Second Guided Demo</span>
          </span>

          <div className="flex flex-wrap items-center gap-1.5">
            {STEPS.map((item) => {
              const isCurrent = activeStep === item.step;
              const isDone = completedSteps.includes(item.step) && !isCurrent;
              return (
                <button
                  key={item.step}
                  type="button"
                  onClick={() => onSelectStep(item.step)}
                  className={`group inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-all duration-150 active:scale-[0.985] ${
                    isCurrent
                      ? "border-[#1B4D3E] bg-[#1B4D3E] text-white shadow-sm"
                      : isDone
                        ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E] hover:border-[#1B4D3E]/50"
                        : "border-[#E4DDD0] bg-[#FFFDF9] text-[#1C1917] hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/60"
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#1B4D3E]" />
                  ) : (
                    <span
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold tabular-nums ${
                        isCurrent
                          ? "bg-white/20 text-white"
                          : "bg-[#EFEAE0] text-[#57524B]"
                      }`}
                    >
                      {item.step}
                    </span>
                  )}
                  <span className="font-semibold">
                    Step {item.step}: {item.title}
                  </span>
                  <span
                    className={`hidden text-[10px] font-medium md:inline ${
                      isCurrent ? "text-emerald-100/90" : "text-[#6B655E]"
                    }`}
                  >
                    · {item.hint}
                  </span>
                  <ArrowRight
                    className={`h-3 w-3 shrink-0 transition-transform group-hover:translate-x-0.5 ${
                      isCurrent ? "text-emerald-100" : "text-[#8A837A]"
                    }`}
                  />
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss 30-Second Guided Demo"
          title="Dismiss guided demo bar"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#6B655E] transition hover:bg-[#E4DDD0]/70 hover:text-[#1C1917] active:scale-[0.95]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
