import { useEffect, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { Loader2 } from "lucide-react";
import App from "./App";
import { getFirebaseServices, isFirebaseConfigured } from "./firebase";
import Onboarding from "./onboarding/Onboarding";
import { loadTeacherClass, type TeacherClass } from "./onboarding/teacherProfile";
import "./onboarding/onboarding.css";

type Gate =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "sample" }
  | { kind: "needs-setup"; user: User }
  | { kind: "ready"; data: TeacherClass };

/**
 * Decides what to show:
 * - shared parent-report links and unconfigured builds go straight to App
 * - signed out -> onboarding (Google / email / sample class)
 * - guest (anonymous) -> sample class
 * - signed in without a saved class -> onboarding from "About you"
 * - signed in with a class -> the app with the teacher's roster
 */
export default function Root() {
  const isSharedLink = new URLSearchParams(window.location.search).has("report");
  const [gate, setGate] = useState<Gate>({ kind: "loading" });

  useEffect(() => {
    if (isSharedLink || !isFirebaseConfigured) return;
    const { auth } = getFirebaseServices();
    return onAuthStateChanged(auth, async (user) => {
      if (!user) return setGate({ kind: "signed-out" });
      if (user.isAnonymous) return setGate({ kind: "sample" });
      setGate({ kind: "loading" });
      try {
        const data = await loadTeacherClass(user.uid);
        setGate(data ? { kind: "ready", data } : { kind: "needs-setup", user });
      } catch {
        // Offline with nothing cached yet: let the teacher set up (saved and synced later).
        setGate({ kind: "needs-setup", user });
      }
    });
  }, [isSharedLink]);

  if (isSharedLink || !isFirebaseConfigured) return <App />;

  const onSignOut = async () => {
    const { auth } = getFirebaseServices();
    await signOut(auth);
  };

  switch (gate.kind) {
    case "loading":
      return (
        <div className="ob-loading" role="status" aria-label="Loading">
          <Loader2 size={28} className="spin" />
        </div>
      );
    case "signed-out":
      return <Onboarding onFinished={(data) => setGate({ kind: "ready", data })} />;
    case "needs-setup":
      return <Onboarding user={gate.user} onFinished={(data) => setGate({ kind: "ready", data })} />;
    case "sample":
      return <App onSignOut={onSignOut} />;
    case "ready":
      return <App classData={gate.data} onSignOut={onSignOut} />;
  }
}
