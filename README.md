# Guardio — Quiet-by-Default Voice-First Elder-Care Companion

**Guardio** is a quiet-by-default, voice-first elder-care AI companion designed for Indian households. Instead of constant surveillance or complex mobile UIs, Guardio gives elderly parents (**Amma**) a warm **Hindi, Hinglish, and Indian English** voice experience across a Wear OS watch interface and a large-touch tablet view, while giving family caregivers (**Rahul**, **Priya**) **evidence-only Q&A**, **calm tiered escalations**, and **deterministic intra-family privacy controls**.

<!-- DEMO_GIF_PLACEHOLDER: Add demo GIF here once recorded, e.g. ![Guardio Demo](docs/assets/demo.gif) -->
> **Media Placeholder:** Demo GIF coming soon (`docs/assets/demo.gif`).

---

## Disclaimer (Non-Medical & Non-Emergency Service)

> **Important:** Guardio is a prototype software companion for family coordination and convenience. It is **not a medical device**, does **not** provide medical advice, diagnosis, or treatment, and is **not an emergency dispatch service**.
>
> - **Verify medications:** Always verify medicine names, timings, and dosages with a qualified doctor, pharmacist, or original prescription before taking or administering any medication—even when using the medicine-strip helper.
> - **Real emergencies:** Do **not** rely solely on Guardio during a fall, chest pain, breathing trouble, or other urgent situation. Call **`112`** (India's national emergency number) or your local emergency services immediately.

---

## Why Guardio? (Problem Statement)

1. **Elderly Typing & Literacy Barriers:** Typing long messages on small screens or navigating nested apps fails during moments of fatigue, confusion, or medical distress. Guardio is voice-first (`16kHz` WAV capture, multimodal STT, and neural Indian TTS in Hindi/Hinglish/English) with large `>=48px` touch targets and an `A / A+` accessibility mode.
2. **Hallucination Risk in Family Health Updates:** Caregivers asking *"How is Amma's BP today?"* cannot receive guessed or unverified AI summaries. Guardio's Family Q&A grounds answers strictly in SQLite-backed records and cites exact `[Record #id]` provenance—refusing plainly when no record exists.
3. **Granular Intra-Family Privacy:** Elderly parents often want one family member (e.g., Rahul) to see health updates while keeping specific topics private from another (e.g., Priya). Prompt-only privacy instructions are brittle and leak under rephrasing; Guardio enforces `ConsentRule` rules deterministically in Python/SQLite **before** any LLM prompt is ever built.

---

## System Architecture

<!-- ARCHITECTURE_DIAGRAM_PLACEHOLDER: Add exported architecture diagram image here once ready, e.g. ![Guardio Architecture](docs/assets/architecture.png) -->
> **Diagram Placeholder:** High-resolution architecture diagram image coming soon (`docs/assets/architecture.png`). Interactive Mermaid overview below:

```mermaid
flowchart TD
    subgraph UI["Client Surfaces (React + Vite + Tailwind)"]
        Watch["Watch Sim & /watch\n(Wear OS Voice Orb + 16kHz WAV)"]
        Tablet["Amma's Tablet\n(Voice Saathi + 1024px Dawai Strip Vision + A/A+)"]
        Family["Family Dashboard\n(Rahul / Priya · Privacy Shield · Evidence Q&A)"]
        EvalUI["Eval & Audit Panel\n(Live p50/p95 Telemetry + Suite Runner)"]
    end

    API["FastAPI Orchestrator\n(backend/main.py + APScheduler)"]

    subgraph Guard["Deterministic Python Safety & Privacy Layer"]
        SOS["SOS Keyword Fast-Path\n(<200 ms Hinglish/Hindi/English regex -> trigger_sos)"]
        CG["ConsentGuard\n(SQLite ConsentRule -> zero-leak filter + AuditLog)"]
        Esc["Caregiver Escalation State Machine\n(checking_parent -> Rahul -> Priya -> failsafe_notify_all)"]
    end

    subgraph Brain["Tiered Dual-Brain Router & Neural Audio"]
        Gemini["gemini-3.5-flash-lite\n(Multimodal WAV STT, Voice Turns, 1024px Medicine Vision)"]
        Nemotron["NVIDIA Nemotron 3 Ultra 550B\n(Grounded Family Q&A, Incident Judge, Deep Fallback)"]
        TTS["edge-tts Neural Indian Voices\n(hi-IN-SwaraNeural / en-IN-NeerjaExpressiveNeural + 128-item LRU)"]
    end

    subgraph Store["SQLite + Verification"]
        DB[("SQLite (guardio.db)\nMemory · Reminder · ConsentRule · AuditLog\nEscalation · WatchTurn · TelemetryEvent")]
        EvalScript["eval_guardio.py\n(Suites A, B, C -> eval_report.json)"]
    end

    Watch --> API
    Tablet --> API
    Family --> API
    EvalUI --> API

    API --> SOS
    API --> CG
    SOS --> Esc
    CG --> DB
    Esc --> DB

    API --> Gemini
    Gemini -->|Fallback / Deep Q&A| Nemotron
    API --> TTS
    API --> DB
    EvalScript --> CG
    EvalScript --> SOS
    EvalScript --> EvalUI
```

---

## Core Engineering Decisions & Optimizations

### 1. Custom Python Orchestration over Heavy Agent Frameworks
Rather than delegating safety or access control to LangChain/CrewAI agent graphs, Guardio uses **focused, deterministic Python modules**:
- **`backend/consent_guard.py` (`ConsentGuard`)**: Evaluates `ConsentRule` rows in SQLite (`forbid` rules with case-insensitive matching and `*`/`all` wildcards) and writes an immutable `AuditLog` entry **before** any record leaves the database. On a block, `ConsentGuard` returns `{"status": "private", "records": []}`—zero private records ever enter an LLM context window.
- **Deterministic SOS Fast-Path (`_is_sos_emergency` in `backend/main.py`)**: Multilingual distress phrases in Romanized Hinglish, Devanagari Hindi, and English (with negation filtering for phrases like *"no pain"* or *"dard nahi hai"*) trigger `trigger_sos` directly in Python without waiting for an LLM round-trip.

### 2. Measured Latency & Reliability Optimizations
- **Server-Side Multimodal STT (Eliminating ~200 MB Browser Cold Starts):** Replaced heavy in-browser Whisper WebGPU/WASM model downloads with compact `16kHz` PCM16 WAV capture (`encodePcm16Wav`) sent to `POST /api/voice/transcribe`, transcribed by `gemini-3.5-flash-lite` via `input_audio`—requiring **zero native audio DLLs** (`faster-whisper`, `av`, `pydub` are not used).
- **Thinking-Token Suppression & Tight Token Budgets:** Fast voice turns, STT, and evidence Q&A suppress hidden reasoning chains (`reasoning_effort="minimal"` on Gemini; `extra_body={"chat_template_kwargs": {"enable_thinking": False}}` on NVIDIA fast calls) with explicit token caps (`VOICE_MAX_TOKENS = 110`, `STT_MAX_TOKENS = 120`, `QA_MAX_TOKENS = 180`).
- **Client-Side `1024px` JPEG Compression for Vision:** `AmmaTabletView` downscales camera/strip photos to max `1024px` (`image/jpeg`, `0.8` quality) on a canvas before posting to `/api/parent/medicine-scan`, avoiding multi-megabyte upload stalls on high-MP phone cameras.
- **In-Memory Neural TTS + Startup Cache Pre-Warm:** `edge-tts` streams `hi-IN-SwaraNeural` and `en-IN-NeerjaExpressiveNeural` MP3 audio purely in memory backed by a 128-entry LRU cache and startup pre-warming for common check-in and SOS phrases.

---

## Verified Benchmark & Test Metrics

All checks below run against isolated in-memory SQLite (leaving demo state untouched):

| Verification Suite | Result | Scope & Measured Latency |
| --- | --- | --- |
| `eval_guardio.py` (Offline Deterministic) | **17 / 17 PASS (100.0%)** | Completed in **232.06 ms** (`backend/eval_report.json`) |
| ↳ Suite A · ConsentGuard Matrix | **8 / 8 PASS** | Topic/person isolation, wildcards (`*`), voice toggle, re-allow |
| ↳ Suite B · SOS Fast-Path & Triggers | **6 / 6 PASS** | Hinglish (`10.0 ms`), Hindi (`6.3 ms`), English (`5.5 ms`) SOS triggers; 0 false positives on negated phrases |
| ↳ Suite C · Citation & Grounding | **3 / 3 PASS** | `[Record #id]` verification, zero-leak refusal, zero fabricated citations |
| `pytest` Core Regression Tests | **19 / 19 PASS** | `test_consent.py`, `test_voice_and_language.py`, `test_llm_router.py` (`3.76s`) |
| Frontend Production Build | **PASS** | `tsc -b && vite build` |

---

## Project Structure

```text
Guardio/
├── backend/
│   ├── main.py              # FastAPI endpoints, SOS fast-path, edge-tts LRU cache, telemetry
│   ├── consent_guard.py     # Deterministic ConsentRule evaluation + AuditLog persistence
│   ├── llm_router.py        # Tiered Gemini + NVIDIA Nemotron router, language lock, STT & Vision
│   ├── models.py            # SQLModel schema (Memory, Reminder, ConsentRule, AuditLog, Escalation, WatchTurn, TelemetryEvent)
│   ├── scheduler.py         # APScheduler background escalation & wake-window reminder sweeps
│   ├── eval_guardio.py      # Offline/live evaluation runner -> eval_report.json
│   └── tests/               # Pytest unit & integration suites
└── frontend/
    └── src/
        ├── App.tsx                       # Workspace router (/ and /watch), 3s live polling, demo reset
        ├── components/TopNav.tsx         # Responsive workspace switcher, Watch Sim trigger, Reset Demo
        ├── components/FamilyDashboard.tsx# Calm/alert status hero, Privacy Shield, Evidence Q&A, Live Watch Transcript
        ├── components/AmmaTabletView.tsx # Voice-first Hinglish Saathi, A/A+ toggle, Dawai Strip Helper
        ├── components/WearOsWatchFace.tsx# Circular Wear OS watch face + Voice Orb + /watch mode
        └── components/EvalAuditView.tsx  # Live SQLite p50/p95 telemetry, ConsentGuard audit stats, Suite Runner
```

---

## Zero-Key Demo Mode

Recruiters and reviewers can try Guardio immediately with **no paid API keys**:

1. Copy `backend/.env.example` to `backend/.env`, leave `GEMINI_API_KEY` and `NVIDIA_API_KEY` blank, and keep `DEMO_MODE=true`.
2. Start the backend and frontend using the Quickstart commands below.
3. The top navigation bar displays **`Demo Mode · No API Keys`**, and Guardio runs deterministic local responders for typed chat, one-tap demo chips, ConsentGuard privacy rules, evidence-only Family Q&A (with strict `[Record #id]` citations), sample medicine-strip scans, and the South-Indian multilingual SOS fast-path.

> **Note:** Live microphone transcription (`POST /api/voice/transcribe`) requires `GEMINI_API_KEY`. In Zero-Key Demo Mode, please type or use the one-tap demo chips—Guardio never fabricates fake voice transcripts.

---

## Quickstart & Verification

### 1. Environment Configuration
Copy `backend/.env.example` to `backend/.env` and fill in your API keys (`GEMINI_API_KEY` and/or `NVIDIA_API_KEY`) and `DEVICE_API_KEY`.

### 2. Backend & Frontend Setup

#### Windows PowerShell
```powershell
# Terminal 1 — Backend
cd backend
Copy-Item .env.example .env   # then add your API keys
uv sync                       # or: python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt
uv run python -m uvicorn main:app --reload --port 8000

# Terminal 2 — Frontend
cd frontend
npm install
npm run dev
```

#### macOS / Linux
```bash
# Terminal 1 — Backend
cd backend
cp .env.example .env          # then add your API keys
uv sync                       # or: python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt
uv run python -m uvicorn main:app --reload --port 8000

# Terminal 2 — Frontend
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` (or `http://localhost:5173/watch` for standalone Wear OS mode).

### 3. Automated Evals, Tests & Production Build

#### Windows PowerShell
```powershell
# Refresh backend/eval_report.json (23 deterministic checks)
cd backend
uv run python eval_guardio.py

# Run pytest regression suite
uv run python -m pytest

# Verify TypeScript + Vite production bundle
cd ..\frontend
npm run build
```

#### macOS / Linux
```bash
# Refresh backend/eval_report.json (23 deterministic checks)
cd backend
uv run python eval_guardio.py

# Run pytest regression suite
uv run python -m pytest

# Verify TypeScript + Vite production bundle
cd ../frontend
npm run build
```
