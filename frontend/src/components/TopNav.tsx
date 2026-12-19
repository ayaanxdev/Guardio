import {
  Activity,
  ClipboardCheck,
  RotateCcw,
  ShieldCheck,
  Tablet,
  UserCheck,
  Watch,
} from "lucide-react";
import type { ViewTab } from "../types";

interface TopNavProps {
  activeTab: ViewTab;
  onSelectTab: (tab: ViewTab) => void;
  apiOnline: boolean | null;
  offlineDemoActive?: boolean;
  alertActive: boolean;
  onOpenWatchSim: () => void;
  onResetDemo: () => void;
  isResetting: boolean;
}

const TABS: Array<{
  id: ViewTab;
  label: string;
  kind: "family" | "tablet" | "eval";
}> = [
  { id: "Rahul", label: "Family · Rahul", kind: "family" },
  { id: "Priya", label: "Family · Priya", kind: "family" },
  { id: "Amma", label: "Amma's Tablet", kind: "tablet" },
  { id: "Eval", label: "Eval & Audit", kind: "eval" },
];

export function TopNav({
  activeTab,
  onSelectTab,
  apiOnline,
  offlineDemoActive = false,
  alertActive,
  onOpenWatchSim,
  onResetDemo,
  isResetting,
}: TopNavProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#E4DDD0] bg-[#F5F2EB]/92 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand + Backend Health Pill */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1B4D3E] text-white shadow-sm ring-1 ring-inset ring-white/15">
              <ShieldCheck className="h-5 w-5 shrink-0" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-lg font-bold tracking-[-0.02em] text-[#1C1917]">
                  Guardio
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                    apiOnline === true
                      ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                      : apiOnline === false
                        ? "border-amber-200 bg-amber-50 text-amber-800"
                        : "border-[#E4DDD0] bg-[#EFEAE0] text-[#6B655E]"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      apiOnline === true
                        ? "bg-[#2D6A4F]"
                        : apiOnline === false
                          ? "bg-amber-600"
                          : "bg-stone-400"
                    }`}
                  />
                  {apiOnline === true
                    ? "Backend Live"
                    : apiOnline === false
                      ? "Backend Offline"
                      : "Checking..."}
                </span>
                {offlineDemoActive && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200/90 bg-[#FAF6EE] px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                    Demo Mode · No API Keys
                  </span>
                )}
              </div>
              <p className="hidden text-xs text-[#6B655E] sm:block">
                Quiet elderly care &amp; consent shield
              </p>
            </div>
          </div>
        </div>

        {/* View Switcher — wraps neatly into 2x2 on narrow mobile, single row on tablet/desktop */}
        <nav
          aria-label="Workspace view switcher"
          className="order-3 grid w-full grid-cols-2 gap-1 rounded-2xl border border-[#E4DDD0] bg-[#FFFDF9] p-1 shadow-[0_1px_2px_rgba(28,25,23,0.04)] sm:flex sm:flex-wrap sm:items-center sm:justify-center lg:order-2 lg:w-auto lg:flex-nowrap"
        >
          {TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-all duration-150 active:scale-[0.985] sm:px-3.5 sm:text-sm ${
                  isActive
                    ? "bg-[#1B4D3E] text-white shadow-[0_2px_10px_-2px_rgba(27,77,62,0.45)] ring-1 ring-inset ring-white/15"
                    : "text-[#6B655E] hover:bg-[#EFEAE0]/80 hover:text-[#1C1917]"
                }`}
              >
                {tab.kind === "tablet" ? (
                  <Tablet className="h-4 w-4 shrink-0" />
                ) : tab.kind === "eval" ? (
                  <ClipboardCheck className="h-4 w-4 shrink-0" />
                ) : (
                  <UserCheck className="h-4 w-4 shrink-0" />
                )}
                <span className="truncate whitespace-nowrap">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Action Buttons */}
        <div className="order-2 flex flex-wrap items-center justify-end gap-2 lg:order-3">
          <button
            type="button"
            onClick={onOpenWatchSim}
            className={`relative inline-flex min-h-[38px] items-center gap-2 rounded-xl border bg-[#FFFDF9] px-3 py-1.5 text-xs font-semibold text-[#1C1917] shadow-sm transition-all duration-150 hover:bg-[#EFEAE0]/80 active:scale-[0.985] sm:px-3.5 sm:text-sm ${
              alertActive
                ? "border-red-300 ring-2 ring-red-500/15 hover:border-red-400"
                : "border-[#E4DDD0] hover:border-[#C5DDD1]"
            }`}
          >
            <Watch className="h-4 w-4 shrink-0 text-[#1B4D3E]" />
            <span className="whitespace-nowrap">Watch Sim</span>
            {alertActive ? (
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-red-600" />
              </span>
            ) : (
              <Activity className="h-3.5 w-3.5 shrink-0 text-[#2D6A4F]" />
            )}
          </button>

          <button
            type="button"
            onClick={onResetDemo}
            disabled={isResetting}
            className="inline-flex min-h-[38px] items-center gap-2 rounded-xl border border-[#E4DDD0] bg-[#FFFDF9] px-3 py-1.5 text-xs font-semibold text-[#57524B] shadow-sm transition-all duration-150 hover:border-stone-300 hover:bg-[#EFEAE0]/80 hover:text-[#1C1917] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60 sm:px-3.5 sm:text-sm"
          >
            <RotateCcw
              className={`h-4 w-4 shrink-0 ${isResetting ? "animate-spin" : ""}`}
            />
            <span className="whitespace-nowrap">
              {isResetting ? "Resetting..." : "Reset Demo"}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
