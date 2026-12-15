import {
  env,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
  type ProgressInfo,
} from "@huggingface/transformers";

// Always fetch ONNX weights from Hugging Face Hub and persist in Browser Cache API.
env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = "onnx-community/whisper-base";

type WhisperBackend = "webgpu" | "wasm";
export type WhisperLanguageMode = "auto" | "hinglish" | "hindi";
export type DetectedLanguageCode = "en" | "hi";

export type WhisperWorkerRequest =
  | { type: "load" }
  | {
      type: "transcribe";
      id: number;
      audio: Float32Array;
      language?: WhisperLanguageMode | "en" | "hi";
    };

export type WhisperWorkerResponse =
  | { type: "loading"; backend: WhisperBackend }
  | { type: "progress"; progress: number; file?: string }
  | { type: "ready"; backend: WhisperBackend }
  | {
      type: "result";
      id: number;
      text: string;
      detected_language: DetectedLanguageCode;
    }
  | { type: "error"; id?: number; error: string };

let transcriberInstance: AutomaticSpeechRecognitionPipeline | null = null;
let loadingPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let activeBackend: WhisperBackend | null = null;

async function isWebGpuAvailable(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    return false;
  }
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    const adapter = await nav.gpu?.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function cleanWhisperTranscript(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // Filter out common Whisper non-speech tokens when no actual words exist.
  const withoutMarkers = trimmed
    .replace(/\[(?:blank_audio|silence|music|noise|applause|laughter|inaudible)\]/gi, "")
    .replace(/\((?:silence|music|noise|applause|laughter|inaudible|blank audio)\)/gi, "")
    .trim();

  return withoutMarkers;
}

const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;
const HINDI_HINGLISH_KEYWORDS_RE =
  /\b(kya|hai|hoon|hu|hun|nahi|nhi|dard|dawai|dawa|goli|theek|thik|mujhe|kaise|kaisi|aaj|uth|gir|gayi|gaya|paani|khana|beta|amma|bachao|madad|chakkar|chot|mera|meri|subah|raat|haan|han|ji|aap|main|raha|rahi|karo|lena|leni|namaste)\b/i;

function inferDetectedLanguage(text: string): DetectedLanguageCode {
  if (DEVANAGARI_SCRIPT_RE.test(text) || HINDI_HINGLISH_KEYWORDS_RE.test(text)) {
    return "hi";
  }
  return "en";
}

async function createPipelineWithFallback(): Promise<AutomaticSpeechRecognitionPipeline> {
  const fileProgress = new Map<string, { loaded: number; total: number }>();
  let lastEmittedPct = -1;

  const emitProgress = (info: ProgressInfo) => {
    let pct: number | null = null;
    let fileLabel: string | undefined;

    if (info.status === "progress_total") {
      pct = Math.max(0, Math.min(100, Math.round(info.progress)));
      fileLabel = "whisper-base";
    } else if (info.status === "progress") {
      fileProgress.set(info.file, { loaded: info.loaded, total: info.total });
      let loadedSum = 0;
      let totalSum = 0;
      for (const entry of fileProgress.values()) {
        loadedSum += entry.loaded;
        totalSum += entry.total;
      }
      pct =
        totalSum > 0
          ? Math.max(0, Math.min(100, Math.round((loadedSum / totalSum) * 100)))
          : Math.max(0, Math.min(100, Math.round(info.progress)));
      fileLabel = info.file;
    } else if (info.status === "done") {
      const existing = fileProgress.get(info.file);
      if (existing && existing.total > 0) {
        fileProgress.set(info.file, {
          loaded: existing.total,
          total: existing.total,
        });
      }
    }

    if (pct !== null && pct !== lastEmittedPct) {
      lastEmittedPct = pct;
      self.postMessage({
        type: "progress",
        progress: pct,
        file: fileLabel,
      } satisfies WhisperWorkerResponse);
    }
  };

  if (await isWebGpuAvailable()) {
    try {
      activeBackend = "webgpu";
      self.postMessage({
        type: "loading",
        backend: "webgpu",
      } satisfies WhisperWorkerResponse);

      return await pipeline("automatic-speech-recognition", MODEL_ID, {
        device: "webgpu",
        dtype: {
          encoder_model: "fp32",
          decoder_model_merged: "q4",
        },
        progress_callback: emitProgress,
      });
    } catch {
      // Fall through cleanly to quantized WASM if WebGPU shader/init fails.
      fileProgress.clear();
      lastEmittedPct = -1;
    }
  }

  activeBackend = "wasm";
  self.postMessage({
    type: "loading",
    backend: "wasm",
  } satisfies WhisperWorkerResponse);

  return await pipeline("automatic-speech-recognition", MODEL_ID, {
    device: "wasm",
    dtype: "q8",
    progress_callback: emitProgress,
  });
}

async function getTranscriber(): Promise<AutomaticSpeechRecognitionPipeline> {
  if (transcriberInstance) {
    return transcriberInstance;
  }
  if (!loadingPromise) {
    loadingPromise = createPipelineWithFallback()
      .then((instance) => {
        transcriberInstance = instance;
        self.postMessage({
          type: "progress",
          progress: 100,
        } satisfies WhisperWorkerResponse);
        self.postMessage({
          type: "ready",
          backend: activeBackend ?? "wasm",
        } satisfies WhisperWorkerResponse);
        return instance;
      })
      .catch((err) => {
        loadingPromise = null;
        throw err;
      });
  }
  return loadingPromise;
}

self.addEventListener("message", async (event: MessageEvent<WhisperWorkerRequest>) => {
  const payload = event.data;

  if (payload.type === "load") {
    try {
      await getTranscriber();
    } catch (err) {
      self.postMessage({
        type: "error",
        error: err instanceof Error ? err.message : "Failed to load Whisper model.",
      } satisfies WhisperWorkerResponse);
    }
    return;
  }

  if (payload.type === "transcribe") {
    try {
      const transcriber = await getTranscriber();
      const whisperLanguage: "english" | "hindi" =
        payload.language === "en" ? "english" : "hindi";

      const options: Record<string, unknown> = {
        task: "transcribe",
        language: whisperLanguage,
        return_timestamps: false,
        chunk_length_s: 30,
        stride_length_s: 5,
      };

      const result = await transcriber(payload.audio, options);
      const rawText = Array.isArray(result)
        ? result.map((item) => item.text).join(" ")
        : result.text;
      const cleanedText = cleanWhisperTranscript(rawText ?? "");
      const detectedLanguage: DetectedLanguageCode =
        payload.language === "en"
          ? "en"
          : payload.language === "hindi" || payload.language === "hi"
            ? "hi"
            : inferDetectedLanguage(cleanedText);

      self.postMessage({
        type: "result",
        id: payload.id,
        text: cleanedText,
        detected_language: detectedLanguage,
      } satisfies WhisperWorkerResponse);
    } catch (err) {
      self.postMessage({
        type: "error",
        id: payload.id,
        error: err instanceof Error ? err.message : "Local transcription failed.",
      } satisfies WhisperWorkerResponse);
    }
  }
});
