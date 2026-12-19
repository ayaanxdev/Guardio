import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Loader2,
  Mic,
  Pill,
  ShieldAlert,
  Square,
  Upload,
  Volume2,
} from "lucide-react";
import { guardioApi } from "../api";
import type { VoiceCapturePhase } from "../hooks/useVoiceCapture";
import { renderFormattedText } from "../utils/formatText";

const FALLBACK_MEDICAL_DISCLAIMER =
  "Please confirm exact dosage with your doctor before taking any medicine.";

export const DEFAULT_MED_QUESTION = "Yeh goli kab leni hai?";

async function compressImageForUpload(
  file: File,
  maxDim = 1024,
  quality = 0.8
): Promise<File> {
  if (typeof document === "undefined" || !file.type.startsWith("image/")) {
    return file;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });

    const { naturalWidth, naturalHeight } = img;
    if (!naturalWidth || !naturalHeight) return file;

    const scale = Math.min(1, maxDim / Math.max(naturalWidth, naturalHeight));
    const targetW = Math.max(1, Math.round(naturalWidth * scale));
    const targetH = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.drawImage(img, 0, 0, targetW, targetH);
    const compressedBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (!compressedBlob) return file;

    const baseName = file.name.replace(/\.[^.]+$/, "") || "medicine";
    return new File([compressedBlob], `${baseName}.jpg`, {
      type: "image/jpeg",
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface MedicineScanCardProps {
  largeText: boolean;
  question: string;
  onChangeQuestion: (value: string) => void;
  speakingId: string | null;
  voiceEnabled: boolean;
  onSpeak: (text: string, itemId: string, force?: boolean) => Promise<void>;
  onStopSpeaking: () => void;
  onUnlockAudio: () => void;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  micTarget: "chat" | "vision" | null;
  micPhase: VoiceCapturePhase;
  onToggleVisionMic: () => void;
  resetEpoch?: number;
}

export function MedicineScanCard({
  largeText,
  question,
  onChangeQuestion,
  speakingId,
  voiceEnabled,
  onSpeak,
  onStopSpeaking,
  onUnlockAudio,
  onRefreshAll,
  micTarget,
  micPhase,
  onToggleVisionMic,
  resetEpoch = 0,
}: MedicineScanCardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanAnswer, setScanAnswer] = useState<string | null>(null);
  const [detectedDosages, setDetectedDosages] = useState<string[]>([]);
  const [medicalDisclaimer, setMedicalDisclaimer] = useState<string | null>(
    null
  );
  const [scanError, setScanError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  useEffect(() => {
    if (resetEpoch === 0) return;
    setSelectedFile(null);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    setScanAnswer(null);
    setDetectedDosages([]);
    setMedicalDisclaimer(null);
    setScanError(null);
  }, [resetEpoch]);

  const handleFileChange = (file: File | null) => {
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setScanAnswer(null);
    setDetectedDosages([]);
    setMedicalDisclaimer(null);
    setScanError(null);
  };

  const handleScanMedicine = async () => {
    if (!selectedFile || scanning) return;
    onUnlockAudio();
    setScanning(true);
    setScanError(null);
    try {
      const optimizedFile = await compressImageForUpload(selectedFile, 1024, 0.8);
      const res = await guardioApi.scanMedicineStrip(
        optimizedFile,
        question.trim() || DEFAULT_MED_QUESTION,
        true
      );
      setScanAnswer(res.answer);
      setDetectedDosages(res.detected_dosages ?? []);
      setMedicalDisclaimer(
        res.medical_disclaimer?.trim() || FALLBACK_MEDICAL_DISCLAIMER
      );
      await onRefreshAll(true);
      if (voiceEnabled) {
        void onSpeak(res.answer, "vision");
      }
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : "Dawai ki photo padhne mein dikkat aayi."
      );
    } finally {
      setScanning(false);
    }
  };

  const visionTextClass = largeText
    ? "text-xl leading-relaxed transition-[font-size,line-height] duration-200 ease-out sm:text-2xl"
    : "text-lg leading-relaxed transition-[font-size,line-height] duration-200 ease-out";

  return (
    <section className="guardio-card flex flex-col justify-between rounded-3xl border-t-4 border-t-amber-600/80 p-6 sm:p-8 lg:col-span-5">
      <div className="space-y-5">
        <div className="flex items-center gap-3.5 border-b border-[#EFEAE0] pb-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-amber-200/90 bg-amber-50 text-amber-800 shadow-sm">
            <Pill className="h-6 w-6" />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold tracking-[-0.015em] text-[#1C1917]">
              Dawai Strip Helper
            </h2>
            <p className="text-sm text-[#6B655E]">
              Photo dikhayein, aasan bhasha mein jaanein
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex min-h-[120px] w-full flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed border-[#D6CFC5] bg-[#FAF8F4] p-5 text-center transition hover:border-[#2D6A4F] hover:bg-[#EBF3EF]/40 focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.99]"
        >
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="Medicine strip preview"
              className="max-h-40 rounded-xl object-contain shadow-sm"
            />
          ) : (
            <>
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#E5E0D8] bg-white text-[#1C1917] shadow-sm">
                <Camera className="h-6 w-6" />
              </div>
              <span className="text-base font-semibold text-[#1C1917]">
                Dawai ki photo chunein
              </span>
              <span className="text-xs text-[#6B655E]">
                JPEG, PNG ya WebP (max 5 MB)
              </span>
            </>
          )}
        </button>

        <div className="space-y-1.5">
          <label
            htmlFor="amma-med-q"
            className="block text-sm font-semibold text-[#57524B]"
          >
            Aapka sawaal (Hinglish mein)
          </label>
          <div className="flex items-center gap-2">
            <input
              id="amma-med-q"
              type="text"
              value={question}
              onChange={(e) => onChangeQuestion(e.target.value)}
              className={`min-h-[48px] flex-1 rounded-2xl border border-[#E5E0D8] bg-[#FAF8F4] px-4 text-[#1C1917] transition-[font-size,border-color,background-color] duration-200 focus:border-[#1B4D3E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/20 ${
                largeText ? "text-lg" : "text-base"
              }`}
            />
            <button
              type="button"
              disabled={
                micPhase === "transcribing" ||
                (micPhase === "listening" && micTarget !== "vision")
              }
              onClick={onToggleVisionMic}
              className={`inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-bold shadow-sm transition-all duration-150 focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] disabled:opacity-60 ${
                micPhase === "listening" && micTarget === "vision"
                  ? "animate-mic-pulse bg-red-600 text-white ring-2 ring-red-400/60 hover:bg-red-700"
                  : "border border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E] hover:bg-[#DCECE4]"
              }`}
              title="Boliye dawai ke baare mein sawaal"
            >
              {micPhase === "transcribing" && micTarget === "vision" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : micPhase === "listening" && micTarget === "vision" ? (
                <>
                  <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
                  <Square className="h-4 w-4 fill-current" />
                </>
              ) : (
                <Mic className="h-4 w-4" />
              )}
              <span>
                {micPhase === "listening" && micTarget === "vision"
                  ? "Send"
                  : "Boliye"}
              </span>
            </button>
          </div>
        </div>

        <button
          type="button"
          disabled={!selectedFile || scanning}
          onClick={() => void handleScanMedicine()}
          className="inline-flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#1C1917] px-5 py-3 text-base font-bold text-white shadow-[0_4px_0_0_rgba(12,10,9,0.85)] transition-all duration-150 hover:bg-stone-800 focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
        >
          <Upload className="h-5 w-5" />
          {scanning ? "Dawai padh raha hoon..." : "Dawai Padhein"}
        </button>

        {scanError && (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-3.5 text-sm font-medium text-red-700">
            {scanError}
          </div>
        )}

        {scanAnswer && (
          <div className="space-y-3 rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF]/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wider text-[#1B4D3E]">
                Guardio Vision Jawaab
              </div>
              <button
                type="button"
                onClick={() => {
                  if (speakingId === "vision") {
                    onStopSpeaking();
                  } else {
                    void onSpeak(scanAnswer, "vision", true);
                  }
                }}
                className={`inline-flex min-h-[48px] items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] ${
                  speakingId === "vision"
                    ? "border-[#1B4D3E] bg-[#1B4D3E] text-white shadow-sm ring-2 ring-[#C5DDD1]"
                    : "border-[#C5DDD1] bg-white text-[#1B4D3E] hover:bg-[#EBF3EF]"
                }`}
              >
                {speakingId === "vision" ? (
                  <>
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Stop
                  </>
                ) : (
                  <>
                    <Volume2 className="h-4 w-4" />
                    Suniye
                  </>
                )}
              </button>
            </div>

            {detectedDosages.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#1B4D3E]">
                  Detected Dosages
                </div>
                <div className="flex flex-wrap gap-2">
                  {detectedDosages.map((dosage) => (
                    <span
                      key={dosage}
                      className="inline-flex items-center gap-1.5 rounded-full border-2 border-[#1B4D3E] bg-[#FFFDF9] px-3.5 py-1 font-mono text-sm font-bold tabular-nums text-[#1B4D3E] shadow-sm"
                    >
                      <Pill className="h-3.5 w-3.5 shrink-0" />
                      {dosage}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <p className={`tabular-nums text-[#1C1917] ${visionTextClass}`}>
              {renderFormattedText(scanAnswer)}
            </p>

            {/* Calm Medical Verification Notice */}
            <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-[#FDF8F1] p-3 text-amber-950">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              <p className={largeText ? "text-base leading-snug font-medium" : "text-xs leading-relaxed font-medium"}>
                {medicalDisclaimer || FALLBACK_MEDICAL_DISCLAIMER}
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
