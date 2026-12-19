import { useCallback, useEffect, useState } from "react";
import { guardioApi } from "./api";
import { AmmaTabletView } from "./components/AmmaTabletView";
import { EvalAuditView } from "./components/EvalAuditView";
import { FamilyDashboard } from "./components/FamilyDashboard";
import {
  RecruiterWalkthroughBar,
  type GuidedDemoStep,
} from "./components/RecruiterWalkthroughBar";
import { TopNav } from "./components/TopNav";
import { WatchPage } from "./components/WatchPage";
import { WatchSimDrawer } from "./components/WatchSimDrawer";
import type {
  FamilyContextResponse,
  FamilyMember,
  FamilyStatusResponse,
  ParentStateResponse,
  ViewTab,
} from "./types";

export function App() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.pathname : "/"
  );
  const [activeTab, setActiveTab] = useState<ViewTab>("Rahul");
  const [watchOpen, setWatchOpen] = useState(false);
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [offlineDemoActive, setOfflineDemoActive] = useState(false);
  const [familyStatus, setFamilyStatus] = useState<FamilyStatusResponse | null>(
    null
  );
  const [parentState, setParentState] = useState<ParentStateResponse | null>(
    null
  );
  const [familyContext, setFamilyContext] =
    useState<FamilyContextResponse | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [resetEpoch, setResetEpoch] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [walkthroughDismissed, setWalkthroughDismissed] = useState(false);
  const [activeGuidedStep, setActiveGuidedStep] =
    useState<GuidedDemoStep | null>(null);
  const [completedGuidedSteps, setCompletedGuidedSteps] = useState<
    GuidedDemoStep[]
  >([]);
  const [step1Nonce, setStep1Nonce] = useState(0);
  const [step2Nonce, setStep2Nonce] = useState(0);
  const [step3Nonce, setStep3Nonce] = useState(0);

  const activeMember: FamilyMember =
    activeTab === "Priya" ? "Priya" : "Rahul";

  const fetchContext = useCallback(async (member: FamilyMember) => {
    setContextLoading(true);
    try {
      const ctx = await guardioApi.getFamilyContext(member);
      setFamilyContext(ctx);
    } catch {
      // handled gracefully by offline status pill
    } finally {
      setContextLoading(false);
    }
  }, []);

  const refreshAll = useCallback(
    async (withContext = false) => {
      const statusActor =
        pathname !== "/watch" && (activeTab === "Rahul" || activeTab === "Priya")
          ? activeTab
          : undefined;
      try {
        const [healthRes, statusRes, parentRes] = await Promise.all([
          guardioApi.getHealth(),
          guardioApi.getFamilyStatus(statusActor),
          guardioApi.getParentState(),
        ]);
        setApiOnline(healthRes.status === "ok");
        setOfflineDemoActive(Boolean(healthRes.offline_demo_active));
        setFamilyStatus(statusRes);
        setParentState(parentRes);
      } catch {
        setApiOnline(false);
      }

      if (withContext && (activeTab === "Rahul" || activeTab === "Priya")) {
        await fetchContext(activeMember);
      }
    },
    [activeMember, activeTab, fetchContext, pathname]
  );

  // Keep /watch route synced with browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigateTo = useCallback((nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
      setPathname(nextPath);
    }
  }, []);

  // Initial load + 3-second live polling for status & tablet state
  useEffect(() => {
    void refreshAll(false);
    const interval = window.setInterval(() => {
      void refreshAll(false);
    }, 3000);
    return () => window.clearInterval(interval);
  }, [refreshAll]);

  // Fetch ConsentGuard-filtered family context whenever active family member changes
  useEffect(() => {
    if (activeTab === "Rahul" || activeTab === "Priya") {
      void fetchContext(activeTab);
    }
  }, [activeTab, fetchContext]);

  const handleResetDemo = async () => {
    setIsResetting(true);
    try {
      await guardioApi.resetDemo();
      setResetEpoch((prev) => prev + 1);
      setActiveGuidedStep(null);
      setCompletedGuidedSteps([]);
      await refreshAll(true);
      setToast("Demo reset to a fresh calm morning.");
      window.setTimeout(() => setToast(null), 3500);
    } catch (err) {
      setToast(
        err instanceof Error ? err.message : "Could not reset demo."
      );
      window.setTimeout(() => setToast(null), 4000);
    } finally {
      setIsResetting(false);
    }
  };

  const handleSelectGuidedStep = (step: GuidedDemoStep) => {
    setActiveGuidedStep(step);
    setCompletedGuidedSteps((prev) =>
      prev.includes(step) ? prev : [...prev, step]
    );
    if (step === 1) {
      setActiveTab("Amma");
      setStep1Nonce((prev) => prev + 1);
    } else if (step === 2) {
      setActiveTab("Priya");
      setStep2Nonce((prev) => prev + 1);
    } else {
      setActiveTab("Eval");
      setStep3Nonce((prev) => prev + 1);
    }
  };

  if (pathname === "/watch") {
    return (
      <WatchPage
        apiOnline={apiOnline}
        familyStatus={familyStatus}
        onRefreshAll={refreshAll}
        onNavigateDashboard={() => navigateTo("/")}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F2EB] text-[#1C1917]">
      <TopNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        apiOnline={apiOnline}
        offlineDemoActive={offlineDemoActive}
        alertActive={familyStatus?.mode === "alert"}
        onOpenWatchSim={() => setWatchOpen(true)}
        onResetDemo={handleResetDemo}
        isResetting={isResetting}
      />

      {!walkthroughDismissed && (
        <RecruiterWalkthroughBar
          activeStep={activeGuidedStep}
          completedSteps={completedGuidedSteps}
          onSelectStep={handleSelectGuidedStep}
          onDismiss={() => setWalkthroughDismissed(true)}
        />
      )}

      {toast && (
        <div className="animate-view-fade mx-auto mt-4 max-w-6xl px-4 sm:px-6">
          <div className="rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF] px-4 py-2.5 text-sm font-medium text-[#1B4D3E] shadow-sm">
            {toast}
          </div>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <div key={activeTab} className="animate-view-fade">
          {activeTab === "Amma" ? (
            <AmmaTabletView
              parentState={parentState}
              onRefreshAll={refreshAll}
              resetEpoch={resetEpoch}
              guidedStep1Nonce={step1Nonce}
            />
          ) : activeTab === "Eval" ? (
            <EvalAuditView
              resetEpoch={resetEpoch}
              guidedStep3Nonce={step3Nonce}
            />
          ) : (
            <FamilyDashboard
              activeMember={activeMember}
              familyStatus={familyStatus}
              familyContext={familyContext}
              contextLoading={contextLoading}
              auditLogs={parentState?.audit_logs ?? []}
              onRefreshAll={refreshAll}
              resetEpoch={resetEpoch}
              guidedStep2Nonce={step2Nonce}
            />
          )}
        </div>
      </main>

      <WatchSimDrawer
        open={watchOpen}
        onClose={() => setWatchOpen(false)}
        familyStatus={familyStatus}
        onRefreshAll={refreshAll}
        resetEpoch={resetEpoch}
        onOpenFullWatch={() => {
          setWatchOpen(false);
          navigateTo("/watch");
        }}
      />
    </div>
  );
}

export default App;
