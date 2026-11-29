# GradeSnap

> **Snap handwritten worksheets. Grade them on-device for $0. Send every parent a report and voice note in their own language.**

[![Hackathon](https://img.shields.io/badge/%23BuildHybridAI-2026-4285F4)](https://firebasehybridaihackathon.devpost.com)
[![Firebase AI Logic](https://img.shields.io/badge/Firebase_AI_Logic-Hybrid_Inference-FFCA28)](https://firebase.google.com/docs/ai-logic)
![Android](https://img.shields.io/badge/Android-Kotlin_%2B_Compose-3DDC84)
![Web](https://img.shields.io/badge/Web-React_%2B_TypeScript-61DAFB)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue)](LICENSE)

**GradeSnap** is a grading and parent-report app for K-12 teachers on **Android and the web**, built for **#BuildHybridAI 2026**. Gemini Nano reads handwritten worksheets on the device when it can, app code computes every score, and **Firebase AI Logic** uses Cloud Gemini when it cannot.

### Live app — Try it in 60 seconds (no sign-up, no Nano hardware required)

**Live web app:** https://gradesnap-5a26a.web.app

1. Open the link and click **Try a sample class, no sign-up** (preloaded with 10 fictional Grade 5 students and an answer key).
2. Open **Grade** and load the built-in sample worksheets (runs on Chrome Gemini Nano if available, or Cloud Gemini automatically).
3. Click any graded sheet to inspect the **original worksheet photo alongside per-question marks**, and click a mark to override it.
4. Open **Reports**, select **Mateo Rivera** (`Spanish`) — press **Generate** for a parent report with every score verified in code, then click **Voice + link** to hear the spoken audio note and open the parent share page.
5. Open **Summary** to see exact mistake counts computed in code paired with a two-sentence reteach plan worded by the model.

## Demo video

[![Watch the GradeSnap demo](https://img.youtube.com/vi/OizARU1C6F0/maxresdefault.jpg)](https://youtu.be/OizARU1C6F0)

## Screenshots

| Overview | Grade papers | Parent report | Class summary |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/overview.png" width="200" alt="Class overview with Nano Ready badge"> | <img src="docs/screenshots/grade.png" width="200" alt="Worksheet and essay grading controls"> | <img src="docs/screenshots/parent-report.png" width="200" alt="Translated parent report with voice and share link"> | <img src="docs/screenshots/class-summary.png" width="200" alt="Class summary with common mistakes and reteach skills"> |

## The problem

Teachers spend evenings grading handwritten work by hand. Parents often get a bare score, sometimes in a language they cannot read. Uploading stacks of children's work to consumer chatbots is slow, hits usage limits and raises privacy concerns.

## What it does

1. **Capture worksheets** in batches from the camera, photo library or browser (printable template included).
2. **Read them on-device first** with Gemini Nano, with an engine badge (`On-device` or `Cloud`) and a timer on every run.
3. **Mark against a key the teacher approves**, typed or drafted by Cloud Gemini from a blank worksheet. Paragraphs go to **Essay mode**.
4. **Keep the teacher in charge**: compare each answer with the photo and flip any mark in one tap.
5. **Write parent reports** with a Cloud Gemini voice note and an unguessable share link.
6. **Plan tomorrow's lesson** from class mistakes counted in code.

## How it works

```mermaid
flowchart LR
    A["Worksheet Photo"] --> B{"Nano available &<br/>simple page?"}
    B -- "Yes (PREFER_ON_DEVICE)" --> C["Gemini Nano<br/>on-device transcription"]
    B -- "No / open items / >limit" --> D["Cloud Gemini<br/>flexible read"]
    C -- ">=2 unclear answers" --> D
    C --> E["App Code:<br/>deterministic scoring + roster match"]
    D --> E
    E --> F[("Cloud Firestore<br/>offline cache + live sync")]
    F --> G["Hybrid Parent Report & Summary<br/>(Nano first -> number check -> Cloud)"]
    G --> H["Cloud Gemini TTS Voice Note<br/>+ Parent Share Link"]
```

| Task | Where it runs | Why |
|---|---|---|
| Read a standard worksheet (up to 20 items on Android / 15 on Web) | `PREFER_ON_DEVICE` (Gemini Nano) | High-frequency (~60 pages/night), $0 inference cost, works in airplane mode, and worksheet photos stay on the device |
| Re-read an unclear worksheet (`>=2` blank or low-confidence items) | Automatic `ONLY_IN_CLOUD` escalation | Gives messy handwriting a stronger visual pass instead of failing silently |
| Open-ended questions and Essay mode | `ONLY_IN_CLOUD` | Requires rubric judgement and written feedback beyond short transcription |
| Draft an answer key from a blank worksheet | `ONLY_IN_CLOUD`, then teacher approval | One call per worksheet; every page is then marked against the same approved answers |
| Arithmetic scoring, fraction/choice normalization, student matching | **Deterministic app code** | Small models should never add points or guess math |
| Parent report (`English`, `Spanish`, `French`, `Arabic`, `Hindi` on Android; `English`, `Spanish` on Chrome) | `ONLY_ON_DEVICE` -> number-grounding check -> `ONLY_IN_CLOUD` fallback | Fast and free locally; if a language isn't supported locally or any score/question number is dropped, Cloud Gemini takes over |
| Class summary (`What to reteach`) | **Counted in code** + worded via `ONLY_ON_DEVICE` / `ONLY_IN_CLOUD` | Mistakes and struggling students are counted exactly in code; the model only words the two-sentence plan |
| Parent voice note (audio synthesis) | `ONLY_IN_CLOUD` (`ResponseModality.AUDIO`) | Multimodal TTS audio for parents who prefer listening in their own language |

**Measured on-device accuracy (honest benchmark):** Tested via `BenchActivity` on a **Samsung Galaxy S25 Ultra** across **9 synthetic test worksheet pages** (90 answers total): **~3 seconds per page**, **88/90 answers** transcribed accurately, **9/9 student names** matched, and **8/9 exact page scores** (1 scratched-out answer misread before teacher review).

**Privacy:** On-device grading keeps the photo on the phone or browser; only text results sync. A parent link shows only the child's first name, the note and its audio, behind a random token that cannot be listed.

## How Firebase is used

| Service | How GradeSnap uses it |
|---|---|
| **Firebase AI Logic (Hybrid SDK)** | `PREFER_ON_DEVICE`, `ONLY_ON_DEVICE`, and `ONLY_IN_CLOUD` across Android (`firebase-ai` + `firebase-ai-ondevice`) and Web (`firebase/ai`), including multimodal image input, JSON schemas, and `ResponseModality.AUDIO` TTS |
| **Firebase App Check** | Set up on both platforms for AI Logic and Firestore calls (debug provider for local and test builds; Play Integrity in Android release builds) |
| **Firebase Remote Config** | Changes the cloud model (`cloud_model`) and voice model (`tts_model`) on both platforms, without republishing |
| **Cloud Firestore** | Persistent local cache (`persistentLocalCache` on Web + offline persistence on Android) syncing classes, rosters, submissions, and non-listable `sharedReports` between phone and laptop |
| **Firebase Authentication** | Instant anonymous session for the 60-second sample class, plus Google and Email/Password sign-in sharing the same teacher class across Android and Web |
| **Firebase Hosting** | Serves the React web workspace, printable worksheet template, and public `?report=<token>` parent pages |

## Features

- One class shared live between Android and the web
- Batch queue with per-page status and one-tap retry
- Essay mode with an optional rubric
- Student dashboard with skill bars and quiz trends

## Project structure

```text
gradesnap/
├── android/     Kotlin + Jetpack Compose app (MainActivity, HybridGrader, Smart, Reports, Essay, AnswerKey, BenchActivity)
├── web/         React 19 + Vite + TypeScript app (App, GradeWorkspace, hybridAi, lib/smart, onboarding)
├── shared/      Shared prompt templates, JSON schemas, fictional sample class (10 students), printable worksheet
├── firebase/    Firestore security rules and Remote Config parameter template
└── docs/        Real app screenshots (fictional sample data)
```

## Run it yourself

**Requirements:** Node.js 18+, Android Studio (Ladybug+ / JDK 17), and a Firebase project with **AI Logic (Gemini Developer API)**, **Authentication** (Anonymous + Email/Google), **Cloud Firestore**, **Remote Config**, and **App Check** enabled.

### Web

```bash
cd web
cp .env.example .env.local   # fill in VITE_FIREBASE_* values from Firebase Console
npm install
npm run dev
```

Open `http://localhost:5173` and click **Try a sample class, no sign-up** — 10 sample worksheet images are bundled under `web/public/samples/`.

### Android

1. Download `google-services.json` from your Firebase project and place it at `android/app/google-services.json` (gitignored; see `android/app/google-services.json.example`).
2. Open `android/` in Android Studio and run the `app` configuration on an Android device (minSdk 26).
3. Copy the App Check debug token printed in Logcat and register it in **Firebase Console -> App Check -> Apps**.
4. **On-device Gemini Nano:** Supported devices (tested on **Samsung Galaxy S25 Ultra** with AICore Developer Preview) run grading and supported report languages locally; all other devices fall back to Cloud Gemini automatically.

## Limitations and Next

**Honest limitations today:**
- On-device grading processes one worksheet image per request (up to 20 questions on Android, 15 on Web) and works best on clear handwriting; heavily crossed-out tries can still misread and should be checked in the photo review view before saving.
- Chrome desktop's built-in multimodal Prompt API is slower on dense notebook-style pages (a 25-second timeout escalates stalled local reads to Cloud Gemini).
- Gemini free-tier cloud quotas cap requests per minute/day; large cloud batches retry automatically with backoff, and a brief pause may be needed between heavy runs.

**Next:**
- Benchmark and tune prompts on a larger corpus of real classroom camera photos across grade levels.
- Export term gradebooks to CSV/PDF for school administration records.

## License

Licensed under the **Apache License, Version 2.0**. See [LICENSE](LICENSE).
