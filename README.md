# GradeSnap

> **Snap the worksheet. Grade it on the device. Tell every parent, in their language.**

[![Hackathon](https://img.shields.io/badge/%23BuildHybridAI-2026-4285F4)](https://firebasehybridaihackathon.devpost.com)
[![Firebase AI Logic](https://img.shields.io/badge/Firebase_AI_Logic-Hybrid_Inference-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/docs/ai-logic)
![Android](https://img.shields.io/badge/Android-Kotlin_%2B_Compose-3DDC84?logo=android&logoColor=white)
![Web](https://img.shields.io/badge/Web-React_%2B_TypeScript-61DAFB?logo=react&logoColor=black)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue)](LICENSE)

GradeSnap is a teacher's assistant that runs on **Android and the web** from one Firebase project. A teacher photographs handwritten worksheets, **Gemini Nano** reads them on the device when it can, and **cloud Gemini** takes over for what a small model cannot do.

**Live web app:** https://gradesnap-5a26a.web.app (choose *Try a sample class, no sign-up*)

<!-- When the video is public, add here:
## Demo video
[![Watch the demo](https://img.youtube.com/vi/VIDEO_ID/maxresdefault.jpg)](https://youtu.be/VIDEO_ID)
-->

## Screenshots

| Overview | Grade | Parent report | Class summary |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/overview.png" width="200" alt="Class overview"> | <img src="docs/screenshots/grade.png" width="200" alt="Grade papers"> | <img src="docs/screenshots/parent-report.png" width="200" alt="Parent report in Arabic"> | <img src="docs/screenshots/class-summary.png" width="200" alt="Class summary"> |

All students shown are fictional.

## The problem

Grading a class set of handwritten sheets takes a teacher's evening. Parents then see a number, not what their child got wrong or how to help, often in a language that is not theirs. Most AI graders need a connection and a paid cloud call for every page.

## What it does

1. **Snap or pick** one page or many.
2. **Read on-device** with Gemini Nano, or in the cloud. Each result is labelled with the engine that produced it.
3. **Score in code** against the teacher's answer key (short answer, multiple choice, rating, open).
4. **Review and save**: students are matched by the name on the page.
5. **Report to parents**: written in their language, read aloud, shared as a link.
6. **Guide the teacher**: class progress, skills, who needs help, what to reteach.

## How hybrid inference works

```mermaid
flowchart LR
    A[Worksheet photo] --> B{Gemini Nano available<br/>and page is simple?}
    B -- yes --> C[Gemini Nano<br/>on-device read]
    B -- no --> D[Cloud Gemini read]
    C -- weak or unclear read --> D
    C --> E[Score in app code]
    D --> E
    E --> F[(Cloud Firestore)]
    F --> G[Android app]
    F --> H[Web app]
    F --> I[Cloud Gemini<br/>report, translation, voice, summary]
    I --> J[Parent share link]
```

| Task | Runs | Why |
|---|---|---|
| Read a simple worksheet | `PREFER_ON_DEVICE` | Frequent, free, and the photo stays on the device |
| Re-read an unclear page | Cloud | A second, stronger look when Nano is unsure |
| Open answers and essays | Cloud | Needs judgement, not just reading |
| Scores and student matching | App code | No model arithmetic |
| Parent report, translation, voice note, class summary | `ONLY_IN_CLOUD` | Long output, many languages, audio |

**Privacy:** when a page is graded on-device the photo never leaves it. In cloud mode the photo is sent to Gemini for that request; GradeSnap does not store worksheet photos.

## Firebase services used

| Service | Used for |
|---|---|
| **AI Logic** (hybrid SDK) | On-device and cloud inference on Android and web |
| **Authentication** | Google, email, and anonymous sample class |
| **Cloud Firestore** + security rules | Classes, results, reports, shared report links |
| **Remote Config** | Swap the cloud and voice models without an app release |
| **App Check** | Debug provider in development, Play Integrity in Android release builds |
| **Hosting** | Web app and parent report pages |

## Features (Android and web)

- Batch grading with per-page progress
- Auto / Cloud engine switch
- Editable answer key with four question types
- Essay mode with an optional rubric
- Student profiles: progress, skills, history, practice next
- Parent report with voice note and share link
- Class summary
- Printable worksheet

## Project structure

```
android/    Kotlin + Jetpack Compose app
web/        React + Vite + TypeScript app
shared/     Prompts, JSON schemas, fictional sample class, worksheet template
firebase/   Firestore rules and Remote Config template
```

## Run it yourself

**Requirements:** Node 18+, Android Studio, and your own Firebase project with AI Logic (Gemini Developer API), Authentication, Firestore, Remote Config and App Check.

**Web**

```bash
cd web
cp .env.example .env.local   # add your Firebase web config
npm install
npm run dev
```

**Android**

1. Put your `google-services.json` in `android/app/` (it is gitignored).
2. Open `android/` in Android Studio and run it.
3. Register the App Check debug token printed in Logcat.

**On-device model**

- **Android:** a phone supported by the ML Kit Prompt API. Tested on a Samsung Galaxy S25 Ultra with the AICore Developer Preview enabled.
- **Web:** Chrome with the built-in Gemini Nano (Prompt API) available.
- **Anything else:** GradeSnap uses the cloud.

## Limitations

- On-device reading takes one image per request and is best on short, clearly written answers. Always review before saving.
- The Gemini free tier allows only a few cloud requests per minute and per day; large batches may need a retry.
- Handwriting accuracy has not been benchmarked.

## Next

- Download the on-device model automatically on first launch
- Server prompt templates, so prompts live outside the app
- Performance monitoring of on-device versus cloud latency

## License

Apache-2.0. See [LICENSE](LICENSE).
