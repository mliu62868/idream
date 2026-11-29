"use client";

import {
  FormEvent,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { REFERRAL_REWARD } from "@idream/shared/coins";
import { newPasswordProblem, PASSWORD_HINT } from "@/lib/password-policy";
import { parseViewerAuthorityResponse } from "@/lib/public-api-contracts";
import { authHrefForTarget, safeInternalAuthRedirect, signupReferralCode } from "./authRedirect";
import { AccountRecovery, RecoveryCodeCard } from "./AccountRecovery";
import { announceViewerAuthorityChange, VIEWER_SESSION_STARTED_EVENT } from "./viewer-auth";
import { AccountDeletionStatus } from "./AccountDeletionStatus";

export { signupReferralCode } from "./authRedirect";

export function AuthWorkspace({
  mode,
}: Readonly<{ mode: "login" | "signup" }>) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [loginRecoveryHref, setLoginRecoveryHref] = useState("/login");
  const [signupHref, setSignupHref] = useState("/signup");
  const [recovering, setRecovering] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<{ code: string; ownerId: string } | null>(null);
  const deletionReceipt = useSyncExternalStore(
    subscribeLocationHash,
    () => new URLSearchParams(window.location.hash.slice(1)).get("deletion"),
    () => null,
  );
  const locationSearch = useSyncExternalStore(
    subscribeLocationSearch,
    () => window.location.search,
    () => "",
  );
  const accountDeletionGraceEndsAt = accountDeletionGraceEndsAtFromSearch(locationSearch);
  const referralCode = mode === "signup" ? signupReferralCode(locationSearch) : undefined;
  const shouldShowSignupLoginRecovery =
    mode === "signup" && status === "Email already registered";

  const redirectIfAlreadyAuthenticated = useCallback(async () => {
    if (new URLSearchParams(window.location.hash.slice(1)).has("deletion")) return false;
    try {
      const response = await fetch("/api/v1/me");
      if (!response.ok) return false;
      const payload = parseViewerAuthorityResponse(await response.json());
      if (!payload.user) return false;
      window.location.replace(authRedirectTarget());
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    // Preserve the task and invite while switching forms; attribution still occurs only at signup.
    const frame = window.requestAnimationFrame(() => {
      setInteractive(true);
      setLoginRecoveryHref(authLoginRecoveryHref());
      setSignupHref(authSignupHref());
    });
    void redirectIfAlreadyAuthenticated();
    return () => window.cancelAnimationFrame(frame);
  }, [locationSearch, redirectIfAlreadyAuthenticated]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // 与服务端同一份规则（lib/password-policy），提交前就告诉用户，不消耗注册额度。
    const passwordProblem = mode === "signup" ? newPasswordProblem(password, email) : null;
    if (mode === "signup" && !name.trim()) {
      setStatus("Enter a display name.");
      return;
    }
    if (passwordProblem) {
      setStatus(passwordProblem);
      return;
    }
    setPending(true);
    setStatus("");
    try {
      // Carry the referral code from /signup?ref=DREAM-XXXX through to the API so the
      // invitee + inviter both get their dreamcoins.
      const ref =
        mode === "signup" ? signupReferralCode(window.location.search) : undefined;
      const response = await fetch(`/api/v1/auth/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          mode === "signup" ? { email, password, name: name.trim(), ref } : { email, password },
        ),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok: boolean;
        error?: { message: string; details?: { fieldErrors?: Record<string, string[]> } };
        data?: { recoveryCode?: string; user?: { id: string } };
      } | null;
      if (!payload) {
        // A non-JSON answer is our outage (gateway page), not the reader's network.
        setStatus("Something went wrong on our side. Please try again in a moment.");
        return;
      }
      if (!response.ok || !payload.ok) {
        if (await redirectIfAlreadyAuthenticated()) return;
        setLoginRecoveryHref(authLoginRecoveryHref());
        setStatus(
          fieldErrorSummary(payload.error?.details?.fieldErrors) ??
            payload.error?.message ??
            "Authentication failed",
        );
        return;
      }
      announceViewerAuthorityChange();
      if (mode === "signup" && payload.data?.recoveryCode && payload.data.user) {
        setRecoveryCode({ code: payload.data.recoveryCode, ownerId: payload.data.user.id });
        window.dispatchEvent(new Event(VIEWER_SESSION_STARTED_EVENT));
        setPassword("");
        return;
      }
      window.location.replace(authRedirectTarget());
    } catch {
      // Network/parse failure: surface it and let the finally re-enable the button.
      setStatus("Network error. Please check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (deletionReceipt) return <AccountDeletionStatus key={deletionReceipt} receipt={deletionReceipt} />;
  if (recoveryCode) return <section className="mx-auto max-w-xl px-4 py-10"><RecoveryCodeCard code={recoveryCode.code} ownerId={recoveryCode.ownerId} onContinue={() => window.location.replace(authRedirectTarget())} /></section>;
  if (recovering) return <section className="mx-auto max-w-xl px-4 py-10"><AccountRecovery onBack={() => setRecovering(false)} onComplete={() => window.location.replace(authRedirectTarget())} /></section>;
  return (
    <section className="px-4 py-10 md:px-[60px] md:py-16">
      <div className="mx-auto grid max-w-5xl gap-6 md:grid-cols-[1fr_420px]">
        <div className="flex flex-col justify-center">
          <p className="text-[12px] font-black uppercase text-[rgb(253,95,194)]">
            {mode === "signup" ? "Join free" : "Welcome back"}
          </p>
          <h1 className="mt-3 text-[44px] font-black uppercase leading-none md:text-[68px]">
            {mode === "signup" ? "Create your iDream account" : "Log in to iDream"}
          </h1>
          <p className="mt-5 max-w-xl text-[15px] font-medium leading-7 text-[rgb(170,170,170)]">
            {mode === "signup"
              ? "Join free to unlock Create, Chat, Generate, My AI, and dreamcoins across your account."
              : "Log in to unlock Create, Chat, Generate, My AI, dreamcoins, and checkout across your account."}
          </p>
        </div>
        <form
          aria-busy={!interactive || pending}
          className="rounded-[20px] border border-white/10 bg-[rgb(18,18,18)] p-5"
          data-auth-ready={interactive ? "true" : "false"}
          onSubmit={submit}
        >
          {referralCode && (
            <p
              className="mb-4 rounded-[12px] border border-[rgb(253,95,194)]/30 bg-[rgb(36,36,36)] p-3 text-[13px] font-semibold leading-5 text-[rgb(220,220,220)]"
              data-testid="signup-referral-bonus"
            >
              {signupReferralBonusCopy}
            </p>
          )}
          {mode === "login" && accountDeletionGraceEndsAt && (
            <p
              className="mb-4 rounded-[12px] border border-white/10 bg-[rgb(36,36,36)] p-3 text-[13px] font-medium leading-5 text-[rgb(190,190,190)]"
              data-testid="account-deletion-grace-notice"
              role="status"
            >
              Account access ended immediately. Personal-data erasure becomes
              due after the grace period at{" "}
              <time dateTime={accountDeletionGraceEndsAt}>
                {new Date(accountDeletionGraceEndsAt).toLocaleString()}
              </time>
              .
            </p>
          )}
          {mode === "signup" && (
            <label className="block text-[12px] font-bold uppercase text-[rgb(170,170,170)]">
              Display name
              <input
                aria-describedby="signup-display-name-hint"
                className="mt-2 h-12 w-full rounded-[12px] bg-[rgb(36,36,36)] px-4 text-[14px] normal-case text-white focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                disabled={!interactive}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                required
                value={name}
              />
            </label>
          )}
          {mode === "signup" && (
            <p
              className="mt-1 text-[12px] font-medium text-[rgb(140,140,140)]"
              id="signup-display-name-hint"
            >
              Shown publicly on characters and other content you publish.
            </p>
          )}
          <label className="mt-4 block text-[12px] font-bold uppercase text-[rgb(170,170,170)]">
            Email
            <input
              className="mt-2 h-12 w-full rounded-[12px] bg-[rgb(36,36,36)] px-4 text-[14px] normal-case text-white focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              disabled={!interactive}
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </label>
          <label className="mt-4 block text-[12px] font-bold uppercase text-[rgb(170,170,170)]">
            Password
            <input
              className="mt-2 h-12 w-full rounded-[12px] bg-[rgb(36,36,36)] px-4 text-[14px] normal-case text-white focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              disabled={!interactive}
              aria-describedby={mode === "signup" ? "signup-password-hint" : undefined}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </label>
          {mode === "signup" && (
            <p
              className="mt-1 text-[12px] font-medium text-[rgb(140,140,140)]"
              id="signup-password-hint"
            >
              {PASSWORD_HINT}
            </p>
          )}
          <button
            className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[linear-gradient(0deg,#ff1cac,#fd5fc2_50%,#ff79d1)] text-[14px] font-black text-white disabled:opacity-70"
            disabled={!interactive || pending}
            type="submit"
          >
            {pending ? "Working..." : mode === "signup" ? "Join Free" : "Login"}
            <ArrowRight className="h-4 w-4" />
          </button>
          {mode === "login" && <button disabled={!interactive} type="button" className="mt-4 text-sm font-bold underline underline-offset-4" onClick={() => setRecovering(true)}>Forgot password? Recover access</button>}
          {status && (
            <div className="mt-4 space-y-2">
              <p
                aria-live="assertive"
                className="text-[13px] font-medium text-[rgb(170,170,170)]"
                data-testid="auth-status"
                role="alert"
              >
                {status}
              </p>
              {mode === "login" && (
                <p className="text-[13px] font-medium text-[rgb(170,170,170)]">
                  Use email recovery or a saved recovery code if you cannot log in. Open Recover access above to choose a method.
                </p>
              )}
              {shouldShowSignupLoginRecovery && (
                <p className="text-[13px] font-medium text-[rgb(170,170,170)]">
                  Already registered?{" "}
                  <Link
                    className="font-black text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
                    href={loginRecoveryHref}
                  >
                    Log in instead
                  </Link>
                </p>
              )}
            </div>
          )}
          {!shouldShowSignupLoginRecovery && (
            <p className="mt-4 text-[13px] font-medium text-[rgb(170,170,170)]">
              {mode === "signup" ? "Already have an account? " : "New to iDream? "}
              <Link
                className="font-black text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
                href={mode === "signup" ? loginRecoveryHref : signupHref}
              >
                {mode === "signup" ? "Log in" : "Join free"}
              </Link>
            </p>
          )}
        </form>
      </div>
    </section>
  );
}

function authRedirectTarget() {
  const next = new URLSearchParams(window.location.search).get("next");
  return safeInternalAuthRedirect(next, window.location.origin);
}

function authSignupHref() {
  const target = authRedirectTarget();
  return authHrefForTarget("/signup", target === "/" ? null : target, signupReferralCode(window.location.search));
}

function authLoginRecoveryHref() {
  const target = authRedirectTarget();
  return authHrefForTarget("/login", target === "/" ? null : target, signupReferralCode(window.location.search));
}

// The invitee reward is only minted for a valid code, which the server decides at signup.
export const signupReferralBonusCopy = `You're joining with an invite link: a valid invite adds ${REFERRAL_REWARD.inviteeDreamcoins} bonus dreamcoins to your new account.`;

export function accountDeletionGraceEndsAtFromSearch(search: string) {
  const raw = new URLSearchParams(search).get("accountDeletionGraceEndsAt");
  if (!raw || !Number.isFinite(Date.parse(raw))) return null;
  return new Date(raw).toISOString();
}

function subscribeLocationSearch(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  return () => window.removeEventListener("popstate", onChange);
}

function subscribeLocationHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

// SPEC: 校验失败要告诉用户是哪一项不合格。
// INTENT: 服务端返回逐字段错误，只显示 "Validation failed" 等于让用户猜。
function fieldErrorSummary(fieldErrors?: Record<string, string[]>) {
  if (!fieldErrors) return null;
  const messages = Object.values(fieldErrors)
    .flat()
    .filter((message) => message.trim().length > 0);
  return messages.length ? messages.join(" ") : null;
}
