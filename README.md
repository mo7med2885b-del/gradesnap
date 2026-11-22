# GradeSnap

**GradeSnap** is a multi-platform (**Android + Web**) hybrid AI app built with the **Firebase AI Logic Hybrid Inference SDK** for the **#BuildHybridAI 2026 Hackathon**.

Teachers snap students' handwritten worksheets on an Android phone. **Gemini Nano 4** grades each page **on-device** (free, offline, private — worksheet photos never leave the phone). When online, **Cloud Firestore** syncs text results to the Web dashboard, where **Cloud Gemini** writes a per-child parent report translated into the parent's language with a **TTS voice note** and a shareable link.

## Architecture
- `android/` — Kotlin + Jetpack Compose + CameraX + Firebase AI Logic (`PREFER_ON_DEVICE` via Gemini Nano 4 / AICore, automatic cloud fallback). Tested on **Samsung Galaxy S25 Ultra**.
- `web/` — React + Vite + TypeScript + Firebase JS SDK (`firebase/ai` hybrid: `PREFER_ON_DEVICE` for photo grading, `ONLY_IN_CLOUD` for parent reports, translation, TTS, and class summaries).
- `shared/` — Shared prompts, JSON schemas, sample fictional class data, and printable worksheet template used by both platforms.
- `firebase/` — Firestore security rules, Storage rules (TTS audio only — never student photos), Remote Config template, and Hosting config.

## Hybrid Inference Design
| Task | Mode | Why |
|---|---|---|
| Grade one worksheet photo | `PREFER_ON_DEVICE` | High frequency, private student work, short structured JSON (≤256 tokens) — runs on Gemini Nano 4 at $0 / 0 MB; falls back to Cloud Gemini on non-Nano devices |
| Score calculation & name match | Deterministic local code | Zero arithmetic hallucination |
| Curriculum mapping, parent report, translation, TTS voice note, class summary | `ONLY_IN_CLOUD` | Long context, multilingual accuracy, and audio synthesis |

## Setup (Local)
1. Copy `web/.env.example` → `web/.env.local` and fill in your Firebase Web config (and optional App Check debug token).
2. Place your Firebase Android `google-services.json` into `android/app/google-services.json` (gitignored).
3. **Web:** `cd web && npm install && npm run dev`
4. **Android:** Open `android/` in Android Studio and run on a Galaxy S25 Ultra (or any Android API 26+ device for cloud fallback).

## License
Apache-2.0 — see [LICENSE](LICENSE).
