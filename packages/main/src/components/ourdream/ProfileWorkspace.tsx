"use client";

import Image from "next/image";
import Link from "next/link";
import {
  Bell,
  Bot,
  Coins,
  Copy,
  Download,
  Flag,
  FolderPlus,
  Gift,
  ImageIcon,
  Link2,
  LogOut,
  Maximize2,
  MessageCircle,
  Pencil,
  Save,
  Scale,
  Search,
  Sparkles,
  Trash2,
  UserCog,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { REFERRAL_REWARD } from "@idream/shared/coins";
import { triggerDownload } from "@/lib/browser-download";
import { UserPersonaPanel } from "./UserPersonaPanel";
import { RecoveryCodeCard } from "./AccountRecovery";
import { AccountAgeVerification } from "./AccountAgeVerification";
import { AffiliatePanel } from "./AffiliatePanel";
import { AccountEmailVerification } from "./AccountEmailVerification";
import {
  isBlankImagePreview,
  isBuiltInMediaPlaceholderUrl,
  isPrivateMediaUrl,
} from "@/lib/image-delivery";
import {
  parseChatSessionCreateResponse,
  parseLibraryResponse,
  parseMediaCollectionsResponse,
  parseProfileResponse,
  parseProfilePreferencesResponse,
  parseTagListResponse,
  type RuntimeLibraryItem as LibraryItem,
  type RuntimeMediaCollection as MediaCollection,
} from "@/lib/public-api-contracts";
import {
  authorityShowsEmpty,
  failedAuthorityStatus,
  initialAuthorityStatus,
  loadingAuthorityStatus,
  profileAuthorityStateForResponse,
  readyAuthorityStatus,
  type AuthorityStatus,
} from "./authority-state";
import {
  apiEnvelopeErrorMessage,
  loadViewerResource,
  requestErrorMessage,
} from "@/lib/viewer-resource-client";
import { useAgeGateAccess } from "./AgeGateBoundary";
import { authHrefForTarget, authNextTargetFromPath } from "./authRedirect";
import {
  fetchProtectedForViewer,
  invalidateViewerAuthority,
  announceViewerAuthorityChange,
  isTimeoutError,
  VIEWER_PROFILE_CHANGED_EVENT,
  VIEWER_CHECK_TIMEOUT_MS,
  VIEWER_UNCONFIRMED_MESSAGE,
  type ViewerFetcher,
} from "./viewer-auth";
import { useReportDialog } from "./ReportDialog";
import { newPasswordProblem, PASSWORD_HINT, PASSWORD_MAX_LENGTH } from "@/lib/password-policy";
import { activeEntitlementSummary } from "./entitlement-copy";
import { LegacyTestAssetBadge } from "./LegacyTestAssetBadge";
import { MediaLightbox, VideoPreview } from "./MediaLightbox";

type ApiErrorPayload = {
  ok?: boolean;
  error?: { message?: string };
};

type ProfileMutationPayload = {
  ok?: boolean;
  error?: { message?: string; details?: { fieldErrors?: { displayName?: string[] } } };
  data?: {
    user?: {
      displayName?: string | null;
    };
  };
};

type ProfileTag = {
  isMutedByDefault?: boolean;
  isMutedByUser?: boolean;
  label: string;
  publicCharacterCount?: number;
  slug: string;
};

type MediaCollectionCreatePayload = {
  ok?: boolean;
  error?: { message?: string };
  data?: {
    collection?: Pick<MediaCollection, "id" | "visibility">;
  };
};

type AuthState = "loading" | "authenticated" | "anonymous" | "error";
type CollectionVisibility = MediaCollection["visibility"];
type ProfileWorkspaceProps = {
  routePath: string;
};

export function profileLibraryCardPresentation(item: LibraryItem) {
  const contentType = item.contentType?.toLowerCase() ?? "";
  const isAudioItem =
    item.type === "voice" || item.type === "audio" || contentType.startsWith("audio/");
  const isMediaItem = item.type === "image" || item.type === "video" || isAudioItem;
  const fallbackMediaTitle = isAudioItem
    ? "Generated voice clip"
    : item.type === "video"
      ? "Generated video"
      : "Generated image";
  const character = item.character;

  return {
    title:
      item.title ??
      item.name ??
      (typeof item.label === "string" ? item.label : undefined) ??
      character?.title ??
      character?.name ??
      (isMediaItem ? item.characterName ?? fallbackMediaTitle : item.id),
    // INTENT: Generated media prompts contain identity-lock and runtime instructions.
    // Keep those searchable, but do not expose implementation text as customer-facing card copy.
    summary: isMediaItem ? null : item.prompt ?? item.description ?? null,
  };
}

export function createdCharacterPublicationStatus(input: {
  status?: string | null;
  visibility?: string | null;
  publicationState?: string | null;
}) {
  const shared = input.visibility === "public" || input.visibility === "unlisted";
  if (shared && input.publicationState === "live") return "live";
  if (input.status === "pending_review") return "awaiting publication preparation";
  if (
    shared &&
    (
      input.publicationState === "awaiting_publication" ||
      (input.publicationState === undefined && input.status === "approved")
    )
  ) {
    return "awaiting publication";
  }
  if (!input.status) return "";
  return CHARACTER_STATUS_LABELS[input.status] ?? "unavailable";
}

// INTENT: 用户语言，不回显数据库枚举原值；未知值落到「unavailable」而不是原样透出。
const referralTermsCopy = `Friends who join with your link get ${REFERRAL_REWARD.inviteeDreamcoins} dreamcoins, and you get ${REFERRAL_REWARD.inviterDreamcoins} for each (up to ${REFERRAL_REWARD.inviterLimit} rewards every ${REFERRAL_REWARD.inviterWindowDays} days).`;

const CHARACTER_STATUS_LABELS: Record<string, string> = {
  draft: "draft",
  approved: "private",
  rejected: "not approved",
  removed: "removed",
  archived: "archived",
};

const COLLECTION_VISIBILITY_LABELS: Record<string, string> = {
  private: "private",
  unlisted: "link only",
  public: "in Community",
};

const REFUND_STATE_LABELS: Record<string, string> = {
  provider_dispatching: "being sent to the payment provider",
  provider_unknown: "being confirmed with the payment provider",
  claimable: "ready to claim",
  awaiting_approval: "awaiting approval",
  awaiting_payment: "awaiting payment",
  in_progress: "in progress",
};

export function accountDeletionLoginHref(payload: unknown) {
  const value = payload as {
    data?: { deletion?: { graceEndsAt?: unknown }; receipt?: unknown };
  } | null;
  if (typeof value?.data?.receipt === "string") return `/login#deletion=${encodeURIComponent(value.data.receipt)}`;
  const raw = value?.data?.deletion?.graceEndsAt;
  if (typeof raw !== "string" || !Number.isFinite(Date.parse(raw))) {
    return "/login";
  }
  const params = new URLSearchParams({
    accountDeletionGraceEndsAt: new Date(raw).toISOString(),
  });
  return `/login?${params.toString()}`;
}

async function failureMessage(response: Response, fallback: string) {
  return apiEnvelopeErrorMessage(await response.json().catch(() => null)) || fallback;
}

export function loadProfileForViewer(fetcher: ViewerFetcher = fetch) {
  return fetchProtectedForViewer(
    "/api/v1/profile",
    { cache: "no-store" },
    // Bounded like the /me check before it: this read is the second half of
    // confirming the owner, and every private request waits on that answer.
    // The timer starts when this request starts, not while /me is still running.
    (input, init) => String(input) === "/api/v1/profile"
      ? fetcher(input, { ...init, signal: AbortSignal.timeout(VIEWER_CHECK_TIMEOUT_MS) })
      : fetcher(input, init),
  );
}

const tabs = ["recent", "characters", "created", "presets", "media", "group-chats", "packs"] as const;
type LibraryTab = (typeof tabs)[number];

function libraryTabFromSearch(search: string): LibraryTab {
  const requested = new URLSearchParams(search).get("tab");
  return tabs.find((candidate) => candidate === requested) ?? "recent";
}

const tabLabels: Record<LibraryTab, string> = {
  recent: "Recent",
  characters: "Characters",
  created: "Created",
  presets: "Presets",
  media: "Media",
  "group-chats": "Group chats",
  packs: "Packs",
};

function emptyStateForTab(tab: LibraryTab, emptyCta: string | null) {
  const defaults: Record<
    LibraryTab,
    { title: string; copy: string; ctaHref: string | null; ctaLabel: string }
  > = {
    recent: {
      title: "No recent activity",
      copy: "Create a character, start a chat, or generate media to fill this tab.",
      ctaHref: "/create",
      ctaLabel: "Create",
    },
    characters: {
      title: "No saved characters",
      copy: "Like public companions from Explore to keep them here.",
      ctaHref: "/",
      ctaLabel: "Explore",
    },
    created: {
      title: "No created characters",
      copy: "Build a private companion or prepare a character for public sharing.",
      ctaHref: "/create",
      ctaLabel: "Create",
    },
    presets: {
      title: "No presets yet",
      copy: "Create image presets from Generate to reuse backgrounds, poses, and outfits.",
      ctaHref: "/generate",
      ctaLabel: "Generate",
    },
    media: {
      title: "No media yet",
      copy: "Generated images and voice clips appear here.",
      ctaHref: "/generate",
      ctaLabel: "Generate",
    },
    "group-chats": {
      title: "No group chats yet",
      copy: "Bring 2–12 Characters into a conversation and choose who replies each time.",
      ctaHref: "/chat/groups",
      ctaLabel: "Create a group chat",
    },
    packs: {
      title: "No Packs yet",
      copy: "Create a Pack from your Gallery, or claim free current content from a creator.",
      ctaHref: "/packs/new",
      ctaLabel: "Create a Pack",
    },
  };
  return { ...defaults[tab], ctaHref: emptyCta ?? defaults[tab].ctaHref };
}

const profileDeepLinkTargets: Record<
  string,
  { selector: string; focusSelector: string; block?: ScrollLogicalPosition }
> = {
  "/profile/redeem-code": {
    selector: "[data-testid='profile-redeem-panel']",
    focusSelector: "[aria-label='Redeem code input']",
  },
  "/profile/notifications": {
    selector: "[data-testid='profile-notifications-panel']",
    focusSelector: "[aria-label='Save hidden tags']",
  },
  // INTENT: 这条深链承接「登出所有设备」「丢了恢复码」等账号操作，落点是面板顶部的
  //   Sign out，而不是面板底部的删号框——居中高面板会把 Sign out 滚出视口上方。
  "/profile/account-management": {
    selector: "[data-testid='profile-account-management-panel']",
    focusSelector: "[aria-label='Sign out all sessions']",
    block: "start",
  },
  // 只有真要删号的人（帮助中心「How do I delete my account?」）才被送到 DELETE 框前。
  "/profile/account-management#delete-account": {
    selector: "#delete-account",
    focusSelector: "[aria-label='Delete confirmation']",
  },
  // Checkout and Upgrade return here; the panel renders after a fetch, so the
  // browser's own anchor jump has already missed it.
  "/profile#billing": {
    selector: "#billing",
    focusSelector: "#billing a, #billing button",
    block: "start",
  },
  // 被年龄验证锁住的用户从错误文案和 /age-verification/return 落到这里，
  // 要直接看到重试按钮，而不是 Account management 顶部的「Type DELETE」。
  "/profile/age-verification": {
    selector: "[data-testid='profile-age-verification']",
    focusSelector: "[data-testid='profile-age-verification-start']",
  },
};

const DEEP_LINK_POLL_MS = 100;
const DEEP_LINK_ATTEMPTS = 30;

// SPEC: 深链要把目标面板送进视口。
// INTENT: 原本只在 50ms 后找一次。年龄验证面板要等一次接口返回才渲染，那时还不在
//   DOM 里，于是深链把用户停在面板上方一千多像素处——文案说「去 Profile 重试」，
//   用户到了却看不到按钮，和提示渲染在视口外是同一类失败。改成等目标出现；
//   用户自己滚了就不再抢滚动条。
function focusProfileDeepLink() {
  const hashTarget = window.location.hash
    ? profileDeepLinkTargets[window.location.pathname + window.location.hash]
    : undefined;
  const target = hashTarget ?? profileDeepLinkTargets[window.location.pathname];
  if (!target) return;
  const landedAt = window.scrollY;
  let attempts = 0;
  let timer: number | undefined;
  const tick = () => {
    // The browser's own hash jump moves the page too; only a plain link treats
    // a scroll as the reader taking over.
    if (!hashTarget && window.scrollY !== landedAt) return;
    const panel = document.querySelector<HTMLElement>(target.selector);
    if (panel) {
      panel.scrollIntoView({ block: target.block ?? "center" });
      document.querySelector<HTMLElement>(target.focusSelector)?.focus({ preventScroll: true });
      return;
    }
    attempts += 1;
    if (attempts <= DEEP_LINK_ATTEMPTS) timer = window.setTimeout(tick, DEEP_LINK_POLL_MS);
  };
  timer = window.setTimeout(tick, 50);
  return () => {
    if (timer) window.clearTimeout(timer);
  };
}

export function ProfileWorkspace({ routePath }: Readonly<ProfileWorkspaceProps>) {
  const { accepted: ageGateAccepted } = useAgeGateAccess();
  const [viewer, setViewer] = useState<{
    profile: ReturnType<typeof parseProfileResponse> | null;
    authState: AuthState;
    authority: AuthorityStatus;
  }>({ profile: null, authState: "loading", authority: initialAuthorityStatus() });
  const requestSerialRef = useRef(0);
  const confirmedOwnerRef = useRef<string | null>(null);
  const isConfirmedOwner = useCallback((ownerId: string) => confirmedOwnerRef.current === ownerId, []);
  const confirmationRef = useRef<Promise<void> | null>(null);

  const confirmProfile = useCallback(async () => {
    const serial = ++requestSerialRef.current;
    confirmedOwnerRef.current = null;
    // A focus event may follow a sign-in in another tab. The cached /me result
    // cannot confirm ownership, including an anonymous -> authenticated change.
    invalidateViewerAuthority();
    setViewer((current) => ({ ...current, authState: "loading", authority: loadingAuthorityStatus(current.authority) }));
    try {
      const result = await loadProfileForViewer();
      if (serial !== requestSerialRef.current) return;
      if (result.viewer === "anonymous" || result.response.status === 401) {
        setViewer({ profile: null, authState: "anonymous", authority: readyAuthorityStatus() });
        return;
      }
      const response = result.response;
      const raw: unknown = await response.json().catch(() => null);
      if (serial !== requestSerialRef.current) return;
      if (profileAuthorityStateForResponse(response) === "error") {
        throw new Error((raw as ApiErrorPayload | null)?.error?.message ?? "Account data could not load.");
      }
      const profile = parseProfileResponse(raw);
      if (!(profile.user.displayName?.trim() || profile.user.email?.trim())) {
        throw new Error("Account data was incomplete.");
      }
      confirmedOwnerRef.current = profile.user.id;
      setViewer({ profile, authState: "authenticated", authority: readyAuthorityStatus() });
    } catch (error) {
      if (serial !== requestSerialRef.current) return;
      setViewer((current) => ({
        ...current,
        authState: "error",
        authority: failedAuthorityStatus(
          current.authority,
          isTimeoutError(error) ? VIEWER_UNCONFIRMED_MESSAGE : requestErrorMessage(error, "Account data could not load."),
        ),
      }));
    }
  }, []);

  const refreshProfile = useCallback(() => {
    const confirmation = confirmProfile().finally(() => {
      if (confirmationRef.current === confirmation) confirmationRef.current = null;
    });
    confirmationRef.current = confirmation;
    return confirmation;
  }, [confirmProfile]);
  // INTENT: every refresh clears the confirmed owner first, so a private
  // request made during one — a panel mounting, a Save clicked just after focus
  // — waits for the answer instead of being refused. Refusing left each caller
  // to guess when to ask again; three panels grew their own back-off loops.
  const ownerConfirmed = useCallback(async () => {
    while (confirmationRef.current) await confirmationRef.current;
  }, []);

  useEffect(() => {
    if (!ageGateAccepted) return;
    const timer = window.setTimeout(() => void refreshProfile(), 0);
    const focus = () => void refreshProfile();
    window.addEventListener("focus", focus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", focus);
      requestSerialRef.current += 1;
      confirmedOwnerRef.current = null;
    };
  }, [ageGateAccepted, refreshProfile]);

  // INVARIANT: every private projection and draft has exactly one owner. React
  // discards the whole old owner's state, including nested forms and pending
  // callbacks, when identity changes. Same-owner revalidation keeps drafts.
  return <ProfileOwnerWorkspace
    key={viewer.profile?.user.id ?? "unverified"}
    routePath={routePath}
    profile={viewer.profile}
    authState={viewer.authState}
    profileAuthority={viewer.authority}
    refreshProfile={refreshProfile}
    isConfirmedOwner={isConfirmedOwner}
    ownerConfirmed={ownerConfirmed}
  />;
}

function ProfileOwnerWorkspace({ routePath, profile, authState, profileAuthority, refreshProfile, isConfirmedOwner, ownerConfirmed }: Readonly<ProfileWorkspaceProps & {
  profile: ReturnType<typeof parseProfileResponse> | null;
  authState: AuthState;
  profileAuthority: AuthorityStatus;
  refreshProfile: () => Promise<void>;
  isConfirmedOwner: (ownerId: string) => boolean;
  ownerConfirmed: () => Promise<void>;
}>) {
  const { accepted: ageGateAccepted } = useAgeGateAccess();
  const isMyAiRoute = routePath.startsWith("/custom");
  const [authTarget, setAuthTarget] = useState("/profile");
  const balance = profile?.balance ?? null;
  const subscription = profile?.subscription ?? null;
  const billingAccess = profile?.billingAccess ?? null;
  const refund = profile?.refund ?? null;
  const entitlements = profile?.entitlements ?? {};
  const plan = subscription?.plan
    ? `${subscription.plan.name} ${subscription.plan.billingPeriod}`
    : subscription ? "Paid access · purchased offer unavailable" : "Free";
  const displayName = profile?.user.displayName?.trim() || profile?.user.email?.trim() || "";
  const [profileNameDraft, setProfileName] = useState<string | null>(null);
  const profileName = profileNameDraft ?? displayName;
  const profileOwnerScope = profile ? `user:${profile.user.id}` : "";
  const ownerId = profile?.user.id;
  const mountedRef = useRef(false);
  // INVARIANT: a layout effect. The account panels below mount in the same
  // commit as this subtree, and their passive effects run before this
  // component's — set passively, their first read found it "unmounted".
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const ownerRequestIsCurrent = useCallback(() =>
    mountedRef.current && Boolean(ownerId && isConfirmedOwner(ownerId)), [isConfirmedOwner, ownerId]);
  // The cookie may change before focus fires. Bind every private read/write to
  // the server-confirmed owner, and abandon continuations after its subtree ends.
  // A confirmation in flight is waited out: only one that names another owner
  // (which remounts this subtree) abandons the request.
  const fetchForOwner = useCallback(async (input: RequestInfo | URL, init?: RequestInit) => {
    const confirmCurrentOwner = async () => {
      if (!ownerRequestIsCurrent()) await ownerConfirmed();
      if (!ownerRequestIsCurrent()) throw new DOMException("Account confirmation changed", "AbortError");
    };
    await confirmCurrentOwner();
    const headers = new Headers(init?.headers);
    headers.set("x-idream-viewer-scope", profileOwnerScope);
    const response = await fetch(input, { ...init, headers });
    await confirmCurrentOwner();
    return response;
  }, [ownerConfirmed, ownerRequestIsCurrent, profileOwnerScope]);
  const [tab, setTab] = useState<LibraryTab>(() =>
    typeof window === "undefined" ? "recent" : libraryTabFromSearch(window.location.search),
  );
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [libraryAuthority, setLibraryAuthority] = useState(initialAuthorityStatus);
  const [emptyCta, setEmptyCta] = useState<string | null>(null);
  const [libraryCursorTrail, setLibraryCursorTrail] = useState<Array<string | null>>([null]);
  const [nextLibraryCursor, setNextLibraryCursor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const mediaSearchQuery = tab === "media" ? query.trim() : "";
  const [redeemCode, setRedeemCode] = useState("");
  // INTENT: 兑换结果就地显示在输入框下，而不是页面底部共享的 profile-status 行——
  // 后者在 Affiliate/Billing 卡之后，用户输错码时根本看不到反馈。
  const [redeemFeedback, setRedeemFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [mutedTags, setMutedTags] = useState<string[]>([]);
  const [preferencesAuthority, setPreferencesAuthority] = useState(initialAuthorityStatus);
  const [preferenceTags, setPreferenceTags] = useState<ProfileTag[]>([]);
  const [preferenceTagsAuthority, setPreferenceTagsAuthority] = useState(
    initialAuthorityStatus,
  );
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [securityPassword, setSecurityPassword] = useState("");
  const [securityPending, setSecurityPending] = useState(false);
  const [savedRecoveryCode, setSavedRecoveryCode] = useState<{ code: string; ownerId: string } | null>(null);
  const [deleteConfirmMediaId, setDeleteConfirmMediaId] = useState<string | null>(null);
  const [deleteConfirmCharacterId, setDeleteConfirmCharacterId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  // INTENT: 账号设置与账号管理各有一条就地回执，渲染在各自卡片里；页面级 status 在
  //   Billing 卡片下方，离这些按钮一屏远，连续操作时还互相覆盖。
  const [settingsStatus, setSettingsStatus] = useState("");
  const [accountStatus, setAccountStatus] = useState("");
  const [newPassword, setNewPassword] = useState("");
  // INTENT: 库卡片的回执单独一条，渲染在卡片网格上方；和账号操作共用页面级 status 时，
  //   它落在全部卡片与 Billing 之后，手机上点完卡片操作根本看不到结果。
  const [libraryStatus, setLibraryStatus] = useState("");
  const { openReport, reportDialog } = useReportDialog(setLibraryStatus);
  const [referralUrl, setReferralUrl] = useState("");
  const [referralResults, setReferralResults] = useState<
    { total: number; rewarded: number; unrewarded: number } | null
  >(null);
  const [failedImageIds, setFailedImageIds] = useState<Set<string>>(new Set());
  const [invalidPreviewImageIds, setInvalidPreviewImageIds] = useState<Set<string>>(new Set());
  const [mediaCollections, setMediaCollections] = useState<MediaCollection[]>([]);
  const [mediaCollectionsAuthority, setMediaCollectionsAuthority] = useState(
    initialAuthorityStatus,
  );
  // Recent also renders the media cards' Add to collection control.
  const needsMediaCollections = tab === "media" || items.some((item) =>
    item.type === "image" || item.type === "video" || item.type === "voice" ||
    item.type === "audio" || item.contentType?.toLowerCase().startsWith("audio/"),
  );
  const [publishedCollectionHref, setPublishedCollectionHref] = useState("");
  const libraryTabRef = useRef<LibraryTab | null>(null);
  const libraryCursorTrailRef = useRef<Array<string | null>>([null]);
  const libraryQueryRef = useRef("");
  const securityRequestSerialRef = useRef(0);
  const libraryRequestSerialRef = useRef(0);
  const mediaCollectionsRequestSerialRef = useRef(0);
  const preferencesRequestSerialRef = useRef(0);


  const refreshLibrary = useCallback(async function loadLibrary(
    nextTab: LibraryTab,
    cursors = libraryTabRef.current === nextTab ? libraryCursorTrailRef.current : [null],
    searchQuery = libraryQueryRef.current,
  ) {
    const requestSerial = libraryRequestSerialRef.current + 1;
    libraryRequestSerialRef.current = requestSerial;
    const nextCursors = nextTab === "media" ? cursors : [null];
    const nextQuery = nextTab === "media" ? searchQuery : "";
    const cursor = nextCursors.at(-1);
    const hasMatchingSnapshot = libraryTabRef.current === nextTab &&
      libraryCursorTrailRef.current.at(-1) === cursor && libraryQueryRef.current === nextQuery;
    libraryTabRef.current = nextTab;
    libraryCursorTrailRef.current = nextCursors;
    libraryQueryRef.current = nextQuery;
    setLibraryCursorTrail(nextCursors);
    if (!hasMatchingSnapshot) {
      setItems([]);
      setEmptyCta(null);
      setNextLibraryCursor(null);
    }
    setLibraryAuthority((current) =>
      loadingAuthorityStatus(
        hasMatchingSnapshot ? current : initialAuthorityStatus(),
      ),
    );
    const params = new URLSearchParams();
    if (nextQuery) params.set("q", nextQuery);
    if (cursor) params.set("cursor", cursor);
    const outcome = await loadViewerResource({
      path: `/api/v1/library/${nextTab}${params.size ? `?${params}` : ""}`,
      parse: parseLibraryResponse,
      fallbackError: "Library data could not load.",
      errorFrom: "fallback",
      isCurrent: () => ownerRequestIsCurrent() && requestSerial === libraryRequestSerialRef.current,
    }, fetchForOwner);
    if (outcome.kind === "discarded") return;
    if (outcome.kind === "failed") {
      setLibraryAuthority((current) =>
        failedAuthorityStatus(current, outcome.error),
      );
      return;
    }
    // Deleting the last item on a later page should reveal the preceding media,
    // not claim that the customer's entire library is empty.
    if (outcome.data.items.length === 0 && nextCursors.length > 1) {
      await loadLibrary(nextTab, nextCursors.slice(0, -1), nextQuery);
      return;
    }
    setItems(outcome.data.items);
    setEmptyCta(outcome.data.emptyCta);
    setNextLibraryCursor(outcome.data.nextCursor ?? null);
    setLibraryAuthority(readyAuthorityStatus());
  }, [fetchForOwner, ownerRequestIsCurrent]);

  useEffect(() => () => {
    libraryRequestSerialRef.current += 1;
    securityRequestSerialRef.current += 1;
    mediaCollectionsRequestSerialRef.current += 1;
    preferencesRequestSerialRef.current += 1;
  }, []);

  const refreshMediaCollections = useCallback(async () => {
    const requestSerial = mediaCollectionsRequestSerialRef.current + 1;
    mediaCollectionsRequestSerialRef.current = requestSerial;
    setMediaCollectionsAuthority(loadingAuthorityStatus);
    const outcome = await loadViewerResource({
      path: "/api/v1/media/collections",
      parse: (raw) => parseMediaCollectionsResponse(raw).collections,
      fallbackError: "Media collections could not load.",
      isCurrent: () =>
        ownerRequestIsCurrent() && requestSerial === mediaCollectionsRequestSerialRef.current,
    }, fetchForOwner);
    if (outcome.kind === "discarded") return;
    if (outcome.kind === "failed") {
      setMediaCollectionsAuthority((current) =>
        failedAuthorityStatus(current, outcome.error),
      );
      return;
    }
    setMediaCollections(outcome.data);
    setMediaCollectionsAuthority(readyAuthorityStatus());
  }, [fetchForOwner, ownerRequestIsCurrent]);

  const refreshPreferences = useCallback(async () => {
    const requestSerial = preferencesRequestSerialRef.current + 1;
    preferencesRequestSerialRef.current = requestSerial;
    setPreferencesAuthority(loadingAuthorityStatus);
    const isCurrent = () =>
      ownerRequestIsCurrent() && requestSerial === preferencesRequestSerialRef.current;

    const preferencesOutcome = await loadViewerResource({
      path: "/api/v1/profile/preferences",
      parse: (raw) => parseProfilePreferencesResponse(raw).preferences,
      fallbackError: "Preferences could not load.",
      errorFrom: "fallback",
      isCurrent,
    }, fetchForOwner);
    // INVARIANT: a superseded preferences response abandons the whole refresh,
    // tags included — a newer refresh is already loading both.
    if (preferencesOutcome.kind === "discarded") return;
    if (preferencesOutcome.kind === "failed") {
      setPreferencesAuthority((current) =>
        failedAuthorityStatus(current, preferencesOutcome.error),
      );
    } else {
      setMutedTags(preferencesOutcome.data.mutedTags ?? []);
      setPreferencesAuthority(readyAuthorityStatus());
    }

    // INVARIANT: the tags read runs even when preferences failed — the two
    // panels report their authority separately, as they did before.
    setPreferenceTagsAuthority(loadingAuthorityStatus);
    const tagsOutcome = await loadViewerResource({
      path: "/api/v1/tags",
      parse: (raw) =>
        parseTagListResponse(raw).items.filter(
          (tag) => !tag.isMutedByDefault && (tag.publicCharacterCount ?? 0) > 0,
        ),
      fallbackError: "Preference tags could not load.",
      errorFrom: "fallback",
      isCurrent,
    }, fetchForOwner);
    if (tagsOutcome.kind === "discarded") return;
    if (tagsOutcome.kind === "failed") {
      setPreferenceTagsAuthority((current) =>
        failedAuthorityStatus(current, tagsOutcome.error),
      );
      return;
    }
    setPreferenceTags(tagsOutcome.data);
    setPreferenceTagsAuthority(readyAuthorityStatus());
  }, [fetchForOwner, ownerRequestIsCurrent]);

  useEffect(() => {
    if (!ageGateAccepted) return;
    const blur = () => {
      securityRequestSerialRef.current += 1;
      setSecurityPassword(""); setDeleteConfirm(""); setSecurityPending(false);
    };
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, [ageGateAccepted]);

  useEffect(() => {
    function syncAuthTarget() {
      setAuthTarget(
        authNextTargetFromPath(
          window.location.pathname,
          window.location.search,
          window.location.hash,
        ) ?? "/profile",
      );
    }

    syncAuthTarget();
    window.addEventListener("hashchange", syncAuthTarget);
    return () => window.removeEventListener("hashchange", syncAuthTarget);
  }, []);

  useEffect(() => {
    // Hidden tags live only in the Profile account area.
    if (!ageGateAccepted || !profileOwnerScope || isMyAiRoute) return;
    const timer = window.setTimeout(() => void refreshPreferences(), 0);
    return () => window.clearTimeout(timer);
  }, [ageGateAccepted, isMyAiRoute, profileOwnerScope, refreshPreferences]);

  const deepLinkFocusReady =
    routePath !== "/profile/notifications" || preferencesAuthority.hasSnapshot;
  useEffect(() => {
    if (!ageGateAccepted || !profileOwnerScope) return;
    // The notification input cannot receive focus before its saved value loads.
    if (!deepLinkFocusReady) return;
    return focusProfileDeepLink();
  }, [ageGateAccepted, profileOwnerScope, routePath, deepLinkFocusReady]);

  useEffect(() => {
    if (!ageGateAccepted || !profileOwnerScope) return;
    const timer = window.setTimeout(
      () => void refreshLibrary(tab, [null], mediaSearchQuery),
      mediaSearchQuery ? 250 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [ageGateAccepted, profileOwnerScope, mediaSearchQuery, refreshLibrary, tab]);

  useEffect(() => {
    if (
      !ageGateAccepted ||
      !profileOwnerScope ||
      !needsMediaCollections
    ) {
      return;
    }
    const timer = window.setTimeout(() => void refreshMediaCollections(), 0);
    return () => window.clearTimeout(timer);
  }, [ageGateAccepted, profileOwnerScope, refreshMediaCollections, needsMediaCollections]);

  async function redeem() {
    setRedeemFeedback(null);
    const code = redeemCode.trim();
    if (!code) {
      setRedeemFeedback({ error: true, text: "Enter a code." });
      return;
    }
    try {
      const response = await fetchForOwner("/api/v1/redeem-codes/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const payload = (await response.json()) as ApiErrorPayload;
      if (!ownerRequestIsCurrent()) return;
      if (!response.ok || payload.ok === false) {
        setRedeemFeedback({ error: true, text: payload.error?.message ?? "Redeem failed" });
        return;
      }
      setRedeemFeedback({ error: false, text: "Code redeemed." });
      await refreshProfile();
    } catch {
      setRedeemFeedback({ error: true, text: "Network error. Please try again." });
    }
  }

  // SPEC: 邀请人能看到自己的邀请有没有转化、奖励有没有发。
  // INTENT: /api/v1/referrals 一直返回这些行但没有任何调用方，用户拿到过奖励也无从查证。
  //   只汇总计数，不回显被邀请人的账号标识。
  // INTENT: 进页即读，已经生成过邀请的用户不用再点 Invite 才看到自己的链接。
  //   链接只在已有邀请行时展示：注册按 code 找邀请行，GET 本身不建行。
  const loadReferralResults = useCallback(async () => {
    try {
      const response = await fetchForOwner("/api/v1/referrals");
      if (!response.ok) return;
      const payload = (await response.json()) as {
        data?: { code?: string; referrals?: Array<{ inviteeId?: string | null; rewardStatus?: string | null }> };
      };
      const rows = payload.data?.referrals ?? [];
      const code = payload.data?.code;
      if (rows.length > 0 && code) {
        setReferralUrl(new URL(`/signup?ref=${encodeURIComponent(code)}`, window.location.origin).toString());
      }
      // 未被使用的邀请行本身不是一次注册。
      const signups = rows.filter((row) => row.inviteeId);
      const rewarded = signups.filter((row) => row.rewardStatus === "granted").length;
      // 注册即时结算，不存在「等待中」。没拿到奖励可能是超限，也可能是邀请人账号不符合资格，
      // 行上不区分原因，所以只说「未发放」。
      setReferralResults({
        total: signups.length,
        rewarded,
        unrewarded: signups.length - rewarded,
      });
    } catch {
      // 邀请链接本身已经可用；结果读取失败不改写它的状态。
    }
  }, [fetchForOwner]);

  useEffect(() => {
    if (!ageGateAccepted || !profileOwnerScope || isMyAiRoute) return;
    const timer = window.setTimeout(() => void loadReferralResults(), 0);
    return () => window.clearTimeout(timer);
  }, [ageGateAccepted, isMyAiRoute, profileOwnerScope, loadReferralResults]);

  async function invite() {
    setStatus("");
    try {
      const response = await fetchForOwner("/api/v1/referrals/invite", { method: "POST" });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: { message?: string };
        data?: { shareUrl?: string };
      };
      const shareUrl = payload.data?.shareUrl;
      if (!response.ok || payload.ok === false || !shareUrl) {
        setReferralUrl("");
        setStatus(payload.error?.message ?? "Referral invite failed.");
        return;
      }
      setReferralUrl(new URL(shareUrl, window.location.origin).toString());
      setStatus("Referral invite ready.");
      void loadReferralResults();
    } catch {
      setStatus("Network error. Please try again.");
    }
  }

  async function copyReferralUrl() {
    if (!referralUrl) return;
    try {
      await navigator.clipboard.writeText(referralUrl);
      setStatus("Referral link copied.");
    } catch {
      setStatus("Copy failed. Select the link manually.");
    }
  }

  async function saveProfile() {
    const nextName = profileName.trim();
    if (!nextName) {
      setSettingsStatus("Enter a display name.");
      return;
    }
    try {
      const response = await fetchForOwner("/api/v1/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: nextName }),
      });
      const payload = (await response.json()) as ProfileMutationPayload;
      if (!ownerRequestIsCurrent()) return;
      if (!response.ok || payload.ok === false) {
        setSettingsStatus(payload.error?.details?.fieldErrors?.displayName?.[0] ?? payload.error?.message ?? "Profile update failed.");
        return;
      }
      setProfileName(payload.data?.user?.displayName ?? nextName);
      setSettingsStatus("Profile updated.");
      // 头部 AuthNav 的名字来自它自己的 /me 快照，通知它重新读取。
      window.dispatchEvent(new Event(VIEWER_PROFILE_CHANGED_EVENT));
      await refreshProfile();
    } catch {
      setSettingsStatus("Network error. Please try again.");
    }
  }

  async function savePreferences() {
    if (!preferencesAuthority.hasSnapshot) {
      setSettingsStatus("Load your saved preferences before updating them.");
      return;
    }
    try {
      const response = await fetchForOwner("/api/v1/profile/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        // INVARIANT: 只提交真正有消费方的偏好。notificationSettings.productUpdates
        //   此前也一并写入，但服务端零消费、且全站没有按用户投递的通道
        //   （站内公告读单个 AppSetting 无差别群发，唯一的邮件路径只发验证码）——
        //   收下一个永远不会被兑现的开关，等于对用户说谎。
        body: JSON.stringify({ mutedTags }),
      });
      if (response.ok) setPreferencesAuthority(readyAuthorityStatus());
      setSettingsStatus(response.ok ? "Preferences updated." : apiEnvelopeErrorMessage(await response.json().catch(() => null)) ?? "Preferences could not be saved. Please try again.");
    } catch {
      setSettingsStatus("Network error. Please try again.");
    }
  }

  function toggleMutedTag(slug: string, checked: boolean) {
    setMutedTags((current) => {
      if (checked) return current.includes(slug) ? current : [...current, slug];
      return current.filter((item) => item !== slug);
    });
  }

  async function signOutEverywhere() {
    try {
      const response = await fetchForOwner("/api/v1/account/sign-out-all", { method: "POST" });
      if (response.ok) {
        announceViewerAuthorityChange();
        window.location.href = "/login";
        return;
      }
      setAccountStatus(apiEnvelopeErrorMessage(await response.json().catch(() => null)) ?? "Could not sign out other devices. Please try again.");
    } catch {
      setAccountStatus("Network error. Please try again.");
    }
  }

  async function requestAccountDeletion() {
    if (securityPending) return;
    if (deleteConfirm !== "DELETE") {
      setAccountStatus("Type DELETE to confirm account deletion.");
      return;
    }
    setSecurityPending(true);
    const serial = ++securityRequestSerialRef.current;
    let receipt: string | null = null;
    try {
      const body = { password: securityPassword, confirmation: deleteConfirm, expectedUserId: profileOwnerScope.replace(/^user:/, "") };
      const prepared = await fetchForOwner("/api/v1/account/deletion-receipt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const preparation = await prepared.json();
      if (!ownerRequestIsCurrent() || serial !== securityRequestSerialRef.current) return;
      if (!prepared.ok || !preparation.ok) { setAccountStatus(preparation.error?.message ?? "Password verification failed."); return; }
      receipt = preparation.data.receipt;
      const response = await fetchForOwner("/api/v1/account/delete-request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => null);
      if (!ownerRequestIsCurrent() || serial !== securityRequestSerialRef.current) return;
      if (response.ok || response.status >= 500) {
        announceViewerAuthorityChange();
        window.location.href = accountDeletionLoginHref({ data: { receipt: payload?.data?.receipt ?? receipt } });
        return;
      }
      setAccountStatus(payload?.error?.message ?? "Account deletion failed. You can retry after correcting the error.");
    } catch {
      if (!ownerRequestIsCurrent() || serial !== securityRequestSerialRef.current) return;
      if (receipt) { announceViewerAuthorityChange(); window.location.href = `/login#deletion=${encodeURIComponent(receipt)}`; return; }
      setAccountStatus("Password verification could not finish. Check your connection and try again.");
    } finally {
      if (serial === securityRequestSerialRef.current) { setSecurityPassword(""); setSecurityPending(false); }
    }
  }

  async function changePassword() {
    if (securityPending) return;
    const problem = newPasswordProblem(newPassword, profile?.user.email ?? undefined);
    if (problem) { setAccountStatus(problem); return; }
    setSecurityPending(true); setAccountStatus("");
    const serial = ++securityRequestSerialRef.current;
    try {
      const response = await fetchForOwner("/api/v1/account/password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: securityPassword, newPassword, expectedUserId: profileOwnerScope.replace(/^user:/, "") }) });
      const payload = await response.json().catch(() => null);
      if (!ownerRequestIsCurrent() || serial !== securityRequestSerialRef.current) return;
      if (!response.ok || !payload?.ok) { setAccountStatus(payload?.error?.message ?? "Could not change your password."); return; }
      setNewPassword("");
      setAccountStatus("Password changed. All other sessions were signed out.");
    } catch { if (serial === securityRequestSerialRef.current) setAccountStatus("The result could not be confirmed. Try logging in with your new password from another device, or retry."); }
    finally { if (serial === securityRequestSerialRef.current) { setSecurityPassword(""); setSecurityPending(false); } }
  }

  async function generateRecoveryCode() {
    if (securityPending) return;
    setSecurityPending(true); setSavedRecoveryCode(null);
    const serial = ++securityRequestSerialRef.current;
    try {
      const response = await fetchForOwner("/api/v1/account/recovery-code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: securityPassword, expectedUserId: profileOwnerScope.replace(/^user:/, "") }) });
      const payload = await response.json();
      if (!ownerRequestIsCurrent() || serial !== securityRequestSerialRef.current) return;
      if (!response.ok || !payload.ok) { setAccountStatus(payload.error?.message ?? "Could not create a recovery code."); return; }
      setSavedRecoveryCode({ code: payload.data.recoveryCode, ownerId: profileOwnerScope.replace(/^user:/, "") });
      setAccountStatus("New recovery code created. Save it now; the previous code no longer works.");
    } catch { if (serial === securityRequestSerialRef.current) setAccountStatus("The code could not be received. Generate a new code and save it; any previous code may have been replaced."); }
    finally { if (serial === securityRequestSerialRef.current) { setSecurityPassword(""); setSecurityPending(false); } }
  }

  async function deleteMedia(id: string) {
    setLibraryStatus("");
    if (deleteConfirmMediaId !== id) {
      setDeleteConfirmMediaId(id);
      setLibraryStatus("Press Confirm delete to remove this media.");
      return;
    }
    try {
      const response = await fetchForOwner(`/api/v1/media/${id}`, { method: "DELETE" });
      if (!response.ok) {
        setLibraryStatus(await failureMessage(response, "Delete failed."));
        return;
      }
      setLibraryStatus("Media deleted.");
      setDeleteConfirmMediaId(null);
      await refreshLibrary(tab);
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  async function downloadMedia(id: string) {
    setLibraryStatus("");
    try {
      const response = await fetchForOwner(`/api/v1/media/${id}/download`);
      if (!response.ok) {
        setLibraryStatus(apiEnvelopeErrorMessage(await response.json().catch(() => null)) ?? "Download failed. Please try again.");
        return;
      }
      const payload = (await response.json()) as { data?: { url?: string } };
      if (!ownerRequestIsCurrent()) return;
      if (payload.data?.url) {
        triggerDownload(payload.data.url);
        setLibraryStatus("Download started.");
      } else {
        setLibraryStatus("Download failed.");
      }
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  // Authors may always chat with their own Character (the session pins its
  // current version); open or resume that session directly from My AI.
  async function startCharacterChat(id: string) {
    setLibraryStatus("");
    try {
      const response = await fetchForOwner("/api/v1/chat/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ characterId: id }),
      });
      if (!response.ok) {
        setLibraryStatus(await failureMessage(response, "Could not start chat. Please try again."));
        return;
      }
      const payload = parseChatSessionCreateResponse(await response.json());
      window.location.assign(`/chat/${encodeURIComponent(payload.session.id)}`);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setLibraryStatus("Could not start chat. Please try again.");
    }
  }

  async function duplicateCharacter(id: string) {
    setLibraryStatus("");
    setDeleteConfirmCharacterId(null);
    try {
      const response = await fetchForOwner(`/api/v1/characters/${id}/duplicate`, { method: "POST" });
      if (!response.ok) {
        setLibraryStatus(await failureMessage(response, "Duplicate failed."));
        return;
      }
      setLibraryStatus("Character duplicated to your created tab.");
      await refreshLibrary(tab);
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  async function deleteCharacter(id: string) {
    setLibraryStatus("");
    if (deleteConfirmCharacterId !== id) {
      setDeleteConfirmCharacterId(id);
      setLibraryStatus("Press Confirm delete to remove this character.");
      return;
    }
    try {
      const response = await fetchForOwner(`/api/v1/characters/${id}`, { method: "DELETE" });
      if (!response.ok) {
        setLibraryStatus(await failureMessage(response, "Delete failed."));
        return;
      }
      setLibraryStatus("Character deleted.");
      setDeleteConfirmCharacterId(null);
      await refreshLibrary(tab);
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  async function toggleCharacterVisibility(id: string, current?: string) {
    // Withdraw either kind of shared Character; private characters enter publication preparation.
    setLibraryStatus("");
    setDeleteConfirmCharacterId(null);
    const next = current === "public" || current === "unlisted" ? "private" : "public";
    try {
      const response = await fetchForOwner(`/api/v1/characters/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: next }),
      });
      if (!response.ok) {
        // The server says why (e.g. a report must be resolved or appealed first).
        setLibraryStatus(await failureMessage(response, "Visibility update failed."));
        return;
      }
      setLibraryStatus(
        next === "public"
          ? "Character is saved and awaiting publication preparation. Sharing starts after publication."
          : "Character set to private.",
      );
      await refreshLibrary(tab);
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  async function createMediaCollection(
    mediaAssetId: string,
    input: { name: string; visibility: CollectionVisibility },
  ) {
    setLibraryStatus("");
    setPublishedCollectionHref("");
    const name = input.name.trim();
    if (!name) {
      setLibraryStatus("Name the collection first.");
      return;
    }
    try {
      const response = await fetchForOwner("/api/v1/media/collections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mediaAssetId,
          name,
          visibility: input.visibility,
        }),
      });
      const payload = (await response.json()) as MediaCollectionCreatePayload;
      if (!response.ok || payload.ok === false) {
        setLibraryStatus(payload.error?.message ?? "Collection create failed.");
        return;
      }
      if (input.visibility === "public") {
        const collectionId = payload.data?.collection?.id;
        setPublishedCollectionHref(
          collectionId ? `/community?collection=${encodeURIComponent(collectionId)}` : "/community",
        );
      }
      setLibraryStatus(
        input.visibility === "public"
          ? "Collection published to Community."
          : "Collection created.",
      );
      await refreshMediaCollections();
      await refreshLibrary(tab);
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  async function addMediaToCollection(mediaAssetId: string, collectionId: string, publishMedia: boolean) {
    setLibraryStatus("");
    if (!collectionId) {
      setLibraryStatus("Choose a collection first.");
      return;
    }
    try {
      const response = await fetchForOwner(`/api/v1/media/collections/${collectionId}/items`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mediaAssetId, publishMedia }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: { message?: string };
      };
      if (!response.ok || payload.ok === false) {
        setLibraryStatus(payload.error?.message ?? "Could not add media to collection.");
        return;
      }
      setLibraryStatus("Added to collection.");
      await refreshMediaCollections();
      await refreshLibrary(tab);
    } catch {
      setLibraryStatus("Network error. Please try again.");
    }
  }

  const normalizedQuery = query.trim().toLowerCase();
  const visibleItems = normalizedQuery && tab !== "media"
    ? items.filter((item) =>
        `${item.title ?? ""} ${item.name ?? ""} ${typeof item.label === "string" ? item.label : ""} ${item.character?.name ?? ""} ${item.prompt ?? ""}`
          .toLowerCase()
          .includes(normalizedQuery),
      )
    : items;
  const isCreatedTab = tab === "created";
  const emptyState = emptyStateForTab(tab, emptyCta);
  const benefitsPeriod = billingAccess?.benefitsEndAt
    ? new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(
        new Date(billingAccess.benefitsEndAt),
      )
    : "the displayed access period";
  const renewalPeriod = billingAccess?.renewsAt
    ? new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(
        new Date(billingAccess.renewsAt),
      )
    : null;
  const billingStatus = subscription && billingAccess
    ? billingAccess.billingModel === "prepaid_period"
      ? `Benefits active until ${benefitsPeriod} · no automatic renewal`
      : renewalPeriod
        ? `Renews ${renewalPeriod}`
        : `Benefits active until ${benefitsPeriod}`
    : plan
      ? "No active paid access"
      : "Billing and access status unavailable";
  const refundStatus = refund
    ? refund.state === "completed"
      ? `Full refund completed · ${refund.reversedDreamcoins.toLocaleString()} Dreamcoins reversed · balance ${refund.balanceAfter.toLocaleString()}`
      : refund.state === "canceled"
        ? `Refund canceled · subscription access and ${refund.reversedDreamcoins.toLocaleString()} Dreamcoins restored`
        : `Full refund ${REFUND_STATE_LABELS[refund.state] ?? "in progress"} · access frozen · ${refund.reversedDreamcoins.toLocaleString()} Dreamcoins reversed`
    : null;
  const workspaceTitle = isMyAiRoute ? "My AI" : "Profile";
  const authRequiredTitle = isMyAiRoute ? "Sign in to open My AI" : "Sign in to open Profile";
  const authRequiredCopy = isMyAiRoute
    ? "Your characters, generated media, presets, and created companions live in your private My AI library."
    : "Your account settings, billing, referrals, preferences, and private AI library live in your profile.";

  const selectLibraryTab = useCallback((nextTab: LibraryTab, updateHistory = true) => {
    if (nextTab === tab) return;
    if (updateHistory) {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", nextTab);
      window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
    libraryRequestSerialRef.current += 1;
    libraryTabRef.current = nextTab;
    libraryCursorTrailRef.current = [null];
    libraryQueryRef.current = nextTab === "media" ? query.trim() : "";
    setLibraryCursorTrail([null]);
    setNextLibraryCursor(null);
    setItems([]);
    setEmptyCta(null);
    setLibraryAuthority(initialAuthorityStatus());
    // A receipt about the previous tab's cards would read as one about these.
    setLibraryStatus("");
    setTab(nextTab);
  }, [query, tab]);

  useEffect(() => {
    const restoreTab = () => selectLibraryTab(libraryTabFromSearch(window.location.search), false);
    window.addEventListener("popstate", restoreTab);
    return () => window.removeEventListener("popstate", restoreTab);
  }, [selectLibraryTab]);

  function updateLibraryQuery(value: string) {
    setQuery(value);
    if (tab !== "media" || value.trim() === query.trim()) return;
    // Invalidate immediately, before the debounce: an older page must not be
    // painted under the new search term while its replacement is still waiting.
    libraryRequestSerialRef.current += 1;
    libraryQueryRef.current = value.trim();
    libraryCursorTrailRef.current = [null];
    setLibraryCursorTrail([null]);
    setNextLibraryCursor(null);
    setItems([]);
    setEmptyCta(null);
    setLibraryAuthority(loadingAuthorityStatus(initialAuthorityStatus()));
  }

  if (authState === "loading" && !profile) {
    return (
      <section className="px-4 py-10 md:px-[60px]">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-[38px] font-black uppercase leading-10 text-white">
            {workspaceTitle}
          </h1>
          <div className="mt-6 rounded-[20px] border border-white/10 bg-[rgb(18,18,18)] p-10 text-center">
            <Bot className="mx-auto h-10 w-10 text-[rgb(114,113,112)]" />
            <h2 className="mt-4 text-[22px] font-black uppercase text-white">
              Loading your account
            </h2>
            <p className="mx-auto mt-3 max-w-md text-[14px] leading-6 text-[rgb(170,170,170)]">
              Fetching your library, balance, and billing state.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (authState === "error") {
    return (
      <section className="px-4 py-10 md:px-[60px]">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-[38px] font-black uppercase leading-10 text-white">
            {workspaceTitle}
          </h1>
          <div
            className="mt-6 rounded-[20px] border border-[rgb(255,184,112)]/30 bg-[rgb(18,18,18)] p-10 text-center"
            data-testid="profile-unavailable"
            role="alert"
          >
            <Bot className="mx-auto h-10 w-10 text-[rgb(255,184,112)]" />
            <h2 className="mt-4 text-[22px] font-black uppercase text-white">
              Account unavailable
            </h2>
            <p className="mx-auto mt-3 max-w-md text-[14px] leading-6 text-[rgb(170,170,170)]">
              {profileAuthority.error ??
                "We couldn't verify your account data. No private account details are being shown."}
            </p>
            <button
              className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-white px-5 text-[14px] font-black text-[rgb(13,13,13)]"
              onClick={() => void refreshProfile()}
              type="button"
            >
              Retry
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (authState === "anonymous") {
    return (
      <section className="px-4 py-10 md:px-[60px]">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-[38px] font-black uppercase leading-10 text-white">
            {workspaceTitle}
          </h1>
          <div
            className="mt-6 rounded-[20px] border border-white/10 bg-[rgb(18,18,18)] p-10 text-center"
            data-testid="profile-auth-required"
          >
            <Bot className="mx-auto h-10 w-10 text-[rgb(114,113,112)]" />
            <h2 className="mt-4 text-[22px] font-black uppercase text-white">
              {authRequiredTitle}
            </h2>
            <p className="mx-auto mt-3 max-w-md text-[14px] leading-6 text-[rgb(170,170,170)]">
              {authRequiredCopy}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                className="inline-flex h-11 items-center justify-center rounded-full bg-white px-5 text-[14px] font-black text-[rgb(13,13,13)]"
                href={authHrefForTarget("/login", authTarget)}
              >
                Log in
              </Link>
              <Link
                className="inline-flex h-11 items-center justify-center rounded-full bg-[rgb(36,36,36)] px-5 text-[14px] font-bold text-white"
                href={authHrefForTarget("/signup", authTarget)}
              >
                Join Free
              </Link>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="px-4 py-10 md:px-[60px]" hidden={authState !== "authenticated"}>
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[38px] font-black uppercase leading-10 text-white">
              {workspaceTitle}
            </h1>
            <p className="mt-2 text-[14px] font-semibold text-white">{displayName}</p>
            {balance !== null && plan ? (
              /* SPEC: 余额本身就是去买币的入口。
                 INTENT: /coins 是真实页面，但此前只有 Upgrade 页内一个入口，任何导航里
                   都没有它——用户看着自己的余额却找不到充值的地方。 */
              <p className="mt-3 flex items-center gap-2 text-[13px] font-bold text-[rgb(170,170,170)]">
                <Coins className="h-4 w-4 text-[rgb(253,95,194)]" />
                <Link className="underline decoration-white/30 hover:text-white" data-testid="profile-balance-link" href="/coins">
                  {balance.toLocaleString()} dreamcoins
                </Link>
                <span>· {plan}</span>
              </p>
            ) : null}
            {profileAuthority.phase === "error" ? (
              <ProfileAuthorityNotice
                hasSnapshot={profileAuthority.hasSnapshot}
                message={
                  profileAuthority.error ?? "Account data could not refresh."
                }
                onRetry={() => void refreshProfile()}
              />
            ) : null}
            {profileAuthority.phase === "loading" &&
            profileAuthority.hasSnapshot ? (
              <p className="mt-3 text-[12px] font-semibold text-[rgb(170,170,170)]">
                Refreshing account data…
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-3"><Link className="inline-flex h-10 items-center justify-center rounded-full border border-white/20 px-5 text-[13px] font-bold text-white" href="/coins?returnTo=%2Fprofile">Dreamcoin Store</Link><Link
            className="inline-flex h-10 items-center justify-center rounded-full bg-white px-5 text-[13px] font-black text-[rgb(13,13,13)]"
            href="/upgrade"
          >
            Upgrade
          </Link></div>
        </div>
        {!isMyAiRoute && (
          <nav aria-label="Account sections" className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold text-white/80">
            <a className="py-2 underline underline-offset-4 hover:text-white" href="#billing">Billing &amp; access</a>
            <a className="py-2 underline underline-offset-4 hover:text-white" href="#account-settings">Account settings</a>
            <a className="py-2 underline underline-offset-4 hover:text-white" href="#account-management">Security &amp; recovery</a>
          </nav>
        )}
        {/* Surface only entitlements returned by the account authority. */}
        <div className="mt-6 rounded-[14px] border border-white/10 bg-[rgb(18,18,18)] p-4">
          <p className="text-[12px] font-bold uppercase tracking-wide text-[rgb(114,113,112)]">
            Current entitlements
          </p>
          <p className="mt-2 text-[14px] font-semibold leading-6 text-white">
            {plan
              ? activeEntitlementSummary(entitlements, subscription !== null)
              : "Plan details are unavailable until account data loads."}
          </p>
        </div>
        <div aria-label="Library sections" className="mt-6 flex flex-wrap gap-2">
          {tabs.map((item) => (
            <button
              aria-pressed={tab === item}
              className={`h-10 rounded-full px-4 text-[13px] font-bold ${
                tab === item ? "bg-[rgb(46,46,46)] text-white" : "text-[rgb(170,170,170)]"
              }`}
              key={item}
              onClick={() => selectLibraryTab(item)}
              type="button"
            >
              {tabLabels[item]}
            </button>
          ))}
        </div>
        {/* SPEC: My AI 是资产页 —— 角色/预设/媒体/群聊排在账号设置和注销之前。
            以前 tab 内容渲染在「删除账号」之后，点 tab 在视口里毫无反应。 */}
        <div className="mt-6 flex items-center gap-2 rounded-[12px] bg-[rgb(18,18,18)] px-3">
          <Search className="h-4 w-4 text-[rgb(114,113,112)]" />
          <input
            aria-label="Search your library"
            className="h-11 min-w-0 flex-1 bg-transparent text-[14px] text-white outline-none placeholder:text-[rgb(114,113,112)]"
            onChange={(event) => updateLibraryQuery(event.target.value)}
            placeholder={`Search ${tabLabels[tab]}…`}
            value={query}
          />
          {query && (
            <button
              aria-label="Clear search"
              className="text-[12px] font-bold text-[rgb(170,170,170)] hover:text-white"
              onClick={() => updateLibraryQuery("")}
              type="button"
            >
              Clear
            </button>
          )}
        </div>
        {tab === "group-chats" && <Link className="mt-4 inline-flex min-h-11 items-center rounded-full border border-white/20 px-5 text-sm font-bold hover:bg-white/10" href="/chat/groups">Create and manage group chats</Link>}
        {tab === "packs" && <div className="mt-4 flex flex-wrap gap-3"><Link className="inline-flex min-h-11 items-center rounded-full border border-white/20 px-5 text-sm font-bold hover:bg-white/10" href="/packs?scope=mine">Manage your Packs</Link><Link className="inline-flex min-h-11 items-center rounded-full border border-white/20 px-5 text-sm font-bold hover:bg-white/10" href="/packs">Browse free Packs</Link></div>}
        {tab === "media" && <Link className="mt-4 inline-flex min-h-11 items-center rounded-full border border-white/20 px-5 text-sm font-bold hover:bg-white/10" href="/creator-studio/comics">Create and manage your Comics</Link>}
        {tab === "media" && mediaCollections.length > 0 && <section aria-label="Your collections" className="mt-4 rounded-xl border border-white/10 p-4">
          <h2 className="mb-3 font-bold">Your collections</h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {mediaCollections.map((collection) => <li key={collection.id}><Link className="block rounded-lg bg-white/5 p-3 text-sm hover:bg-white/10" href={`/community?collection=${encodeURIComponent(collection.id)}`}>
              {collection.name} · {collection.itemCount} items · {COLLECTION_VISIBILITY_LABELS[collection.visibility] ?? "private"}
            </Link></li>)}
          </ul>
        </section>}
        {needsMediaCollections && mediaCollectionsAuthority.phase === "error" ? (
          <ProfileAuthorityNotice
            hasSnapshot={mediaCollectionsAuthority.hasSnapshot}
            message={
              mediaCollectionsAuthority.error ??
              "Media collections could not load."
            }
            onRetry={() => void refreshMediaCollections()}
          />
        ) : null}
        {needsMediaCollections &&
        mediaCollectionsAuthority.phase === "loading" &&
        !mediaCollectionsAuthority.hasSnapshot ? (
          <p className="mt-4 text-[12px] font-semibold text-[rgb(170,170,170)]">
            Loading media collections…
          </p>
        ) : null}
        <div className="mt-4 rounded-[20px] border border-white/10 bg-[rgb(18,18,18)] p-6">
          {libraryStatus && (
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <p
                aria-live="polite"
                className="text-[13px] font-semibold text-[rgb(170,170,170)]"
                data-testid="profile-library-status"
                role="status"
              >
                {libraryStatus}
              </p>
              {publishedCollectionHref && libraryStatus === "Collection published to Community." && (
                <Link
                  className="inline-flex h-8 items-center justify-center rounded-full bg-[rgb(36,36,36)] px-3 text-[12px] font-bold text-white"
                  href={publishedCollectionHref}
                >
                  View in Community
                </Link>
              )}
            </div>
          )}
          {libraryAuthority.phase === "error" ? (
            <ProfileAuthorityNotice
              hasSnapshot={libraryAuthority.hasSnapshot}
              message={libraryAuthority.error ?? "Library data could not load."}
              onRetry={() => void refreshLibrary(tab)}
            />
          ) : null}
          {libraryAuthority.phase === "loading" &&
          libraryAuthority.hasSnapshot ? (
            <p className="mb-4 text-[12px] font-semibold text-[rgb(170,170,170)]">
              Refreshing this tab. Showing the last loaded items.
            </p>
          ) : null}
          {libraryAuthority.phase === "loading" &&
          !libraryAuthority.hasSnapshot ? (
            <div className="p-10 text-center">
              <Bot className="mx-auto h-10 w-10 text-[rgb(114,113,112)]" />
              <h2 className="mt-4 text-[22px] font-black uppercase">
                Loading this tab
              </h2>
              <p className="mx-auto mt-3 max-w-md text-[14px] leading-6 text-[rgb(170,170,170)]">
                Fetching your private library data.
              </p>
            </div>
          ) : visibleItems.length > 0 ? (
            <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
              {visibleItems.map((item, index) => (
                <LibraryCard
                  failedImageIds={failedImageIds}
                  imageLoading={index < 3 ? "eager" : "lazy"}
                  invalidPreviewImageIds={invalidPreviewImageIds}
                  item={item}
                  isPreset={tab === "presets"}
                  key={item.id}
                  onDelete={deleteMedia}
                  onDownload={downloadMedia}
                  onImageError={(id) =>
                    setFailedImageIds((current) => {
                      if (current.has(id)) return current;
                      const next = new Set(current);
                      next.add(id);
                      return next;
                    })
                  }
                  onInvalidImagePreview={(id) =>
                    setInvalidPreviewImageIds((current) => {
                      if (current.has(id)) return current;
                      const next = new Set(current);
                      next.add(id);
                      return next;
                    })
                  }
                  onReport={(id: string) =>
                    openReport({ kind: "record", targetType: "media", targetId: id })
                  }
                  collections={mediaCollections}
                  onCreateCollection={createMediaCollection}
                  onAddToCollection={addMediaToCollection}
                  showCharacterActions={isCreatedTab}
                  onDuplicateCharacter={duplicateCharacter}
                  onStartChat={startCharacterChat}
                  deleteConfirmMediaId={deleteConfirmMediaId}
                  deleteConfirmCharacterId={deleteConfirmCharacterId}
                  onDeleteCharacter={deleteCharacter}
                  onToggleVisibility={toggleCharacterVisibility}
                />
              ))}
            </div>
          ) : normalizedQuery && libraryAuthority.hasSnapshot ? (
            <div className="p-10 text-center">
              <Bot className="mx-auto h-10 w-10 text-[rgb(114,113,112)]" />
              <h2 className="mt-4 text-[22px] font-black uppercase">No matches</h2>
              <p className="mx-auto mt-3 max-w-md text-[14px] leading-6 text-[rgb(170,170,170)]">
                Nothing in {tabLabels[tab]} matches “{query}”.
              </p>
            </div>
          ) : authorityShowsEmpty(libraryAuthority, items.length) ? (
            <div className="p-10 text-center" data-testid="library-empty-state">
              <Bot className="mx-auto h-10 w-10 text-[rgb(114,113,112)]" />
              <h2 className="mt-4 text-[22px] font-black uppercase">{emptyState.title}</h2>
              <p className="mx-auto mt-3 max-w-md text-[14px] leading-6 text-[rgb(170,170,170)]">
                {emptyState.copy}
              </p>
              {emptyState.ctaHref ? (
                <Link
                  className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-white px-5 text-[14px] font-bold text-[rgb(13,13,13)]"
                  href={emptyState.ctaHref}
                >
                  {emptyState.ctaLabel}
                </Link>
              ) : null}
            </div>
          ) : null}
          {tab === "media" && (nextLibraryCursor || libraryCursorTrail.length > 1) ? (
            <nav aria-label="Library pages" className="mt-4 flex items-center justify-between gap-3">
              <button
                className="h-9 rounded-full bg-[rgb(36,36,36)] px-4 text-[12px] font-bold text-white disabled:opacity-40"
                disabled={libraryAuthority.phase === "loading" || libraryCursorTrail.length <= 1}
                onClick={() => void refreshLibrary(tab, libraryCursorTrail.slice(0, -1))}
                type="button"
              >
                Previous page
              </button>
              <span className="text-[12px] text-[rgb(170,170,170)]">Page {libraryCursorTrail.length}</span>
              <button
                className="h-9 rounded-full bg-[rgb(36,36,36)] px-4 text-[12px] font-bold text-white disabled:opacity-40"
                disabled={libraryAuthority.phase === "loading" || !nextLibraryCursor}
                onClick={() => void refreshLibrary(tab, [...libraryCursorTrail, nextLibraryCursor])}
                type="button"
              >
                Next page
              </button>
            </nav>
          ) : null}
        </div>
        {reportDialog}
        {/* SPEC: My AI（/custom）是资产库；兑换、邀请、Billing、账号设置和删号只在 Profile。 */}
        {!isMyAiRoute && (
          <>
          <div className="mt-6 grid gap-3 md:grid-cols-2">
            <label
              className="rounded-[14px] bg-[rgb(18,18,18)] p-4 text-[12px] font-bold uppercase text-[rgb(114,113,112)]"
              data-testid="profile-redeem-panel"
              id="redeem-code"
            >
              Redeem
              <div className="mt-2 flex gap-2">
                <input
                  aria-describedby={redeemFeedback ? "redeem-code-feedback" : undefined}
                  aria-invalid={redeemFeedback?.error || undefined}
                  aria-label="Redeem code input"
                  className="min-w-0 flex-1 rounded-[10px] bg-[rgb(36,36,36)] px-3 text-[13px] normal-case text-white outline-none"
                  onChange={(event) => {
                    setRedeemCode(event.target.value);
                    setRedeemFeedback(null);
                  }}
                  /* 单字段输入框按 Enter 就该提交；这里不是 form，只有一个图标按钮，
                     不接这个键等于让用户以为兑换码没被接受。 */
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    void redeem();
                  }}
                  placeholder="Enter code"
                  value={redeemCode}
                />
                <button
                  aria-label="Redeem code"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white text-[rgb(13,13,13)]"
                  onClick={redeem}
                  type="button"
                >
                  <Gift className="h-4 w-4" />
                </button>
              </div>
              {redeemFeedback && (
                <p
                  className={`mt-2 text-[12px] font-semibold normal-case ${redeemFeedback.error ? "text-[rgb(255,140,140)]" : "text-[rgb(170,170,170)]"}`}
                  data-testid="profile-redeem-feedback"
                  id="redeem-code-feedback"
                  role={redeemFeedback.error ? "alert" : "status"}
                >
                  {redeemFeedback.text}
                </p>
              )}
            </label>
            <div className="rounded-[14px] bg-[rgb(18,18,18)] p-4">
              <p className="text-[12px] font-bold uppercase text-[rgb(114,113,112)]">Referral</p>
              <p className="mt-2 text-[12px] font-semibold leading-5 text-[rgb(170,170,170)]" data-testid="profile-referral-terms">
                {referralTermsCopy}
              </p>
              <button
                className="mt-2 inline-flex h-10 items-center gap-2 rounded-full bg-[rgb(36,36,36)] px-4 text-[13px] font-bold text-white"
                onClick={invite}
                type="button"
              >
                <Link2 className="h-4 w-4" />
                Invite
              </button>
              {/* The link belongs next to the button that makes it; the page-level status is far away. */}
              {referralUrl && (
                <div className="mt-3 flex items-center gap-2">
                  <input
                    aria-label="Referral link"
                    className="h-10 min-w-0 flex-1 rounded-[12px] bg-[rgb(36,36,36)] px-3 text-[12px] font-semibold text-[rgb(230,230,230)] outline-none"
                    readOnly
                    value={referralUrl}
                  />
                  <button
                    aria-label="Copy invite link"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[rgb(36,36,36)] text-white"
                    onClick={copyReferralUrl}
                    title="Copy invite link"
                    type="button"
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                </div>
              )}
              {referralResults ? (
                <p
                  className="mt-3 text-[12px] font-semibold text-[rgb(170,170,170)]"
                  data-testid="profile-referral-results"
                >
                  {referralResults.total === 0
                    ? "No one has signed up with your link yet."
                    : `${referralResults.total} signed up with your link · ${referralResults.rewarded} rewarded${referralResults.unrewarded > 0 ? ` · ${referralResults.unrewarded} not rewarded` : ""}.`}
                </p>
              ) : null}
            </div>
            {/* AF-01: the commercial affiliate program is separate from the referral reward above. */}
            {ownerId && <AffiliatePanel key={`affiliate:${ownerId}`} fetcher={fetchForOwner} />}
            <div
              className="scroll-mt-20 rounded-[14px] bg-[rgb(18,18,18)] p-4"
              data-testid="profile-billing-card"
              id="billing"
            >
              <p className="text-[13px] font-black uppercase text-white">
                Billing &amp; access
              </p>
              <p className="mt-2 text-[12px] font-bold text-[rgb(170,170,170)]">
                {plan ?? "Plan unavailable"}
              </p>
              <p className="mt-1 text-[12px] font-medium text-[rgb(170,170,170)]">{billingStatus}</p>
              {refund && refundStatus ? (
                <div className="mt-3 rounded-[10px] bg-[rgb(29,29,29)] p-3" data-testid="profile-refund-status">
                  <p className="text-[12px] font-bold text-white">{refundStatus}</p>
                  <p className="mt-1 text-[11px] font-medium text-[rgb(170,170,170)]">
                    Refund reference {refund.reference}
                  </p>
                  {refund.claimUrl ? (
                    <a className="mt-2 inline-flex h-9 items-center justify-center rounded-full bg-white px-4 text-[12px] font-black text-[rgb(13,13,13)]" href={refund.claimUrl} rel="noreferrer" target="_blank">
                      Claim refund
                    </a>
                  ) : null}
                </div>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {!plan && profileAuthority.phase === "error" ? (
                  <button
                    className="inline-flex h-9 items-center justify-center rounded-full bg-white px-4 text-[12px] font-black text-[rgb(13,13,13)]"
                    onClick={() => void refreshProfile()}
                    type="button"
                  >
                    Retry account data
                  </button>
                ) : subscription ? (
                  <Link
                    className="inline-flex h-9 items-center justify-center rounded-full bg-[rgb(36,36,36)] px-4 text-[12px] font-bold text-white"
                    href="/upgrade"
                  >
                    Change plan
                  </Link>
                ) : (
                  <Link
                    className="inline-flex h-9 items-center justify-center rounded-full bg-white px-4 text-[12px] font-black text-[rgb(13,13,13)]"
                    href="/upgrade"
                  >
                    Compare plans
                  </Link>
                )}
              </div>
            </div>
          </div>
          {status && (
            <p
              aria-live="polite"
              className="mt-4 text-[13px] font-semibold text-[rgb(170,170,170)]"
              data-testid="profile-status"
              role="status"
            >
              {status}
            </p>
          )}
          <div className="mt-6 grid gap-3 md:grid-cols-2">
            <div className="scroll-mt-20 rounded-[14px] bg-[rgb(18,18,18)] p-4" id="account-settings">
              <h2 className="flex items-center gap-2 text-[12px] font-bold uppercase text-[rgb(114,113,112)]">
                <UserCog className="h-4 w-4" />
                Account settings
              </h2>
              <label className="mt-3 block text-[12px] font-bold uppercase text-[rgb(114,113,112)]">
                Display name
                <div className="mt-2 flex gap-2">
                  <input
                    aria-label="Display name"
                    className="min-w-0 flex-1 rounded-[10px] bg-[rgb(36,36,36)] px-3 text-[13px] normal-case text-white outline-none"
                    maxLength={80}
                    onChange={(event) => setProfileName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void saveProfile();
                    }}
                    value={profileName}
                  />
                  <button
                    aria-label="Save profile"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white text-[rgb(13,13,13)]"
                    onClick={saveProfile}
                    type="button"
                  >
                    <Save className="h-4 w-4" />
                  </button>
                </div>
              </label>
              {settingsStatus && (
                <p aria-live="polite" className="mt-2 text-[12px] font-semibold text-[rgb(170,170,170)]" data-testid="profile-settings-status" role="status">
                  {settingsStatus}
                </p>
              )}
              {profileOwnerScope ? <UserPersonaPanel key={profileOwnerScope} ownerScope={profileOwnerScope} /> : null}
              <div
                className="mt-4 rounded-[10px] bg-[rgb(36,36,36)] p-3"
                data-testid="profile-notifications-panel"
                id="notifications"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[13px] font-semibold text-white">
                    Recommendations · Hidden tags
                    <p className="mt-1 text-[11px] font-medium leading-4 text-[rgb(114,113,112)]">
                      Product announcements show up in the app. Email subscriptions are not available yet.
                    </p>
                  </div>
                  {/* 这个按钮只保存下面的 Hide tags；按钮名要说清保存的是什么。 */}
                  <button
                    aria-label="Save hidden tags"
                    className="inline-flex h-9 items-center gap-2 rounded-full bg-black/30 px-3 text-[12px] font-bold text-white disabled:opacity-50"
                    disabled={!preferencesAuthority.hasSnapshot}
                    onClick={savePreferences}
                    type="button"
                  >
                    <Bell className="h-4 w-4" />
                    Save hidden tags
                  </button>
                </div>
                {preferencesAuthority.phase === "loading" &&
                !preferencesAuthority.hasSnapshot ? (
                  <p className="mt-3 text-[12px] font-semibold text-[rgb(170,170,170)]">
                    Loading saved preferences…
                  </p>
                ) : null}
                {preferencesAuthority.phase === "error" ? (
                  <ProfileAuthorityNotice
                    hasSnapshot={preferencesAuthority.hasSnapshot}
                    message={
                      preferencesAuthority.error ?? "Preferences could not load."
                    }
                    onRetry={() => void refreshPreferences()}
                  />
                ) : null}
                {preferenceTagsAuthority.phase === "error" ? (
                  <ProfileAuthorityNotice
                    hasSnapshot={preferenceTagsAuthority.hasSnapshot}
                    message={
                      preferenceTagsAuthority.error ??
                      "Preference tags could not load."
                    }
                    onRetry={() => void refreshPreferences()}
                  />
                ) : null}
                {preferenceTagsAuthority.phase === "loading" &&
                !preferenceTagsAuthority.hasSnapshot ? (
                  <p className="mt-3 text-[12px] font-semibold text-[rgb(170,170,170)]">
                    Loading available tags…
                  </p>
                ) : null}
                {preferenceTags.length > 0 ? (
                  <div className="mt-4 border-t border-white/10 pt-3">
                    {/* 这里列的是「可以屏蔽的标签」，勾上才是屏蔽。原标题 "Muted tags"
                        会被读成「以下标签已被屏蔽」，而复选框默认全是空的。 */}
                    <p className="text-[12px] font-bold uppercase text-[rgb(114,113,112)]">
                      Hide tags
                    </p>
                    <p className="mt-1 text-[11px] font-medium leading-4 text-[rgb(114,113,112)]">
                      Tick a tag to keep it out of your recommendations.
                    </p>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      {preferenceTags.map((tag) => (
                        <label
                          className="flex min-h-9 items-center gap-2 rounded-[8px] bg-black/20 px-3 text-[12px] font-semibold text-white"
                          key={tag.slug}
                        >
                          <input
                            aria-label={`Mute ${tag.label}`}
                            checked={mutedTags.includes(tag.slug)}
                            className="h-4 w-4 accent-[rgb(253,95,194)]"
                            onChange={(event) => toggleMutedTag(tag.slug, event.target.checked)}
                            type="checkbox"
                          />
                          <span className="min-w-0 truncate">{tag.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
            <div
              className="scroll-mt-20 rounded-[14px] bg-[rgb(18,18,18)] p-4"
              data-testid="profile-account-management-panel"
              id="account-management"
            >
              <p className="text-[12px] font-bold uppercase text-[rgb(114,113,112)]">
                Account management
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  aria-label="Sign out all sessions"
                  className="inline-flex h-10 items-center gap-2 rounded-full bg-[rgb(36,36,36)] px-4 text-[13px] font-bold text-white"
                  onClick={signOutEverywhere}
                  type="button"
                >
                  <LogOut className="h-4 w-4" />
                  Sign out all sessions
                </button>
              </div>
              <label className="mt-4 block text-sm font-bold">Current password<input className="mt-2 w-full rounded-[10px] bg-[rgb(36,36,36)] px-3 py-3 text-sm" aria-label="Current account password" autoComplete="current-password" type="password" value={securityPassword} onChange={(event) => setSecurityPassword(event.target.value)} /></label>
              <p className="mt-2 text-sm leading-6 text-white/60">Confirm your password to change it, replace a recovery code or delete your account.</p>
              <label className="mt-3 block text-sm font-bold">New password<input className="mt-2 w-full rounded-[10px] bg-[rgb(36,36,36)] px-3 py-3 text-sm" aria-label="New account password" aria-describedby="profile-new-password-hint" autoComplete="new-password" maxLength={PASSWORD_MAX_LENGTH} type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
              <p className="mt-1 text-[12px] leading-5 text-white/50" id="profile-new-password-hint">{PASSWORD_HINT} Other sessions are signed out.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="rounded-full bg-[rgb(36,36,36)] px-4 py-3 text-sm font-bold disabled:opacity-40" type="button" disabled={securityPending || !securityPassword || !newPassword || !profileOwnerScope} onClick={changePassword}>Change password</button>
                <button className="rounded-full bg-[rgb(36,36,36)] px-4 py-3 text-sm font-bold disabled:opacity-40" type="button" disabled={securityPending || !securityPassword || !profileOwnerScope} onClick={generateRecoveryCode}>Generate new recovery code</button>
              </div>
              {accountStatus && (
                <p aria-live="polite" className="mt-3 text-[12px] font-semibold text-[rgb(170,170,170)]" data-testid="profile-account-status" role="status">
                  {accountStatus}
                </p>
              )}
              {savedRecoveryCode && savedRecoveryCode.ownerId === profileOwnerScope.replace(/^user:/, "") && <div className="mt-4"><RecoveryCodeCard key={savedRecoveryCode.code} code={savedRecoveryCode.code} ownerId={savedRecoveryCode.ownerId} /></div>}
              {ownerId && <AccountEmailVerification key={`email:${ownerId}`} ownerId={ownerId} fetcher={fetchForOwner} />}
              {ownerId && <AccountAgeVerification key={`age:${ownerId}`} ownerId={ownerId} fetcher={fetchForOwner} />}
              <label className="mt-4 block scroll-mt-20 text-[12px] font-bold uppercase text-[rgb(114,113,112)]" id="delete-account">
                Delete account
                <span className="mt-1 block text-[11px] font-medium normal-case leading-5 text-[rgb(154,153,152)]">
                  Access ends immediately and all sessions are signed out. Erasure begins after 30 days; this grace period does not provide self-service cancellation or restoration.
                </span>
                <span className="mt-2 block text-[12px] font-medium normal-case leading-6 text-white/65">Chats, memories, private characters, drafts and owned media are erased. Your published characters, posts and collections are removed from this service as erasure completes; copies already downloaded by other people cannot be recalled. Remaining dreamcoins and paid access become unusable, and deletion does not request a refund. Minimal de-identified transaction records and legally required evidence may be retained; an active retention requirement may delay erasure. You receive a private status link that works after logout. Interrupted work retries automatically.</span>
                <div className="mt-2 flex gap-2">
                  <input
                    aria-label="Delete confirmation"
                    className="min-w-0 flex-1 rounded-[10px] bg-[rgb(36,36,36)] px-3 text-[13px] normal-case text-white outline-none"
                    onChange={(event) => setDeleteConfirm(event.target.value)}
                    placeholder="Type DELETE"
                    value={deleteConfirm}
                  />
                  <button
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-[rgb(120,25,40)] px-4 text-[12px] font-black text-white disabled:opacity-40"
                    disabled={deleteConfirm !== "DELETE" || !securityPassword || securityPending || !profileOwnerScope}
                    onClick={requestAccountDeletion}
                    type="button"
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete
                  </button>
                </div>
              </label>
            </div>
          </div>
          </>
        )}
      </div>
    </section>
  );
}

function ProfileAuthorityNotice({
  hasSnapshot,
  message,
  onRetry,
}: Readonly<{
  hasSnapshot: boolean;
  message: string;
  onRetry: () => void;
}>) {
  return (
    <div
      className="mt-4 flex flex-wrap items-center gap-2 rounded-[12px] border border-[rgb(255,184,112)]/30 bg-[rgb(36,28,18)] px-4 py-3 text-[13px] font-semibold text-[rgb(255,184,112)]"
      role="alert"
    >
      <span>
        {message}
        {hasSnapshot ? " Showing the last loaded data." : ""}
      </span>
      <button
        className="rounded-full bg-white/10 px-3 py-1 text-[12px] font-black text-white"
        onClick={onRetry}
        type="button"
      >
        Retry
      </button>
    </div>
  );
}

function LibraryCard({
  collections,
  failedImageIds,
  imageLoading = "lazy",
  invalidPreviewImageIds,
  item,
  isPreset = false,
  onAddToCollection,
  onCreateCollection,
  onDelete,
  onDownload,
  onImageError,
  onInvalidImagePreview,
  onReport,
  showCharacterActions = false,
  onDuplicateCharacter,
  onStartChat,
  deleteConfirmMediaId,
  deleteConfirmCharacterId,
  onDeleteCharacter,
  onToggleVisibility,
}: Readonly<{
  collections?: MediaCollection[];
  failedImageIds: Set<string>;
  imageLoading?: "eager" | "lazy";
  invalidPreviewImageIds: Set<string>;
  item: LibraryItem;
  isPreset?: boolean;
  onAddToCollection?: (mediaAssetId: string, collectionId: string, publishMedia: boolean) => Promise<void>;
  onCreateCollection?: (
    mediaAssetId: string,
    input: { name: string; visibility: CollectionVisibility },
  ) => Promise<void>;
  onDelete: (id: string) => void;
  onDownload: (id: string) => void;
  onImageError: (id: string) => void;
  onInvalidImagePreview: (id: string) => void;
  onReport: (id: string) => void;
  showCharacterActions?: boolean;
  onDuplicateCharacter?: (id: string) => void;
  onStartChat?: (id: string) => void;
  deleteConfirmMediaId?: string | null;
  deleteConfirmCharacterId?: string | null;
  onDeleteCharacter?: (id: string) => void;
  onToggleVisibility?: (id: string, current?: string) => void;
}>) {
  const character = item.character;
  const { summary, title } = profileLibraryCardPresentation(item);
  const [collectionName, setCollectionName] = useState("");
  const [publishCollection, setPublishCollection] = useState(false);
  const [selectedCollectionId, setSelectedCollectionId] = useState("");
  const [publishMedia, setPublishMedia] = useState(false);
  const [collectionBusy, setCollectionBusy] = useState(false);
  // INTENT: 加入合集是低频操作；整套表单常驻每张卡，手机上的媒体库会被撑到九千多像素高。
  const [collectionOpen, setCollectionOpen] = useState(false);
  const contentType = item.contentType?.toLowerCase() ?? "";
  const isAudioItem =
    item.type === "voice" || item.type === "audio" || contentType.startsWith("audio/");
  const isVisualMediaItem = item.type === "image" || item.type === "video";
  const isMediaItem = isVisualMediaItem || isAudioItem;
  const source = item.thumbnailUrl ?? item.image ?? character?.image ?? item.url;
  const mediaUnavailable =
    (isVisualMediaItem && failedImageIds.has(item.id)) ||
    (isVisualMediaItem && invalidPreviewImageIds.has(item.id)) ||
    (isVisualMediaItem && source ? isBuiltInMediaPlaceholderUrl(source) : false) ||
    (isMediaItem && !source);
  const href =
    item.type === "pack" && typeof item.href === "string" && item.href.startsWith("/packs/")
      ? item.href
      : item.type === "group_chat"
      ? `/chat/groups/${encodeURIComponent(item.id)}`
      : item.type === "chat"
      ? `/chat/${encodeURIComponent(item.id)}`
      : isPreset
        ? `/generate?presetId=${encodeURIComponent(item.id)}`
        : character?.id
          ? `/characters/${character.id}`
          : isMediaItem
            ? undefined
            : `/characters/${item.id}`;
  const appealHref =
    showCharacterActions && !isMediaItem && isAppealableCharacterStatus(item.status)
      ? characterAppealHref(character?.id ?? item.id, title)
      : null;
  const confirmMediaDelete = isMediaItem && deleteConfirmMediaId === item.id;
  // 缩略图是 4:3 顶部裁切；原图 / 视频在站内大图查看里看全。
  const fullMediaUrl = isVisualMediaItem && !mediaUnavailable ? item.url ?? source : undefined;
  const [viewing, setViewing] = useState(false);
  const selectedCollection = collections?.find((collection) => collection.id === (selectedCollectionId || collections[0]?.id));
  const needsPublication = selectedCollection?.visibility === "public" && item.visibility !== "public_pack";

  async function createCollectionFromMedia() {
    if (!onCreateCollection) return;
    setCollectionBusy(true);
    await onCreateCollection(item.id, {
      name: collectionName,
      visibility: publishCollection ? "public" : "private",
    });
    setCollectionBusy(false);
    if (collectionName.trim()) setCollectionName("");
  }

  async function addToSelectedCollection() {
    if (!onAddToCollection) return;
    const collectionId = selectedCollectionId || collections?.[0]?.id || "";
    setCollectionBusy(true);
    await onAddToCollection(item.id, collectionId, needsPublication && publishMedia);
    setCollectionBusy(false);
    setPublishMedia(false);
  }

  const content = (
    <div className="overflow-hidden rounded-[14px] bg-[rgb(36,36,36)]" data-media-id={item.id}>
      {(source || isMediaItem) && (
        <div className="relative aspect-[4/3]">
          {mediaUnavailable ? (
            <div
              className="grid h-full place-items-center px-4 text-center text-[13px] font-semibold text-[rgb(170,170,170)]"
              data-testid="profile-media-unavailable"
            >
              <div className="flex flex-col items-center gap-2" data-testid="profile-media-preview-fallback">
                <ImageIcon className="h-5 w-5" />
                Preview unavailable
              </div>
            </div>
          ) : isAudioItem && source ? (
            <div className="flex h-full flex-col justify-center gap-4 px-4 text-white">
              <div className="flex items-center gap-2 text-[13px] font-black uppercase tracking-wide text-[rgb(220,220,220)]">
                <Volume2 className="h-4 w-4" />
                Voice clip
              </div>
              <audio
                aria-label="Profile voice clip"
                className="w-full"
                controls
                data-testid="profile-media-audio"
                preload="metadata"
              >
                <source src={source} type={item.contentType ?? "audio/mpeg"} />
                Audio playback is not supported.
              </audio>
            </div>
          ) : item.type === "video" && source ? (
            <VideoPreview
              className="h-full w-full object-cover object-top"
              // `source` prefers the thumbnail, which for a video is a poster image, not playable.
              item={{ url: item.url ?? source, thumbnailUrl: item.thumbnailUrl, contentType: item.contentType }}
              label="Profile video"
              testId="profile-media-video"
            />
          ) : source ? (
            <Image
              alt=""
              className="object-cover object-top"
              data-testid="profile-media-image"
              fill
              loading={imageLoading}
              onLoad={(event) => {
                const image = event.currentTarget;
                if (
                  image.naturalWidth <= 1 ||
                  image.naturalHeight <= 1 ||
                  isBlankImagePreview(image)
                ) {
                  onInvalidImagePreview(item.id);
                }
              }}
              onError={() => onImageError(item.id)}
              sizes="280px"
              src={source}
              unoptimized={isPrivateMediaUrl(source)}
            />
          ) : null}
          <LegacyTestAssetBadge isSynthetic={isMediaItem && item.isSynthetic} />
          {fullMediaUrl && item.type === "image" && (
            // Pointer shortcut only; the labelled "View image larger" button below is the keyboard path.
            <button aria-hidden="true" className="absolute inset-0 cursor-zoom-in" onClick={() => setViewing(true)} tabIndex={-1} type="button" />
          )}
        </div>
      )}
      <div className="p-4">
        <p className="text-[16px] font-black uppercase">{title}</p>
        {summary && (
          <p className="mt-2 line-clamp-2 text-[12px] font-medium leading-5 text-[rgb(170,170,170)]">
            {summary}
          </p>
        )}
        {isMediaItem && (
          <div className="mt-4 grid min-w-0 grid-cols-1 gap-3">
            <div className="flex gap-2">
              <button
                aria-label="Download media"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/30 text-white"
                onClick={() => onDownload(item.id)}
                type="button"
              >
                <Download className="h-4 w-4" />
              </button>
              {fullMediaUrl && (
                <button
                  aria-label={item.type === "video" ? "View video larger" : "View image larger"}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/30 text-white"
                  onClick={() => setViewing(true)}
                  title="View larger"
                  type="button"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
              )}
              {viewing && fullMediaUrl && (
                <MediaLightbox
                  media={{ type: item.type === "video" ? "video" : "image", url: fullMediaUrl, contentType: item.contentType, alt: title }}
                  onClose={() => setViewing(false)}
                />
              )}
              <button
                aria-label="Report media"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/30 text-white"
                onClick={() => onReport(item.id)}
                type="button"
              >
                <Flag className="h-4 w-4" />
              </button>
              <button
                aria-label={confirmMediaDelete ? "Confirm delete media" : "Delete media"}
                className={
                  confirmMediaDelete
                    ? "inline-flex h-9 items-center justify-center rounded-full bg-[rgb(170,20,45)] px-3 text-[12px] font-bold text-white"
                    : "inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/30 text-white"
                }
                onClick={() => onDelete(item.id)}
                type="button"
              >
                {confirmMediaDelete ? "Confirm delete" : <Trash2 className="h-4 w-4" />}
              </button>
            </div>
            <button
              aria-expanded={collectionOpen}
              className="inline-flex h-9 w-fit items-center gap-2 rounded-full bg-black/30 px-3 text-[12px] font-bold text-white"
              onClick={() => { setCollectionOpen((open) => !open); setPublishMedia(false); }}
              type="button"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              Add to collection
            </button>
            {collectionOpen && <div className="grid min-w-0 grid-cols-1 gap-3 rounded-[12px] border border-white/10 bg-black/20 p-3">
              {(collections?.length ?? 0) > 0 && (
                <div className="grid min-w-0 grid-cols-1 gap-2">
                  <div className="flex gap-2">
                    <select
                      aria-label="Existing collection"
                      className="min-w-0 flex-1 rounded-[10px] bg-[rgb(18,18,18)] px-3 text-[12px] font-semibold text-white outline-none"
                      onChange={(event) => { setSelectedCollectionId(event.target.value); setPublishMedia(false); }}
                      value={selectedCollectionId || collections?.[0]?.id || ""}
                    >
                      {collections?.map((collection) => (
                        <option key={collection.id} value={collection.id}>
                          {collection.name} ({collection.itemCount}) · {COLLECTION_VISIBILITY_LABELS[collection.visibility] ?? "private"}
                        </option>
                      ))}
                    </select>
                    <button
                      aria-label="Add media to collection"
                      className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-[rgb(46,46,46)] px-3 text-[12px] font-bold text-white disabled:opacity-50"
                      disabled={collectionBusy || (needsPublication && !publishMedia)}
                      onClick={() => void addToSelectedCollection()}
                      type="button"
                    >
                      Add
                    </button>
                  </div>
                  {needsPublication && <label className="flex items-start gap-2 text-[12px] leading-5 text-[rgb(220,220,220)]">
                    <input aria-label="Publish this media to Community" checked={publishMedia} className="mt-1 h-4 w-4 shrink-0 accent-[rgb(253,95,194)]" onChange={(event) => setPublishMedia(event.target.checked)} type="checkbox" />
                    <span>Publish this media to Community when adding it. Anyone can view it in this public collection.</span>
                  </label>}
                </div>
              )}
              <div className="grid min-w-0 grid-cols-1 gap-2">
                <input
                  aria-label="Collection name"
                  className="h-9 w-full min-w-0 rounded-[10px] bg-[rgb(18,18,18)] px-3 text-[12px] font-semibold text-white outline-none placeholder:text-[rgb(114,113,112)]"
                  onChange={(event) => setCollectionName(event.target.value)}
                  placeholder="New collection name"
                  value={collectionName}
                />
                <label className="flex items-center gap-2 text-[12px] font-semibold text-[rgb(220,220,220)]">
                  <input
                    aria-label="Publish collection to Community"
                    checked={publishCollection}
                    className="h-4 w-4 accent-[rgb(253,95,194)]"
                    onChange={(event) => setPublishCollection(event.target.checked)}
                    type="checkbox"
                  />
                  Publish to Community
                </label>
                <button
                  aria-label="Create collection from media"
                  className="inline-flex h-9 items-center justify-center rounded-full bg-white px-4 text-[12px] font-black text-[rgb(13,13,13)] disabled:opacity-50"
                  disabled={collectionBusy || !collectionName.trim()}
                  onClick={() => void createCollectionFromMedia()}
                  type="button"
                >
                  {collectionBusy ? "Saving..." : "Create collection"}
                </button>
              </div>
            </div>}
          </div>
        )}
      </div>
    </div>
  );

  const card = href ? <Link href={href}>{content}</Link> : content;

  // Created tab: let owners manage their own characters (US-PF-03). Actions sit OUTSIDE
  // the card Link so they remain clickable and don't nest interactive elements.
  if (showCharacterActions && !isMediaItem) {
    const confirmDelete = deleteConfirmCharacterId === item.id;
    return (
      <div>
        {card}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {item.status && (
            <span className="rounded-full bg-black/30 px-2 py-1 text-[11px] font-bold uppercase text-[rgb(170,170,170)]">
              {createdCharacterPublicationStatus({
                status: item.status,
                visibility: item.visibility,
                publicationState: item.publicationState,
              })}
            </span>
          )}
          {/* INTENT: 计数是别人聊了多少、赞了多少。私有角色的聊天只有本人，印出来会被读成「表现」。 */}
          {(item.visibility === "public" || item.visibility === "unlisted") && (
            <span className="text-[11px] font-bold text-[rgb(170,170,170)]" data-testid="created-character-performance">
              {item.chats ?? "0"} chats · {item.likes ?? "0"} likes
            </span>
          )}
          <button
            aria-label="Chat with character"
            className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3 text-[12px] font-black text-[rgb(13,13,13)]"
            onClick={() => onStartChat?.(character?.id ?? item.id)}
            type="button"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            Chat
          </button>
          <Link
            aria-label="Generate with character"
            className="inline-flex h-8 items-center gap-1 rounded-full bg-[rgb(253,95,194)] px-3 text-[12px] font-black text-[rgb(13,13,13)]"
            href={`/generate?characterId=${encodeURIComponent(character?.id ?? item.id)}`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Generate
          </Link>
          {/* CR-06: edits reuse the full Create wizard and save a new version. */}
          <Link
            aria-label="Edit character"
            className="inline-flex h-8 items-center gap-1 rounded-full bg-[rgb(46,46,46)] px-3 text-[12px] font-bold text-white"
            href={`/create?edit=${encodeURIComponent(character?.id ?? item.id)}`}
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </Link>
          <button
            className="inline-flex h-8 items-center gap-1 rounded-full bg-[rgb(46,46,46)] px-3 text-[12px] font-bold text-white"
            onClick={() => onToggleVisibility?.(item.id, item.visibility)}
            type="button"
          >
            {item.visibility === "public" || item.visibility === "unlisted" ? "Make private" : "Publish"}
          </button>
          <button
            aria-label="Duplicate character"
            className="inline-flex h-8 items-center gap-1 rounded-full bg-[rgb(46,46,46)] px-3 text-[12px] font-bold text-white"
            onClick={() => onDuplicateCharacter?.(item.id)}
            type="button"
          >
            <Copy className="h-3.5 w-3.5" />
            Duplicate
          </button>
          {appealHref && (
            <Link
              aria-label={`Appeal decision for ${title}`}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[rgb(46,46,46)] px-3 text-[12px] font-bold text-white hover:bg-[rgb(60,60,60)]"
              href={appealHref}
            >
              <Scale className="h-3.5 w-3.5" />
              Appeal
            </Link>
          )}
          <button
            aria-label={confirmDelete ? "Confirm delete character" : "Delete character"}
            className={
              confirmDelete
                ? "inline-flex h-8 items-center justify-center rounded-full bg-[rgb(170,20,45)] px-3 text-[12px] font-bold text-white"
                : "inline-flex h-8 w-8 items-center justify-center rounded-full bg-[rgb(120,25,40)] text-white"
            }
            onClick={() => onDeleteCharacter?.(item.id)}
            type="button"
          >
            {confirmDelete ? "Confirm delete" : <Trash2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    );
  }

  return card;
}

function isAppealableCharacterStatus(status?: string) {
  return status === "removed" || status === "rejected";
}

function characterAppealHref(characterId: string, title: string) {
  const safeTitle = title.trim().slice(0, 120) || characterId;
  const params = new URLSearchParams({
    appealTargetType: "character",
    appealTargetId: characterId,
    appealText: `Please review this character decision again. Character: ${safeTitle}.`,
  });
  return `/helpdesk?${params.toString()}#appeals`;
}
