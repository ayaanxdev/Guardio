# Guardio Agent Guidelines

## Engineering Principles

1. **Think Before Coding**
   - State assumptions explicitly before editing code.
   - Surface tradeoffs and ambiguities rather than guessing silently.
   - Ask for clarification when requirements conflict or leave critical behavior underspecified.

2. **Simplicity First**
   - Write the minimum clean code that solves the problem.
   - Avoid speculative abstractions, premature generalizations, or unused configuration layers.
   - Reuse existing repo helpers, patterns, and client libraries.

3. **Surgical Changes**
   - Touch only the files and symbols needed for the current task.
   - Match the surrounding codebase's style, typing, and conventions.
   - Clean up only unused imports/helpers orphaned by your own edits—do not refactor unrelated code.

4. **Goal-Driven Execution**
   - Define verifiable checks (`py_compile`, `pytest`, `npm run build`) before finalizing.
   - Run checks after edits and iterate until all applicable checks pass cleanly.

## Guardio-Specific Repository Rules

- **Never edit `backend/.env`**: Keep environment files and secrets untouched.
- **Never start dev servers inside agent shells**: Do not run `uvicorn` or `npm run dev` in agent terminal commands (the user runs them externally).
- **Never import native audio DLLs**: Do NOT import `faster-whisper`, `av`, or `pydub`. Browser audio capture and transcription use the local Web Worker (`frontend/src/workers/whisperWorker.ts`) and backend TTS uses `edge-tts` in memory.
- **Keep `ConsentGuard` deterministic in Python**: Enforce all privacy/consent rules in `backend/consent_guard.py` before any LLM prompt or context receives restricted health, mood, or reminder records.
- **No new dependencies without explicit approval**: Use existing installed packages (`openai`, `edge-tts`, `sqlmodel`, `fastapi`, `@huggingface/transformers`, `lucide-react`, etc.).
