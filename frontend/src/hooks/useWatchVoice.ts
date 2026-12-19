import { useCallback, useEffect, useRef, useState } from "react";
import { guardioApi } from "../api";
import { whisperClient } from "../audio/whisperClient";
import {
  useVoiceCapture,
  type VoiceTranscriptionResult,
} from "./useVoiceCapture";
import { useVoicePlayback } from "./useVoicePlayback";
import type {
  FamilyStatusResponse,
  ParentToolAction,
  WatchTurnItem,
} from "../types";

export type WatchOrbState =
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "speaking";

export type WatchMode = "idle" | "talk" | "checkin" | "sos";
export type WatchLanguage = "auto" | "hinglish" | "hindi";

export interface WatchMessage {
  role: "user" | "assistant";
  content: string;
}

export interface WatchTurnCaption {
  userText: string;
  replyText: string;
  actions: ParentToolAction[];
}

export const CHECKIN_GREETING =
  "नमस्ते अम्मा, आप कैसी हैं आज? आपने सुबह की दवाई ले ली?";
export const SOS_PROMPT = "Amma, are you okay? Can you get up?";

function getCheckinGreeting(language: WatchLanguage): string {
  if (language === "hinglish") {
    return "नमस्ते अम्मा, आप कैसी हैं आज? आपने सुबह की BP tablet ले ली?";
  }
  return CHECKIN_GREETING;
}

function getSosPrompt(language: WatchLanguage): string {
  if (language === "hindi" || language === "hinglish") {
    return "अम्मा, क्या आप ठीक हैं? क्या आप आराम से उठ सकती हैं?";
  }
  return SOS_PROMPT;
}

interface UseWatchVoiceOptions {
  active: boolean;
  familyStatus: FamilyStatusResponse | null;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  resetEpoch?: number;
}

export function useWatchVoice({
  active,
  familyStatus,
  onRefreshAll,
  resetEpoch = 0,
}: UseWatchVoiceOptions) {
  const playback = useVoicePlayback();
  const capture = useVoiceCapture();

  const [orbState, setOrbState] = useState<WatchOrbState>("idle");
  const [watchMode, setWatchMode] = useState<WatchMode>("idle");
  const [loopActive, setLoopActive] = useState(false);
  const [language, setLanguage] = useState<WatchLanguage>("auto");
  const [muted, setMuted] = useState(false);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watchHistory, setWatchHistory] = useState<WatchMessage[]>([]);
  const [lastCaption, setLastCaption] = useState<WatchTurnCaption | null>(null);

  const loopSessionRef = useRef(0);
  const loopActiveRef = useRef(false);
  const watchModeRef = useRef<WatchMode>("idle");
  const languageRef = useRef<WatchLanguage>(language);
  const mutedRef = useRef<boolean>(muted);
  const historyRef = useRef<WatchMessage[]>(watchHistory);
  const emptyRetryCountRef = useRef(0);
  const spokenEscalationIdsRef = useRef<Set<number>>(new Set());

  loopActiveRef.current = loopActive;
  watchModeRef.current = watchMode;
  languageRef.current = language;
  mutedRef.current = muted;
  historyRef.current = watchHistory;

  const { speak: playbackSpeak, stop: playbackStop, unlock: playbackUnlock } =
    playback;
  const {
    phase: capturePhase,
    micLevel,
    modelState,
    start: captureStart,
    stopAndTranscribe: captureStopAndTranscribe,
    cancel: captureCancel,
  } = capture;

  // Keep orbState aligned with shared capture hook phases without clobbering thinking/speaking.
  useEffect(() => {
    if (capturePhase === "listening") {
      setOrbState("listening");
    } else if (capturePhase === "transcribing") {
      setOrbState("transcribing");
    }
  }, [capturePhase]);

  const stopSpeaking = useCallback(() => {
    playbackStop();
    setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
  }, [playbackStop]);

  const cancelAllMedia = useCallback(() => {
    loopSessionRef.current += 1;
    captureCancel();
    stopSpeaking();
    setLoopActive(false);
    loopActiveRef.current = false;
  }, [captureCancel, stopSpeaking]);

  useEffect(() => {
    if (!active) {
      cancelAllMedia();
      setOrbState("idle");
      setWatchMode("idle");
    }
  }, [active, cancelAllMedia]);

  useEffect(() => {
    return () => {
      cancelAllMedia();
    };
  }, [cancelAllMedia]);

  useEffect(() => {
    if (resetEpoch === 0) return;
    cancelAllMedia();
    setOrbState("idle");
    setWatchMode("idle");
    watchModeRef.current = "idle";
    setWatchHistory([]);
    historyRef.current = [];
    setLastCaption(null);
    setVoiceHint(null);
    setError(null);
    spokenEscalationIdsRef.current.clear();
  }, [resetEpoch, cancelAllMedia]);

  const speakTextAsync = useCallback(
    async (text: string, sessionId: number): Promise<void> => {
      const clean = text.trim();
      if (!clean || loopSessionRef.current !== sessionId) return;

      setOrbState("speaking");
      await playbackSpeak(clean, "watch", {
        language: languageRef.current,
        muted: mutedRef.current,
        mutedHoldMs: 350,
      });

      if (loopSessionRef.current === sessionId) {
        setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
      }
    },
    [playbackSpeak]
  );

  // Sync latest backend transcript caption if watch hasn't had a local caption yet
  useEffect(() => {
    const turns: WatchTurnItem[] = familyStatus?.watch_transcript ?? [];
    if (turns.length === 0 || lastCaption !== null) return;
    const lastGuardio = [...turns]
      .reverse()
      .find((t) => t.speaker === "Guardio");
    const lastAmma = [...turns].reverse().find((t) => t.speaker === "Amma");
    if (lastGuardio) {
      setLastCaption({
        userText: lastAmma?.text ?? "",
        replyText: lastGuardio.text,
        actions: [],
      });
    }
  }, [familyStatus?.watch_transcript, lastCaption]);

  const escalation =
    familyStatus?.mode === "alert" ? familyStatus.escalation : null;
  const isCheckingParent = escalation?.status === "checking_parent";

  // Speak external checking_parent prompts (e.g. Missed Wake Window) if not already in a voice loop
  useEffect(() => {
    if (!active || !isCheckingParent || !escalation) return;
    if (spokenEscalationIdsRef.current.has(escalation.id)) return;
    spokenEscalationIdsRef.current.add(escalation.id);

    if (!loopActiveRef.current && orbState === "idle") {
      const prompt =
        escalation.check_in_prompt?.trim() || "Amma, kya aap theek hain?";
      const sid = loopSessionRef.current;
      void speakTextAsync(prompt, sid);
    }
  }, [active, isCheckingParent, escalation, orbState, speakTextAsync]);

  const beginListeningRef = useRef<
    ((sessionId: number, mode: WatchMode) => Promise<void>) | null
  >(null);

  const handleTranscribed = useCallback(
    async (
      transcription: VoiceTranscriptionResult,
      sessionId: number,
      mode: WatchMode
    ): Promise<void> => {
      if (loopSessionRef.current !== sessionId) return;

      const trimmed = transcription.text.trim();
      emptyRetryCountRef.current = 0;
      setOrbState("thinking");
      setError(null);

      const source =
        mode === "checkin"
          ? "watch_checkin"
          : mode === "sos"
            ? "watch_sos"
            : "watch";

      const recentHistory = historyRef.current.slice(-8).map((item) => ({
        role: item.role,
        content: item.content,
      }));

      try {
        const res = await guardioApi.sendParentTurn(
          trimmed,
          recentHistory,
          source,
          {
            language_mode: languageRef.current,
            detected_language: transcription.detected_language,
          }
        );
        if (loopSessionRef.current !== sessionId) return;

        const nextHistory: WatchMessage[] = [
          ...historyRef.current,
          { role: "user" as const, content: trimmed },
          { role: "assistant" as const, content: res.reply },
        ].slice(-12);
        setWatchHistory(nextHistory);

        const actions = res.actions ?? [];
        setLastCaption({
          userText: trimmed,
          replyText: res.reply,
          actions,
        });

        await onRefreshAll(true);
        if (loopSessionRef.current !== sessionId) return;

        const isEscalated = actions.some(
          (a) =>
            a.tool === "trigger_family_escalation" ||
            (a.tool === "confirm_wellbeing" && a.escalated)
        );
        const isResolvedOkay = actions.some(
          (a) => a.tool === "confirm_wellbeing" && !a.escalated
        );

        await speakTextAsync(res.reply, sessionId);
        if (loopSessionRef.current !== sessionId) return;

        if (isEscalated) {
          setLoopActive(false);
          loopActiveRef.current = false;
          setWatchMode("sos");
          setOrbState("idle");
          setVoiceHint("Family alerted · Rahul notified immediately.");
          return;
        }

        if (isResolvedOkay) {
          setLoopActive(false);
          loopActiveRef.current = false;
          setWatchMode("idle");
          setOrbState("idle");
          setVoiceHint("Wellbeing confirmed · Check-in complete.");
          return;
        }

        if (
          loopActiveRef.current &&
          (mode === "checkin" || mode === "sos")
        ) {
          await beginListeningRef.current?.(sessionId, mode);
        } else {
          setOrbState("idle");
        }
      } catch (err) {
        if (loopSessionRef.current !== sessionId) return;
        setOrbState("idle");
        setLoopActive(false);
        loopActiveRef.current = false;
        setVoiceHint(
          err instanceof Error ? err.message : "Voice turn failed."
        );
      }
    },
    [onRefreshAll, speakTextAsync]
  );

  const beginListening = useCallback(
    async (sessionId: number, mode: WatchMode): Promise<void> => {
      if (loopSessionRef.current !== sessionId) return;
      setVoiceHint(null);
      setError(null);

      await captureStart({
        language: languageRef.current,
        silenceHangoverMs: 850,
        onTranscribed: (result) =>
          handleTranscribed(result, sessionId, mode),
        onShortAudio: async () => {
          if (loopSessionRef.current !== sessionId) return;
          if (loopActiveRef.current && emptyRetryCountRef.current < 2) {
            emptyRetryCountRef.current += 1;
            setVoiceHint("Didn't catch that — listening again...");
            await beginListeningRef.current?.(sessionId, mode);
            return;
          }
          setOrbState("idle");
          setLoopActive(false);
          loopActiveRef.current = false;
          setVoiceHint("No speech captured — tap the mic orb to talk.");
        },
        onEmptyTranscript: async () => {
          if (loopSessionRef.current !== sessionId) return;
          if (loopActiveRef.current && emptyRetryCountRef.current < 2) {
            emptyRetryCountRef.current += 1;
            setVoiceHint("Could not hear clearly — listening again...");
            await beginListeningRef.current?.(sessionId, mode);
            return;
          }
          setOrbState("idle");
          setLoopActive(false);
          loopActiveRef.current = false;
          setVoiceHint(
            "No clear speech heard — tap the mic orb or type below."
          );
        },
        onNoSpeechTimeout: () => {
          if (loopSessionRef.current !== sessionId) return;
          setOrbState("idle");
          setLoopActive(false);
          loopActiveRef.current = false;
          setVoiceHint("No speech heard — tap the mic orb whenever ready.");
        },
        onError: (err) => {
          if (loopSessionRef.current !== sessionId) return;
          setOrbState("idle");
          setLoopActive(false);
          loopActiveRef.current = false;
          const msg = err.message || "Microphone access failed.";
          setVoiceHint(
            msg.toLowerCase().includes("denied") ||
              msg.toLowerCase().includes("notallowed")
              ? "Mic permission blocked — allow microphone in browser or type below."
              : msg
          );
        },
      });
    },
    [captureStart, handleTranscribed]
  );

  beginListeningRef.current = beginListening;

  const startCheckIn = useCallback(async () => {
    cancelAllMedia();
    playbackUnlock();
    const sessionId = loopSessionRef.current;
    emptyRetryCountRef.current = 0;
    const greeting = getCheckinGreeting(languageRef.current);

    setWatchMode("checkin");
    watchModeRef.current = "checkin";
    setLoopActive(true);
    loopActiveRef.current = true;
    setVoiceHint(null);
    setError(null);
    setLastCaption({
      userText: "",
      replyText: greeting,
      actions: [],
    });

    const modelWarmup = whisperClient.ensureLoaded();

    void guardioApi
      .addWatchTranscriptTurn("Guardio", greeting, [], "watch_checkin")
      .then(() => onRefreshAll(false))
      .catch(() => {
        // Non-blocking transcript log
      });

    await speakTextAsync(greeting, sessionId);
    if (loopSessionRef.current !== sessionId) return;

    try {
      await modelWarmup;
    } catch (err) {
      if (loopSessionRef.current === sessionId) {
        setOrbState("idle");
        setLoopActive(false);
        loopActiveRef.current = false;
        setVoiceHint(
          err instanceof Error
            ? err.message
            : "Could not initialize Gemini voice transcription."
        );
      }
      return;
    }

    if (loopSessionRef.current !== sessionId || !loopActiveRef.current) return;
    await beginListening(sessionId, "checkin");
  }, [
    beginListening,
    cancelAllMedia,
    onRefreshAll,
    playbackUnlock,
    speakTextAsync,
  ]);

  const triggerSosFall = useCallback(async () => {
    cancelAllMedia();
    playbackUnlock();
    const sessionId = loopSessionRef.current;
    emptyRetryCountRef.current = 0;
    const sosPrompt = getSosPrompt(languageRef.current);

    setWatchMode("sos");
    watchModeRef.current = "sos";
    setLoopActive(true);
    loopActiveRef.current = true;
    setVoiceHint(null);
    setError(null);
    setLastCaption({
      userText: "",
      replyText: sosPrompt,
      actions: [],
    });

    const modelWarmup = whisperClient.ensureLoaded();

    try {
      const eventRes = await guardioApi.sendDeviceEvent("fall", {
        source: "guardio-watch-sos",
      });
      const escObj = eventRes.escalation as { id?: number } | undefined;
      if (escObj?.id) {
        spokenEscalationIdsRef.current.add(escObj.id);
      }
      await onRefreshAll(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to send fall event."
      );
    }

    if (loopSessionRef.current !== sessionId) return;

    void guardioApi
      .addWatchTranscriptTurn("Guardio", sosPrompt, [], "watch_sos")
      .then(() => onRefreshAll(false))
      .catch(() => {
        // Non-blocking transcript log
      });

    await speakTextAsync(sosPrompt, sessionId);
    if (loopSessionRef.current !== sessionId) return;

    try {
      await modelWarmup;
    } catch (err) {
      if (loopSessionRef.current === sessionId) {
        setOrbState("idle");
        setLoopActive(false);
        loopActiveRef.current = false;
        setVoiceHint(
          err instanceof Error
            ? err.message
            : "Could not initialize Gemini voice transcription."
        );
      }
      return;
    }

    if (loopSessionRef.current !== sessionId || !loopActiveRef.current) return;
    await beginListening(sessionId, "sos");
  }, [
    beginListening,
    cancelAllMedia,
    onRefreshAll,
    playbackUnlock,
    speakTextAsync,
  ]);

  const tapToSend = useCallback(async () => {
    if (orbState !== "listening") return;
    await captureStopAndTranscribe();
  }, [captureStopAndTranscribe, orbState]);

  const startTalkOrToggleOrb = useCallback(async () => {
    if (orbState === "thinking" || orbState === "transcribing") return;
    playbackUnlock();

    if (orbState === "speaking") {
      stopSpeaking();
      if (loopActiveRef.current) {
        await beginListening(loopSessionRef.current, watchModeRef.current);
      }
      return;
    }

    if (orbState === "listening") {
      await tapToSend();
      return;
    }

    cancelAllMedia();
    const sessionId = loopSessionRef.current;
    emptyRetryCountRef.current = 0;
    setWatchMode("talk");
    watchModeRef.current = "talk";
    setLoopActive(false);
    loopActiveRef.current = false;

    try {
      await whisperClient.ensureLoaded();
    } catch (err) {
      setVoiceHint(
        err instanceof Error
          ? err.message
          : "Could not initialize Gemini voice transcription."
      );
      return;
    }

    if (loopSessionRef.current !== sessionId) return;
    await beginListening(sessionId, "talk");
  }, [
    beginListening,
    cancelAllMedia,
    orbState,
    playbackUnlock,
    stopSpeaking,
    tapToSend,
  ]);

  const endLoop = useCallback(() => {
    cancelAllMedia();
    setOrbState("idle");
    setWatchMode("idle");
    watchModeRef.current = "idle";
    setVoiceHint(null);
  }, [cancelAllMedia]);

  const sendTextTurn = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || orbState === "thinking" || orbState === "transcribing") {
        return;
      }

      captureCancel();
      stopSpeaking();
      playbackUnlock();
      const sessionId = (loopSessionRef.current += 1);
      const currentMode = watchModeRef.current;

      setOrbState("thinking");
      setVoiceHint(null);
      setError(null);

      const recentHistory = historyRef.current.slice(-8).map((item) => ({
        role: item.role,
        content: item.content,
      }));
      const source =
        currentMode === "checkin"
          ? "watch_checkin"
          : currentMode === "sos"
            ? "watch_sos"
            : "watch";

      try {
        const res = await guardioApi.sendParentTurn(
          trimmed,
          recentHistory,
          source,
          {
            language_mode: languageRef.current,
            detected_language: /[\u0900-\u097F]/.test(trimmed) ? "hi" : null,
          }
        );
        if (loopSessionRef.current !== sessionId) return;

        const nextHistory: WatchMessage[] = [
          ...historyRef.current,
          { role: "user" as const, content: trimmed },
          { role: "assistant" as const, content: res.reply },
        ].slice(-12);
        setWatchHistory(nextHistory);
        setLastCaption({
          userText: trimmed,
          replyText: res.reply,
          actions: res.actions ?? [],
        });

        await onRefreshAll(true);
        if (loopSessionRef.current !== sessionId) return;

        await speakTextAsync(res.reply, sessionId);
        if (loopSessionRef.current !== sessionId) return;
        setOrbState("idle");
      } catch (err) {
        if (loopSessionRef.current !== sessionId) return;
        setOrbState("idle");
        setVoiceHint(
          err instanceof Error ? err.message : "Could not reach Guardio backend."
        );
      }
    },
    [
      captureCancel,
      onRefreshAll,
      orbState,
      playbackUnlock,
      speakTextAsync,
      stopSpeaking,
    ]
  );

  const quickImOkay = useCallback(async () => {
    setLoopActive(false);
    loopActiveRef.current = false;
    setWatchMode("idle");
    watchModeRef.current = "idle";
    await sendTextTurn("Haan, main theek hoon");
  }, [sendTextTurn]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (next) {
        stopSpeaking();
      } else {
        playbackUnlock();
      }
      return next;
    });
  }, [playbackUnlock, stopSpeaking]);

  return {
    orbState,
    watchMode,
    loopActive,
    language,
    setLanguage,
    muted,
    toggleMute,
    micLevel,
    modelState,
    voiceHint,
    error,
    setError,
    lastCaption,
    watchHistory,
    startCheckIn,
    triggerSosFall,
    startTalkOrToggleOrb,
    tapToSend,
    endLoop,
    sendTextTurn,
    quickImOkay,
  };
}
