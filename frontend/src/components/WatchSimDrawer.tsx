import { useEffect, useState } from "react";
import {
  AlertOctagon,
  Clock,
  ExternalLink,
  FastForward,
  Sunrise,
  Watch,
  X,
} from "lucide-react";
import { guardioApi } from "../api";
import { useWatchVoice } from "../hooks/useWatchVoice";
import type { FamilyStatusResponse } from "../types";
import { WearOsWatchFace } from "./WearOsWatchFace";

interface WatchSimDrawerProps {
  open: boolean;
  onClose: () => void;
  familyStatus: FamilyStatusResponse | null;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  onOpenFullWatch?: () => void;
  resetEpoch?: number;
}

export function WatchSimDrawer({
  open,
  onClose,
  familyStatus,
  onRefreshAll,
  onOpenFullWatch,
  resetEpoch = 0,
}: WatchSimDrawerProps) {
  const [busyEvent, setBusyEvent] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<string | null>(null);

  const watchVoice = useWatchVoice({
    active: open,
    familyStatus,
    onRefreshAll,
    resetEpoch,
  });

  useEffect(() => {
    if (resetEpoch > 0) {
      setLastReceipt(null);
      setBusyEvent(null);
    }
  }, [resetEpoch]);

  if (!open) return null;

  const triggerEvent = async (event: "wake" | "missed_wake") => {
    setBusyEvent(event);
    watchVoice.setError(null);
    try {
      const res = await guardioApi.sendDeviceEvent(event, {
        source: "guardio-watch-sim",
      });
      if (event === "wake") {
        setLastReceipt(
          `Wake logged · ${String(res.scheduled_reminders ?? 0)} scheduled, ${String(res.triggered_reminders ?? 0)} triggered.`
        );
      } else {
        setLastReceipt(`Event '${event}' sent · Escalation started.`);
      }
      await onRefreshAll(true);
    } catch (err) {
      watchVoice.setError(
        err instanceof Error ? err.message : "Watch event failed."
      );
    } finally {
      setBusyEvent(null);
    }
  };

  const handleSimulateFall = async () => {
    setLastReceipt("Fall SOS active · Speaking check-in & listening...");
    await watchVoice.triggerSosFall();
  };

  const handleFastForward = async () => {
    setBusyEvent("fast-forward");
    watchVoice.setError(null);
    try {
      const res = await guardioApi.fastForwardTimeout(60);
      setLastReceipt(
        `Fast-forwarded ${res.advanced_count} active escalation(s).`
      );
      await onRefreshAll(false);
    } catch (err) {
      watchVoice.setError(
        err instanceof Error ? err.message : "Fast-forward failed."
      );
    } finally {
      setBusyEvent(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-stone-900/45 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Panel */}
      <aside className="animate-drawer-in relative z-10 flex h-full w-full max-w-md flex-col justify-between overflow-y-auto border-l border-zinc-800/90 bg-zinc-950 p-5 text-zinc-100 shadow-2xl">
        <div className="space-y-5">
          {/* Drawer Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-800 text-emerald-400">
                <Watch className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-display text-base font-bold tracking-tight text-white">
                  Amma&apos;s Watch Sim
                </h2>
                <p className="text-[11px] text-zinc-400">
                  Gemini Fast Voice STT · Neural TTS
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {onOpenFullWatch && (
                <button
                  type="button"
                  onClick={onOpenFullWatch}
                  className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-300 transition hover:border-emerald-500/40 hover:text-white"
                  title="Open standalone /watch view"
                >
                  <span>/watch</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close watch simulator"
                className="rounded-xl p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Round Wear OS Watch Face */}
          <div className="flex justify-center pt-1">
            <WearOsWatchFace
              size="drawer"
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
              onTriggerSos={() => void handleSimulateFall()}
              onToggleOrb={() => void watchVoice.startTalkOrToggleOrb()}
              onTapToSend={() => void watchVoice.tapToSend()}
              onEndLoop={watchVoice.endLoop}
              onQuickImOkay={() => void watchVoice.quickImOkay()}
              onSendText={watchVoice.sendTextTurn}
            />
          </div>

          {/* Simulator Event Controls */}
          <div className="space-y-2 border-t border-zinc-900 pt-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              Device & Demo Events
            </div>

            <button
              type="button"
              disabled={busyEvent !== null}
              onClick={() => void triggerEvent("wake")}
              className="flex w-full items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-left text-sm font-semibold text-white transition hover:border-emerald-500/50 hover:bg-zinc-800 active:scale-[0.985] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <Sunrise className="h-4 w-4 text-emerald-400" />
                Morning Wake (wake)
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                {busyEvent === "wake" ? "Sending..." : "POST"}
              </span>
            </button>

            <button
              type="button"
              disabled={busyEvent !== null}
              onClick={() => void handleSimulateFall()}
              className="flex w-full items-center justify-between rounded-2xl border border-red-900/60 bg-red-950/40 px-4 py-2.5 text-left text-sm font-semibold text-red-100 transition hover:border-red-500/60 hover:bg-red-950/70 active:scale-[0.985] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <AlertOctagon className="h-4 w-4 text-red-400" />
                Simulate Fall (SOS Mode)
              </span>
              <span className="font-mono text-[11px] text-red-300">SOS</span>
            </button>

            <button
              type="button"
              disabled={busyEvent !== null}
              onClick={() => void triggerEvent("missed_wake")}
              className="flex w-full items-center justify-between rounded-2xl border border-amber-900/50 bg-amber-950/30 px-4 py-2.5 text-left text-sm font-semibold text-amber-100 transition hover:border-amber-500/60 hover:bg-amber-950/50 active:scale-[0.985] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <Clock className="h-4 w-4 text-amber-400" />
                Missed Wake Window (missed_wake)
              </span>
              <span className="font-mono text-[11px] text-amber-300">
                {busyEvent === "missed_wake" ? "Sending..." : "POST"}
              </span>
            </button>

            <button
              type="button"
              disabled={busyEvent !== null}
              onClick={() => void handleFastForward()}
              className="flex w-full items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-left text-sm font-semibold text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-800 active:scale-[0.985] disabled:opacity-50"
            >
              <span className="flex items-center gap-3">
                <FastForward className="h-4 w-4 text-sky-400" />
                Fast-Forward Timer (+60s)
              </span>
              <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                {busyEvent === "fast-forward" ? "Advancing..." : "DEMO"}
              </span>
            </button>
          </div>

          {lastReceipt && (
            <div className="rounded-2xl border border-emerald-900/60 bg-emerald-950/40 px-3.5 py-2 text-xs text-emerald-200">
              {lastReceipt}
            </div>
          )}

          {watchVoice.error && (
            <div className="rounded-2xl border border-red-900/60 bg-red-950/50 px-3.5 py-2 text-xs text-red-200">
              {watchVoice.error}
            </div>
          )}
        </div>

        <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
          Captures 16kHz WAV clips in-browser, transcribes via Gemini Flash-Lite
          STT, and syncs live turns to the Family Dashboard every 3 seconds.
        </p>
      </aside>
    </div>
  );
}
