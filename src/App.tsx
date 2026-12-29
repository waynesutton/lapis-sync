import { lazy, Suspense } from "react";
import { Link, Navigate, Route, Routes, useMatch } from "react-router-dom";
import { Authenticated, AuthLoading, Unauthenticated, useConvexAuth, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../convex/_generated/api";
import { Layout } from "./components/Layout";
import { Skeleton } from "./components/ui";
import { Landing } from "./pages/Landing";
import { SignIn } from "./pages/SignIn";
import { Connect } from "./pages/Connect";
import { Overview } from "./pages/Overview";
import { Chats } from "./pages/Chats";
import { ChatDetail } from "./pages/ChatDetail";
import { Files } from "./pages/Files";
import { DevicePage } from "./pages/Device";
import { Tasks } from "./pages/Tasks";
import { Send } from "./pages/Send";
import { Connectors } from "./pages/Connectors";
import { Devices } from "./pages/Devices";
import { SyncLog } from "./pages/SyncLog";
import { Settings } from "./pages/Settings";
import { Guide } from "./pages/Guide";
import { Weekly } from "./pages/Weekly";

const Docs = lazy(() => import("./pages/Docs"));

export function App() {
  // Public guides stay readable while the private session is loading.
  if (useMatch("/docs/*")) {
    return <Suspense fallback={<Skeleton lines={3} />}><Docs action={<AccountLink />} /></Suspense>;
  }
  return (
    <>
      <AuthLoading>
        <div className="auth-wrap">
          <div className="auth-card">
            <Skeleton lines={3} />
          </div>
        </div>
      </AuthLoading>
      <Unauthenticated>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/signin" element={<SignIn />} />
          {/* Keeps ?request= in the address bar so sign-in returns to it. */}
          <Route path="/connect" element={<SignIn />} />
          <Route path="/signup" element={<Navigate to="/signin" replace />} />
          {/* Private links still go straight to sign-in. */}
          <Route path="*" element={<Navigate to="/signin" replace />} />
        </Routes>
      </Unauthenticated>
      <Authenticated>
        <OwnerGate />
      </Authenticated>
    </>
  );
}

function AccountLink() {
  const { isAuthenticated } = useConvexAuth();
  return (
    <Link className="doc-login" to={isAuthenticated ? "/" : "/signin"}>
      {isAuthenticated ? "Dashboard" : "Log in"}
    </Link>
  );
}

/** Signed in is not enough: the account must still be on ALLOWED_EMAILS. */
function OwnerGate() {
  const me = useQuery(api.access.me);
  const { signOut } = useAuthActions();
  if (me === undefined) {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <Skeleton lines={3} />
        </div>
      </div>
    );
  }
  if (me === null) {
    return (
      <div className="auth-wrap">
        <div className="auth-card stack">
          <h1>No access</h1>
          <p className="muted">This account is not on this deployment's allowlist. Ask the owner to add it to ALLOWED_EMAILS.</p>
          <button className="btn primary" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>
    );
  }
  return (
    <Routes>
      <Route path="connect" element={<Connect email={me.email} />} />
      <Route element={<Layout email={me.email} />}>
        <Route index element={<Overview />} />
        <Route path="chats" element={<Chats />} />
        <Route path="chats/:id" element={<ChatDetail />} />
        <Route path="files" element={<Files />} />
        <Route path="weekly" element={<Weekly />} />
        <Route path="device" element={<DevicePage />} />
        <Route path="tasks" element={<Tasks />} />
        <Route path="send" element={<Send />} />
        <Route path="connectors" element={<Connectors />} />
        <Route path="devices" element={<Devices />} />
        <Route path="sync-log" element={<SyncLog />} />
        <Route path="settings" element={<Settings />} />
        <Route path="guide" element={<Guide />} />
        <Route path="signin" element={<Navigate to="/" replace />} />
        <Route path="signup" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

function NotFound() {
  return (
    <div className="panel empty">
      <h3>Page not found</h3>
      <a href="/">Back to overview</a>
    </div>
  );
}
