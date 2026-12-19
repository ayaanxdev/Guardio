import { useCallback, useEffect, useRef, useState } from "react";
import { guardioApi } from "../api";
import { startMicCapture, type ActiveMicSession } from "../audio/micRecorder";
import {
  whisperClient,
  type WhisperLanguageHint,
  type WhisperModelState,
} from "../audio/whisperClient";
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

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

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

function selectPreferredVoice(
  voices: SpeechSynthesisVoice[],
  lang: WatchLanguage,
  text: string
): { voice: SpeechSynthesisVoice | null; targetLang: string } {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const effectiveLang: "en-IN" | "hi-IN" =
    lang === "hindi" || lang === "hinglish" || hasDevanagari ? "hi-IN" : "en-IN";

  if (voices.length === 0) {
    return { voice: null, targetLang: effectiveLang };
  }

  const lower = (v: SpeechSynthesisVoice) => v.lang.toLowerCase();

  if (effectiveLang === "hi-IN") {
    const voice =
      voices.find((v) => lower(v) === "hi-in") ??
      voices.find((v) => lower(v).startsWith("hi")) ??
      voices.find((v) => lower(v) === "en-in") ??
      voices.find((v) => lower(v).startsWith("en")) ??
      null;
    return { voice, targetLang: "hi-IN" };
  }

  const voice =
    voices.find((v) => lower(v) === "en-in") ??
    voices.find((v) => lower(v).startsWith("en-in")) ??
    voices.find((v) => lower(v).startsWith("en")) ??
    voices.find((v) => lower(v) === "hi-in") ??
    null;
  return { voice, targetLang: "en-IN" };
}

function toWhisperLang(language: WatchLanguage): WhisperLanguageHint {
  return language;
}

function toTtsLangHint(
  language: WatchLanguage,
  text: string
): "auto" | "en" | "hi" {
  if (language === "hindi" || /[\u0900-\u097F]/.test(text)) {
    return "hi";
  }
  return "auto";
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
  const [orbState, setOrbState] = useState<WatchOrbState>("idle");
  const [watchMode, setWatchMode] = useState<WatchMode>("idle");
  const [loopActive, setLoopActive] = useState(false);
  const [language, setLanguage] = useState<WatchLanguage>("auto");
  const [muted, setMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watchHistory, setWatchHistory] = useState<WatchMessage[]>([]);
  const [lastCaption, setLastCaption] = useState<WatchTurnCaption | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [modelState, setModelState] = useState<WhisperModelState>(() =>
    whisperClient.getState()
  );

  const micSessionRef = useRef<ActiveMicSession | null>(null);
  const loopSessionRef = useRef(0);
  const loopActiveRef = useRef(false);
  const watchModeRef = useRef<WatchMode>("idle");
  const languageRef = useRef<WatchLanguage>(language);
  const mutedRef = useRef<boolean>(muted);
  const voicesRef = useRef<SpeechSynthesisVoice[]>(voices);
  const historyRef = useRef<WatchMessage[]>(watchHistory);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const activeTtsResolveRef = useRef<(() => void) | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUnlockedRef = useRef(false);
  const activeObjectUrlRef = useRef<string | null>(null);
  const activeSpeakAbortRef = useRef<AbortController | null>(null);
  const emptyRetryCountRef = useRef(0);
  const spokenEscalationIdsRef = useRef<Set<number>>(new Set());

  loopActiveRef.current = loopActive;
  watchModeRef.current = watchMode;
  languageRef.current = language;
  mutedRef.current = muted;
  voicesRef.current = voices;
  historyRef.current = watchHistory;

  const getAudioElement = useCallback((): HTMLAudioElement | null => {
    if (typeof window === "undefined") return null;
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const unlockAudioElement = useCallback(() => {
    if (typeof window === "undefined" || audioUnlockedRef.current) return;
    const audio = getAudioElement();
    if (!audio) return;
    try {
      audio.muted = true;
      audio.src = SILENT_WAV_DATA_URI;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === "function") {
        void playPromise
          .then(() => {
            audioUnlockedRef.current = true;
            if (
              !activeObjectUrlRef.current &&
              audio.src.startsWith("data:audio/wav")
            ) {
              audio.pause();
              audio.removeAttribute("src");
            }
            audio.muted = false;
          })
          .catch(() => {
            audio.muted = false;
          });
      } else {
        audioUnlockedRef.current = true;
        audio.muted = false;
      }
    } catch {
      audio.muted = false;
    }
  }, [getAudioElement]);

  const revokeActiveAudioUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return whisperClient.subscribe(setModelState);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const loadVoices = () => {
      setVoices(window.speechSynthesis.getVoices());
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    };
  }, []);

  const stopSpeaking = useCallback(() => {
    if (activeSpeakAbortRef.current) {
      activeSpeakAbortRef.current.abort();
      activeSpeakAbortRef.current = null;
    }
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onloadedmetadata = null;
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // ignore if no media loaded
      }
      audio.removeAttribute("src");
      audio.load();
    }
    revokeActiveAudioUrl();

    activeUtteranceRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (activeTtsResolveRef.current) {
      const resolve = activeTtsResolveRef.current;
      activeTtsResolveRef.current = null;
      resolve();
    }
    setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
  }, [revokeActiveAudioUrl]);

  const cancelAllMedia = useCallback(() => {
    loopSessionRef.current += 1;
    if (micSessionRef.current) {
      micSessionRef.current.cancel();
      micSessionRef.current = null;
    }
    stopSpeaking();
    setMicLevel(0);
    setLoopActive(false);
    loopActiveRef.current = false;
  }, [stopSpeaking]);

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

  const speakWithBrowserFallback = useCallback(
    (clean: string, sessionId: number): Promise<void> => {
      if (
        mutedRef.current ||
        loopSessionRef.current !== sessionId ||
        typeof window === "undefined" ||
        !("speechSynthesis" in window)
      ) {
        if (loopSessionRef.current === sessionId) {
          setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
        }
        return Promise.resolve();
      }

      window.speechSynthesis.cancel();
      return new Promise((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          window.clearTimeout(safetyTimer);
          if (activeUtteranceRef.current === utterance) {
            activeUtteranceRef.current = null;
          }
          if (activeTtsResolveRef.current === finish) {
            activeTtsResolveRef.current = null;
          }
          if (loopSessionRef.current === sessionId) {
            setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
          }
          resolve();
        };

        const utterance = new SpeechSynthesisUtterance(clean);
        const { voice, targetLang } = selectPreferredVoice(
          voicesRef.current,
          languageRef.current,
          clean
        );
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        } else {
          utterance.lang = targetLang;
        }
        utterance.rate = 0.94;
        utterance.pitch = 1.0;

        const safetyMs = Math.max(4500, Math.min(18000, clean.length * 120));
        const safetyTimer = window.setTimeout(finish, safetyMs);

        utterance.onstart = () => {
          if (loopSessionRef.current === sessionId) {
            setOrbState("speaking");
          }
        };
        utterance.onend = finish;
        utterance.onerror = finish;

        activeUtteranceRef.current = utterance;
        activeTtsResolveRef.current = finish;
        setOrbState("speaking");
        window.speechSynthesis.speak(utterance);
      });
    },
    []
  );

  const speakTextAsync = useCallback(
    async (text: string, sessionId: number): Promise<void> => {
      const clean = text.trim();
      if (!clean || loopSessionRef.current !== sessionId) {
        return;
      }

      if (mutedRef.current || typeof window === "undefined") {
        setOrbState("speaking");
        await new Promise<void>((resolve) => {
          window.setTimeout(() => {
            if (loopSessionRef.current === sessionId) {
              setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
            }
            resolve();
          }, 350);
        });
        return;
      }

      // Cancel any in-flight TTS request or active audio before starting this utterance.
      if (activeSpeakAbortRef.current) {
        activeSpeakAbortRef.current.abort();
        activeSpeakAbortRef.current = null;
      }
      if (activeTtsResolveRef.current) {
        const prevResolve = activeTtsResolveRef.current;
        activeTtsResolveRef.current = null;
        prevResolve();
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }

      const audio = getAudioElement();
      if (!audio) {
        await speakWithBrowserFallback(clean, sessionId);
        return;
      }

      const abortController = new AbortController();
      activeSpeakAbortRef.current = abortController;
      setOrbState("speaking");

      let mp3Blob: Blob;
      try {
        mp3Blob = await guardioApi.speakVoice(
          clean,
          toTtsLangHint(languageRef.current, clean),
          abortController.signal
        );
      } catch (err) {
        if (activeSpeakAbortRef.current === abortController) {
          activeSpeakAbortRef.current = null;
        }
        if (
          abortController.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError") ||
          loopSessionRef.current !== sessionId ||
          mutedRef.current
        ) {
          if (loopSessionRef.current === sessionId) {
            setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
          }
          return;
        }
        await speakWithBrowserFallback(clean, sessionId);
        return;
      }

      if (activeSpeakAbortRef.current === abortController) {
        activeSpeakAbortRef.current = null;
      }
      if (loopSessionRef.current !== sessionId || mutedRef.current) {
        if (loopSessionRef.current === sessionId) {
          setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
        }
        return;
      }

      const objectUrl = URL.createObjectURL(mp3Blob);
      revokeActiveAudioUrl();
      activeObjectUrlRef.current = objectUrl;

      await new Promise<void>((resolve) => {
        let finished = false;
        let safetyTimer = window.setTimeout(
          () => finish(false),
          Math.max(15000, clean.length * 220)
        );

        const finish = (failed: boolean) => {
          if (finished) return;
          finished = true;
          window.clearTimeout(safetyTimer);
          audio.onended = null;
          audio.onerror = null;
          audio.onloadedmetadata = null;
          if (activeTtsResolveRef.current === resolveStop) {
            activeTtsResolveRef.current = null;
          }
          if (activeObjectUrlRef.current === objectUrl) {
            revokeActiveAudioUrl();
          } else {
            URL.revokeObjectURL(objectUrl);
          }

          if (
            failed &&
            loopSessionRef.current === sessionId &&
            !mutedRef.current
          ) {
            void speakWithBrowserFallback(clean, sessionId).then(resolve);
            return;
          }

          if (loopSessionRef.current === sessionId) {
            setOrbState((prev) => (prev === "speaking" ? "idle" : prev));
          }
          resolve();
        };

        const resolveStop = () => finish(false);
        activeTtsResolveRef.current = resolveStop;

        audio.onloadedmetadata = () => {
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            window.clearTimeout(safetyTimer);
            safetyTimer = window.setTimeout(
              () => finish(false),
              Math.ceil(audio.duration * 1000) + 4000
            );
          }
        };
        audio.onended = () => finish(false);
        audio.onerror = () => finish(true);

        audio.muted = false;
        audio.volume = 1;
        audio.src = objectUrl;
        const playResult = audio.play();
        if (playResult && typeof playResult.catch === "function") {
          void playResult.catch(() => finish(true));
        }
      });
    },
    [getAudioElement, revokeActiveAudioUrl, speakWithBrowserFallback]
  );

  // Sync latest backend transcript caption if watch hasn't had a local caption yet
  useEffect(() => {
    const turns: WatchTurnItem[] = familyStatus?.watch_transcript ?? [];
    if (turns.length === 0 || lastCaption !== null) return;
    const lastGuardio = [...turns].reverse().find((t) => t.speaker === "Guardio");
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

  const handleCapturedAudio = useCallback(
    async (
      audio: Float32Array,
      sessionId: number,
      mode: WatchMode
    ): Promise<void> => {
      if (loopSessionRef.current !== sessionId) return;

      if (audio.length < 1600) {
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
        return;
      }

      setOrbState("transcribing");
      setVoiceHint(null);

      try {
        const transcription = await whisperClient.transcribe(
          audio,
          toWhisperLang(languageRef.current)
        );
        if (loopSessionRef.current !== sessionId) return;

        const trimmed = transcription.text.trim();
        if (!trimmed) {
          if (loopActiveRef.current && emptyRetryCountRef.current < 2) {
            emptyRetryCountRef.current += 1;
            setVoiceHint("Could not hear clearly — listening again...");
            await beginListeningRef.current?.(sessionId, mode);
            return;
          }
          setOrbState("idle");
          setLoopActive(false);
          loopActiveRef.current = false;
          setVoiceHint("No clear speech heard — tap the mic orb or type below.");
          return;
        }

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

      if (micSessionRef.current) {
        micSessionRef.current.cancel();
        micSessionRef.current = null;
      }

      setVoiceHint(null);
      setError(null);
      setOrbState("listening");

      // Ensure server-side Gemini STT client is ready while Amma speaks.
      void whisperClient.ensureLoaded().catch(() => {
        // Error surfaced cleanly via modelState
      });

      try {
        const session = await startMicCapture({
          silenceHangoverMs: 850,
          onLevel: (level) => {
            if (loopSessionRef.current === sessionId) {
              setMicLevel(level);
            }
          },
          onAutoSilence: (result) => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (loopSessionRef.current === sessionId) {
              void handleCapturedAudio(result.audio, sessionId, mode);
            }
          },
          onNoSpeechTimeout: () => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (loopSessionRef.current !== sessionId) return;
            setOrbState("idle");
            setLoopActive(false);
            loopActiveRef.current = false;
            setVoiceHint("No speech heard — tap the mic orb whenever ready.");
          },
          onError: (err) => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (loopSessionRef.current !== sessionId) return;
            setOrbState("idle");
            setLoopActive(false);
            loopActiveRef.current = false;
            setVoiceHint(err.message);
          },
        });

        if (loopSessionRef.current !== sessionId) {
          session.cancel();
          return;
        }
        micSessionRef.current = session;
      } catch (err) {
        if (loopSessionRef.current !== sessionId) return;
        setOrbState("idle");
        setLoopActive(false);
        loopActiveRef.current = false;
        const msg =
          err instanceof Error ? err.message : "Microphone access failed.";
        setVoiceHint(
          msg.toLowerCase().includes("denied") ||
            msg.toLowerCase().includes("notallowed")
            ? "Mic permission blocked — allow microphone in Brave or type below."
            : msg
        );
      }
    },
    [handleCapturedAudio]
  );

  beginListeningRef.current = beginListening;

  const startCheckIn = useCallback(async () => {
    cancelAllMedia();
    unlockAudioElement();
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

    // Ensure server-side Gemini STT client is ready while Guardio greets Amma.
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
    speakTextAsync,
    unlockAudioElement,
  ]);

  const triggerSosFall = useCallback(async () => {
    cancelAllMedia();
    unlockAudioElement();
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
      setError(err instanceof Error ? err.message : "Failed to send fall event.");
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
    speakTextAsync,
    unlockAudioElement,
  ]);

  const tapToSend = useCallback(async () => {
    if (orbState !== "listening" || !micSessionRef.current) return;
    const sessionId = loopSessionRef.current;
    const activeSession = micSessionRef.current;
    micSessionRef.current = null;

    const result = await activeSession.stop();
    if (loopSessionRef.current !== sessionId) return;
    await handleCapturedAudio(result.audio, sessionId, watchModeRef.current);
  }, [handleCapturedAudio, orbState]);

  const startTalkOrToggleOrb = useCallback(async () => {
    if (orbState === "thinking" || orbState === "transcribing") return;
    unlockAudioElement();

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
    stopSpeaking,
    tapToSend,
    unlockAudioElement,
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

      if (micSessionRef.current) {
        micSessionRef.current.cancel();
        micSessionRef.current = null;
      }
      stopSpeaking();
      unlockAudioElement();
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
    [onRefreshAll, orbState, speakTextAsync, stopSpeaking, unlockAudioElement]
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
        unlockAudioElement();
      }
      return next;
    });
  }, [stopSpeaking, unlockAudioElement]);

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
