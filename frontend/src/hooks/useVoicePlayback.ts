import { useCallback, useEffect, useRef, useState } from "react";
import { guardioApi } from "../api";

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export type PlaybackLanguageHint = "auto" | "en" | "hi" | "hinglish" | "hindi";

export interface VoiceSpeakOptions {
  language?: PlaybackLanguageHint;
  muted?: boolean;
  cleanMarkdown?: boolean;
  mutedHoldMs?: number;
}

export interface UseVoicePlaybackReturn {
  speakingId: string | null;
  speak: (
    text: string,
    itemId: string,
    options?: VoiceSpeakOptions
  ) => Promise<void>;
  stop: () => void;
  unlock: () => void;
}

function cleanMarkdownForSpeech(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toTtsLangHint(
  language: PlaybackLanguageHint,
  text: string
): "auto" | "hi" {
  if (language === "hindi" || language === "hi" || /[\u0900-\u097F]/.test(text)) {
    return "hi";
  }
  return "auto";
}

function selectPreferredVoice(
  voices: SpeechSynthesisVoice[],
  lang: PlaybackLanguageHint,
  text: string
): { voice: SpeechSynthesisVoice | null; targetLang: string } {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const effectiveLang: "en-IN" | "hi-IN" =
    lang === "hindi" ||
    lang === "hinglish" ||
    lang === "hi" ||
    hasDevanagari
      ? "hi-IN"
      : "en-IN";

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

export function useVoicePlayback(): UseVoicePlaybackReturn {
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUnlockedRef = useRef(false);
  const activeObjectUrlRef = useRef<string | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeResolveRef = useRef<(() => void) | null>(null);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>(voices);
  const sessionRef = useRef(0);

  voicesRef.current = voices;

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

  const getAudioElement = useCallback((): HTMLAudioElement | null => {
    if (typeof window === "undefined") return null;
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const revokeActiveAudioUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  const unlock = useCallback(() => {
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

  const stop = useCallback(() => {
    sessionRef.current += 1;

    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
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

    if (activeResolveRef.current) {
      const resolve = activeResolveRef.current;
      activeResolveRef.current = null;
      resolve();
    }

    setSpeakingId(null);
  }, [revokeActiveAudioUrl]);

  const speakWithBrowserFallback = useCallback(
    (
      cleanText: string,
      sessionId: number,
      itemId: string,
      language: PlaybackLanguageHint
    ): Promise<void> => {
      if (
        sessionRef.current !== sessionId ||
        typeof window === "undefined" ||
        !("speechSynthesis" in window)
      ) {
        if (sessionRef.current === sessionId) {
          setSpeakingId(null);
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
          if (activeResolveRef.current === finish) {
            activeResolveRef.current = null;
          }
          if (sessionRef.current === sessionId) {
            setSpeakingId(null);
          }
          resolve();
        };

        const utterance = new SpeechSynthesisUtterance(cleanText);
        const { voice, targetLang } = selectPreferredVoice(
          voicesRef.current,
          language,
          cleanText
        );
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        } else {
          utterance.lang = targetLang;
        }
        utterance.rate = 0.94;
        utterance.pitch = 1.0;

        const safetyMs = Math.max(4500, Math.min(18000, cleanText.length * 120));
        const safetyTimer = window.setTimeout(finish, safetyMs);

        utterance.onstart = () => {
          if (sessionRef.current === sessionId) {
            setSpeakingId(itemId);
          }
        };
        utterance.onend = finish;
        utterance.onerror = finish;

        activeUtteranceRef.current = utterance;
        activeResolveRef.current = finish;
        setSpeakingId(itemId);
        window.speechSynthesis.speak(utterance);
      });
    },
    []
  );

  const speak = useCallback(
    async (
      rawText: string,
      itemId: string,
      options?: VoiceSpeakOptions
    ): Promise<void> => {
      const language = options?.language ?? "auto";
      const clean = options?.cleanMarkdown
        ? cleanMarkdownForSpeech(rawText)
        : rawText.trim();
      if (!clean) return;

      stop();
      const sessionId = sessionRef.current;

      if (options?.muted || typeof window === "undefined") {
        const holdMs = options?.mutedHoldMs ?? 0;
        if (holdMs > 0) {
          setSpeakingId(itemId);
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(() => {
              if (activeResolveRef.current === cancelHold) {
                activeResolveRef.current = null;
              }
              if (sessionRef.current === sessionId) {
                setSpeakingId(null);
              }
              resolve();
            }, holdMs);
            const cancelHold = () => {
              window.clearTimeout(timer);
              resolve();
            };
            activeResolveRef.current = cancelHold;
          });
        }
        return;
      }

      unlock();
      const audio = getAudioElement();
      if (!audio) {
        await speakWithBrowserFallback(clean, sessionId, itemId, language);
        return;
      }

      const abortController = new AbortController();
      activeAbortRef.current = abortController;
      setSpeakingId(itemId);

      let mp3Blob: Blob;
      try {
        mp3Blob = await guardioApi.speakVoice(
          clean,
          toTtsLangHint(language, clean),
          abortController.signal
        );
      } catch (err) {
        if (activeAbortRef.current === abortController) {
          activeAbortRef.current = null;
        }
        if (
          abortController.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError") ||
          sessionRef.current !== sessionId
        ) {
          if (sessionRef.current === sessionId) {
            setSpeakingId(null);
          }
          return;
        }
        await speakWithBrowserFallback(clean, sessionId, itemId, language);
        return;
      }

      if (activeAbortRef.current === abortController) {
        activeAbortRef.current = null;
      }
      if (sessionRef.current !== sessionId) {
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
          if (activeResolveRef.current === resolveStop) {
            activeResolveRef.current = null;
          }
          if (activeObjectUrlRef.current === objectUrl) {
            revokeActiveAudioUrl();
          } else {
            URL.revokeObjectURL(objectUrl);
          }

          if (failed && sessionRef.current === sessionId) {
            void speakWithBrowserFallback(clean, sessionId, itemId, language).then(
              resolve
            );
            return;
          }

          if (sessionRef.current === sessionId) {
            setSpeakingId(null);
          }
          resolve();
        };

        const resolveStop = () => finish(false);
        activeResolveRef.current = resolveStop;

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
    [
      getAudioElement,
      revokeActiveAudioUrl,
      speakWithBrowserFallback,
      stop,
      unlock,
    ]
  );

  useEffect(() => {
    return () => {
      stop();
    };
  }, [stop]);

  return {
    speakingId,
    speak,
    stop,
    unlock,
  };
}
