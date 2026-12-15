import { ArrowLeft, ShieldCheck, Watch } from "lucide-react";
import { useWatchVoice } from "../hooks/useWatchVoice";
import type { FamilyStatusResponse } from "../types";
import { WearOsWatchFace } from "./WearOsWatchFace";

interface WatchPageProps {
  apiOnline: boolean | null;
  familyStatus: FamilyStatusResponse | null;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  onNavigateDashboard: () => void;
}

export function WatchPage({
  apiOnline,
  familyStatus,
  onRefreshAll,
  onNavigateDashboard,
}: WatchPageProps) {
  const watchVoice = useWatchVoice({
    active: true,
    familyStatus,
    onRefreshAll,
  });

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,#18181b_0%,#09090b_55%,#000000_100%)] text-zinc-100">
      {/* Minimal Top Bar */}
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-4 sm:px-6">
        <button
          type="button"
          onClick={onNavigateDashboard}
          className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/90 px-3.5 py-1.5 text-xs font-semibold text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800 active:scale-[0.985]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Family Dashboard
        </button>

        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600/20 text-emerald-400 ring-1 ring-emerald-500/30">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <span className="font-display text-base font-bold tracking-wide text-white">
            Guardio Watch
          </span>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
            apiOnline === true
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : apiOnline === false
                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                : "border-zinc-700 bg-zinc-900 text-zinc-400"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              apiOnline === true
                ? "bg-emerald-400"
                : apiOnline === false
                  ? "bg-amber-400"
                  : "bg-zinc-500"
            }`}
          />
          {apiOnline === true
            ? "Connected"
            : apiOnline === false
              ? "Offline"
              : "Checking"}
        </span>
      </header>

      {/* Centered Wear OS Watch Stage */}
      <main className="mx-auto flex min-h-[calc(100vh-80px)] max-w-2xl flex-col items-center justify-center px-4 pb-10 pt-2">
        <div className="mb-4 flex items-center gap-2 text-xs font-medium text-zinc-400">
          <Watch className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            Wear OS Hands-Free Mode · Gemini Fast Voice STT &amp; Neural TTS
          </span>
        </div>

        <WearOsWatchFace
          size="full"
          familyStatus={familyStatus}
          orbState={watchVoice.orbState}
          watchMode={watchVoice.watchMode}
          loopActive={watchVoice.loopActive}
          language={watchVoice.language}
          onChangeLanguage={watchVoice.setLanguage}
          muted={watchVoice.muted}
          onToggleMute={watchVoice.toggleMute}
          micLevel={watchVoice.micLevel}
          modelState={watchVoice.modelState}
          lastCaption={watchVoice.lastCaption}
          voiceHint={watchVoice.voiceHint}
          onStartCheckIn={() => void watchVoice.startCheckIn()}
          onTriggerSos={() => void watchVoice.triggerSosFall()}
          onToggleOrb={() => void watchVoice.startTalkOrToggleOrb()}
          onTapToSend={() => void watchVoice.tapToSend()}
          onEndLoop={watchVoice.endLoop}
          onQuickImOkay={() => void watchVoice.quickImOkay()}
          onSendText={watchVoice.sendTextTurn}
        />

        {watchVoice.error && (
          <div className="mt-4 w-full max-w-xs rounded-2xl border border-red-900/60 bg-red-950/50 px-3.5 py-2 text-center text-xs text-red-200">
            {watchVoice.error}
          </div>
        )}
      </main>
    </div>
  );
}
