"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import {
  parseAuthMeResponse,
  type AuthUser,
} from "@/lib/public-api-contracts";
import { authHrefForTarget, authNextTargetFromPath, signupReferralCode } from "./authRedirect";
import {
  ACCOUNT_AUTHORITY_UNAVAILABLE,
  authNavLogoutPresentation,
  authNavMode,
} from "./auth-nav-state";

import {
  announceViewerAuthorityChange,
  invalidateViewerAuthority,
  VIEWER_AUTH_CHANGE_STORAGE_KEY,
  VIEWER_PROFILE_CHANGED_EVENT,
  VIEWER_SESSION_STARTED_EVENT,
} from "./viewer-auth";

// SPEC: top-bar auth state. Reads /api/v1/me on mount; shows the signed-in user
// (avatar + name + log out) when a session cookie is present, otherwise the
// Login / Join Free calls-to-action. INTENT: the header reflects real auth state
// instead of always inviting sign-up.

export function AuthNav() {
  return (
    <Suspense fallback={<AuthNavLoading />}>
      <AuthNavContent />
    </Suspense>
  );
}

function AuthNavContent() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [logoutState, setLogoutState] = useState<
    "idle" | "pending" | "error"
  >("idle");
  const confirmedIdentity = useRef<string | null | undefined>(undefined);
  const adoptNextIdentity = useRef(false);
  const [hash, setHash] = useState("");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? "";
  const authTarget = authNextTargetFromPath(pathname, search, hash);
  const referralCode = pathname === "/login" || pathname === "/signup" ? signupReferralCode(search) : undefined;
  const loginHref = authHrefForTarget("/login", authTarget, referralCode);
  const signupHref = authHrefForTarget("/signup", authTarget, referralCode);
  const mode = authNavMode(loadState, user !== null);
  const logoutPresentation = authNavLogoutPresentation(logoutState);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/me", { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Account authority unavailable");
        return response.json();
      })
      .then((payload) => {
        if (controller.signal.aborted) return;
        const nextUser = parseAuthMeResponse(payload).user;
        const identity = nextUser?.id ?? null;
        const adopt = adoptNextIdentity.current;
        adoptNextIdentity.current = false;
        if (!adopt && confirmedIdentity.current !== undefined && confirmedIdentity.current !== identity) {
          invalidateViewerAuthority();
          window.location.reload();
          return;
        }
        confirmedIdentity.current = identity;
        setUser(nextUser);
        setLoadState("ready");
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setUser(null);
        setLoadState("error");
      });
    return () => controller.abort();
  }, [loadAttempt]);

  useEffect(() => {
    function refreshIdentity() {
      setLoadAttempt((attempt) => attempt + 1);
    }
    function onVisible() {
      if (document.visibilityState === "visible") refreshIdentity();
    }
    function onStorage(event: StorageEvent) {
      if (event.key !== VIEWER_AUTH_CHANGE_STORAGE_KEY || event.storageArea !== window.localStorage) return;
      invalidateViewerAuthority();
      // A full reload drops every workspace's old private state and late response.
      window.location.reload();
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refreshIdentity);
    function onSessionStarted() {
      adoptNextIdentity.current = true;
      refreshIdentity();
    }
    window.addEventListener(VIEWER_PROFILE_CHANGED_EVENT, refreshIdentity);
    window.addEventListener(VIEWER_SESSION_STARTED_EVENT, onSessionStarted);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refreshIdentity);
      window.removeEventListener(VIEWER_PROFILE_CHANGED_EVENT, refreshIdentity);
      window.removeEventListener(VIEWER_SESSION_STARTED_EVENT, onSessionStarted);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    function syncHash() {
      setHash(window.location.hash);
    }

    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  async function logout() {
    if (logoutState === "pending") return;
    setLogoutState("pending");
    try {
      const response = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("Logout failed");
      announceViewerAuthorityChange();
      window.location.assign("/");
    } catch {
      setLogoutState("error");
    }
  }

  // Reserve space while resolving to avoid a Login→name layout flash.
  if (mode === "loading") return <AuthNavLoading />;

  if (mode === "authority_error") {
    return (
      <button
        className="inline-flex h-8 items-center gap-2 rounded-full border border-white/15 px-3 text-[12px] font-bold text-[rgb(170,170,170)] transition-colors hover:border-white/30 hover:text-white"
        onClick={() => {
          setLoadState("loading");
          setLoadAttempt((attempt) => attempt + 1);
        }}
        title="Retry account status"
        type="button"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        {ACCOUNT_AUTHORITY_UNAVAILABLE}
      </button>
    );
  }

  if (user) {
    const name = user.displayName ?? user.email.split("@")[0];
    return (
      <div className="flex items-center gap-2">
        <Link
          className="flex items-center gap-2 rounded-full bg-[rgb(36,36,36)] py-1 pl-1 pr-3 transition-colors hover:bg-[rgb(46,46,46)]"
          href="/profile"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[linear-gradient(0deg,#ff1cac,#fd5fc2_50%,#ff79d1)] text-[12px] font-black text-white">
            {name.slice(0, 1).toUpperCase()}
          </span>
          <span className="hidden max-w-[120px] truncate text-[12px] font-bold leading-4 text-white md:block">
            {name}
          </span>
        </Link>
        <button
          className="text-[12px] font-bold leading-4 text-[rgb(170,170,170)] transition-colors hover:text-white"
          disabled={logoutState === "pending"}
          onClick={logout}
          type="button"
        >
          {logoutPresentation.label}
        </button>
        {logoutPresentation.error ? (
          <span
            className="max-w-40 text-[11px] font-semibold text-red-300"
            role="alert"
          >
            {logoutPresentation.error}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <Link
        className="text-[12px] font-bold leading-4 text-white max-[380px]:hidden"
        href={loginHref}
      >
        Login
      </Link>
      <Link
        className="rounded-full bg-[linear-gradient(0deg,#ff1cac,#fd5fc2_50%,#ff79d1)] px-4 py-2 text-[12px] font-bold leading-4 text-white"
        href={signupHref}
      >
        Join Free
      </Link>
    </>
  );
}

function AuthNavLoading() {
  return <div aria-hidden className="h-8 w-28" />;
}
