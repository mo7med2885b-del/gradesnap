import { initializeApp, type FirebaseApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInAnonymously, type Auth } from "firebase/auth";
import {
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";
import {
  getRemoteConfig,
  fetchAndActivate,
  getString,
  getNumber,
  type RemoteConfig,
} from "firebase/remote-config";
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
} from "firebase/app-check";
import { getAI, GoogleAIBackend, type AI } from "firebase/ai";

export interface RuntimeConfig {
  gradingInferenceMode: string;
  cloudModel: string;
  ttsModel: string;
  dailyCloudGradingCap: number;
  lowConfidenceThreshold: string;
  reportMaxWords: number;
}

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  ai: AI;
  remoteConfig: RemoteConfig;
}

const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
  gradingInferenceMode: "PREFER_ON_DEVICE",
  cloudModel: "gemini-3.5-flash-lite",
  ttsModel: "gemini-3.8-flash-tts",
  dailyCloudGradingCap: 30,
  lowConfidenceThreshold: "medium",
  reportMaxWords: 120,
};

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const isFirebaseConfigured = Boolean(
  config.apiKey && config.projectId && config.appId
);

let cached: FirebaseServices | null = null;
let cachedRuntimeConfig: RuntimeConfig = DEFAULT_RUNTIME_CONFIG;

export function getFirebaseServices(): FirebaseServices {
  if (cached) return cached;
  if (!isFirebaseConfigured) {
    throw new Error(
      "Firebase is not configured. Copy web/.env.example to web/.env.local and add your Firebase Web config."
    );
  }

  // Enable App Check debug provider in local dev (never commit debug tokens)
  const debugToken = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN;
  if (debugToken) {
    (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN =
      debugToken === "true" ? true : debugToken;
  } else if (import.meta.env.DEV) {
    (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  }

  const app = initializeApp(config);

  const recaptchaKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY || "6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI";
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(recaptchaKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch {
    // Already initialized in HMR
  }

  const auth = getAuth(app);
  const db = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
  // Local testing only: `VITE_USE_EMULATORS=true npm run dev` talks to the Firebase Auth/Firestore emulators.
  if (import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === "true") {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const remoteConfig = getRemoteConfig(app);
  remoteConfig.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 10_000 : 300_000;
  remoteConfig.defaultConfig = {
    grading_inference_mode: DEFAULT_RUNTIME_CONFIG.gradingInferenceMode,
    cloud_model: DEFAULT_RUNTIME_CONFIG.cloudModel,
    tts_model: DEFAULT_RUNTIME_CONFIG.ttsModel,
    daily_cloud_grading_cap: DEFAULT_RUNTIME_CONFIG.dailyCloudGradingCap,
    low_confidence_threshold: DEFAULT_RUNTIME_CONFIG.lowConfidenceThreshold,
    report_max_words: DEFAULT_RUNTIME_CONFIG.reportMaxWords,
  };

  cached = { app, auth, db, ai, remoteConfig };
  return cached;
}

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  const { remoteConfig } = getFirebaseServices();
  try {
    await fetchAndActivate(remoteConfig);
  } catch {
    // Offline or not yet published: fall back cleanly to defaults
  }
  cachedRuntimeConfig = {
    gradingInferenceMode: getString(remoteConfig, "grading_inference_mode") || DEFAULT_RUNTIME_CONFIG.gradingInferenceMode,
    cloudModel: getString(remoteConfig, "cloud_model") || DEFAULT_RUNTIME_CONFIG.cloudModel,
    ttsModel: getString(remoteConfig, "tts_model") || DEFAULT_RUNTIME_CONFIG.ttsModel,
    dailyCloudGradingCap: getNumber(remoteConfig, "daily_cloud_grading_cap") || DEFAULT_RUNTIME_CONFIG.dailyCloudGradingCap,
    lowConfidenceThreshold: getString(remoteConfig, "low_confidence_threshold") || DEFAULT_RUNTIME_CONFIG.lowConfidenceThreshold,
    reportMaxWords: getNumber(remoteConfig, "report_max_words") || DEFAULT_RUNTIME_CONFIG.reportMaxWords,
  };
  return cachedRuntimeConfig;
}

// When the main cloud model is overloaded, calls temporarily use a backup model.
let modelOverride: { model: string; until: number } | null = null;
export function useBackupCloudModel(model: string, minutes = 5) {
  modelOverride = { model, until: Date.now() + minutes * 60_000 };
}

export function getCachedRuntimeConfig(): RuntimeConfig {
  if (modelOverride && Date.now() < modelOverride.until) return { ...cachedRuntimeConfig, cloudModel: modelOverride.model };
  return cachedRuntimeConfig;
}

export async function ensureGuestAuth(): Promise<string> {
  const { auth } = getFirebaseServices();
  if (auth.currentUser) return auth.currentUser.uid;
  const cred = await signInAnonymously(auth);
  return cred.user.uid;
}
