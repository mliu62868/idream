"use client";

import { useAdminI18n } from "@/components/admin/i18n";
import Link from "next/link";
import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { StatusBadge } from "@/features/operations/WorkspaceUi";
import { cn } from "@/lib/utils";
import { characterHasNoUnpublishedChanges, characterHasPublishedRelease } from "./character-workspace-format";

const previewChangeLabels: Record<string, string> = {
  new_release: "First release",
  name: "Character name",
  description: "Description",
  persona: "Persona",
  opening: "Opening message",
  appearance: "Appearance",
  imageUrl: "Cover image",
  assetPack: "Image pack",
};

export function releasePreviewChangeSummary(changedFields: readonly string[], previouslyPublished = false) {
  return {
    firstRelease: !previouslyPublished && changedFields.includes("new_release"),
    labels: changedFields.map(
      (field) => field === "new_release" && previouslyPublished
        ? "New release"
        : previewChangeLabels[field] ?? field.replaceAll("_", " "),
    ),
  };
}

export function ReleaseChangeSummary({
  data,
}: {
  data: CharacterWorkspaceDetail;
}) {
  const { t } = useAdminI18n();
  const previouslyPublished = characterHasPublishedRelease(data);
  const summary = releasePreviewChangeSummary(data.preview.changedFields, previouslyPublished);
  const message = summary.firstRelease
    ? "First release — nothing is live yet."
    : summary.labels.length === 1
      ? "One change since the current release."
      : summary.labels.length
        ? "{count} areas differ from the current release."
        : "Draft matches the current release.";
  const baseline = data.preview.live ?? data.preview.comparison;
  const { draft, changedFields } = data.preview;
  const textChanges = baseline ? [
    { field: "name", before: baseline.name, after: draft.name },
    { field: "description", before: baseline.description, after: draft.description },
    { field: "opening", before: baseline.opening.firstMessage, after: draft.opening.firstMessage },
  ].filter(({ field }) => changedFields.includes(field)) : [];
  return (
    <section
      aria-labelledby="release-change-summary-title"
      className="rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4"
      data-testid="release-change-summary"
    >
      <h2 className="text-sm font-semibold" id="release-change-summary-title">
        {t("Release change summary")}
      </h2>
      <p className="mt-1 text-xs leading-5 text-[var(--ad-text-muted)]">
        {t(message, { count: summary.labels.length })}
      </p>
      {summary.labels.length ? (
        <div
          className="mt-3 flex flex-wrap gap-2"
          aria-label={t("Changed fields")}
        >
          {summary.labels.map((label) => (
            <StatusBadge key={label} tone="warn" value={label} />
          ))}
        </div>
      ) : null}
      {textChanges.length > 0 ? (
        <dl className="mt-3 grid gap-3">
          {textChanges.map(({ field, before, after }) => (
            <div className="border-t border-[var(--ad-border)] pt-3" key={field}>
              <dt className="text-xs font-semibold">{t(previewChangeLabels[field])}</dt>
              <dd className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                {([["Current release", before], ["Draft", after]] as const).map(([label, value]) => (
                  <div className="min-w-0 rounded-md bg-black/[0.04] p-2" key={label}>
                    <strong className="block text-xs text-[var(--ad-text-muted)]">{t(label)}</strong>
                    <p className="mt-1 whitespace-pre-wrap break-words">{typeof value === "string" ? value : t("Unavailable")}</p>
                  </div>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

export function PreviewDiff({ data }: { data: CharacterWorkspaceDetail }) {
  const { t } = useAdminI18n();
  const snapshots = [data.preview.live, data.preview.draft].filter(
    (item): item is NonNullable<typeof item> => Boolean(item),
  );
  const previewReady =
    data.project.draftAssetRouteAuthority.releaseReady &&
    data.preview.draft.assetPackReady;
  const draftAssetPackIsStale =
    data.project.draftAssetRouteAuthority.releaseBlockers.includes(
      "draft_asset_generation_route_stale",
    );
  if (characterHasNoUnpublishedChanges(data) && data.preview.live) {
    const liveRenderUrl = data.preview.live.renderUrl;
    return liveRenderUrl ? (
      <section aria-labelledby="real-renderer-preview-title">
        <h2 className="mb-3 font-semibold" id="real-renderer-preview-title">{t("Real user-surface renderer")}</h2>
        <iframe
          className="h-[760px] w-full rounded-xl border border-[var(--ad-border)] bg-[rgb(13,13,13)]"
          loading="lazy"
          sandbox="allow-scripts allow-same-origin"
          src={liveRenderUrl}
          title={t("{label} real frontend renderer", { label: t("Live") })}
        />
      </section>
    ) : null;
  }
  if (!previewReady) {
    return (
      <div className="space-y-5">
        <section
          aria-labelledby="launch-preview-next-action"
          className="flex flex-col gap-4 rounded-lg border border-[var(--ad-yellow-text)]/25 bg-[var(--ad-yellow-bg)] p-4 text-[var(--ad-yellow-text)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <h2 className="font-semibold" id="launch-preview-next-action">
              {t("Full launch preview is waiting for the image pack")}
            </h2>
            <p className="mt-1 max-w-2xl text-sm leading-6">
              {t(
                draftAssetPackIsStale
                  ? "Compare saved text below. Regenerate the stale image selections for the full launch preview."
                  : "Compare saved text below. Complete the cover, hero, and chat images for the full launch preview.",
              )}
            </p>
          </div>
          <Link
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md border border-current px-3 text-sm font-semibold"
            href={`/admin/characters/${data.character.id}?tab=assets`}
          >
            {t(
              draftAssetPackIsStale
                ? "Regenerate current image pack"
                : "Complete image assets",
            )}
          </Link>
        </section>

        <section aria-labelledby="blocked-preview-comparison">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold" id="blocked-preview-comparison">
              {t("Current and draft assets")}
            </h2>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {snapshots.map((snapshot) => {
              const cover = snapshot.assetPack.character_cover;
              // SPEC: 完成度只读服务端 journey 投影，不数 preview 快照的槽位。
              // INTENT: preview.draft.assetPack 没做路线过滤，数出来的「齐了」和上面那条
              // 「图池 0/3」告警来自两套口径，同一屏能并存两个互相打脸的结论。
              const missing = (
                snapshot.label === "Live"
                  ? data.journey.assetPack.live
                  : data.journey.assetPack.draft
              ).missingPurposes.length;
              return (
                <article
                  className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-3 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-3"
                  key={snapshot.label}
                >
                  <figure className="aspect-[4/5] overflow-hidden rounded-md bg-black/[0.04]">
                    {cover.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element -- operator blob URLs are not compatible with Next image optimization
                      <img
                        alt={t("{name} {snapshot}", {
                          name: snapshot.name,
                          snapshot: t(snapshot.label),
                        })}
                        className="h-full w-full object-cover"
                        src={cover.imageUrl}
                      />
                    ) : null}
                  </figure>
                  <div className="min-w-0">
                    <strong className="text-sm">{t(snapshot.label)}</strong>
                    <h3 className="mt-1 break-words font-semibold">{snapshot.name}</h3>
                    <p className="mt-1 text-xs text-[var(--ad-text-muted)]">
                      {missing === 0
                        ? t("Image pack complete")
                        : t("{count} image slots missing", { count: missing })}
                    </p>
                  </div>
                  <div className="col-span-2 border-t border-[var(--ad-border)] pt-3">
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{snapshot.description}</p>
                    <h4 className="mt-3 text-xs font-semibold text-[var(--ad-text-muted)]">{t("Opening message")}</h4>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6">{String(snapshot.opening.firstMessage ?? t("Unavailable"))}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </div>
    );
  }
  return (
    <div>
      {previewReady ? (
        <section aria-labelledby="real-renderer-preview-title">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-semibold" id="real-renderer-preview-title">
                {t("Real user-surface renderer")}
              </h2>
              <p className="mt-1 text-xs text-[var(--ad-text-muted)]">
                {t(
                  "Short-lived signed snapshots render in main without mutating Serving, chats, or assets.",
                )}
              </p>
            </div>
            <StatusBadge value="read only" />
          </div>
          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            {snapshots.map((snapshot) => (
              <article
                className="overflow-hidden rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)]"
                key={`renderer-${snapshot.label}`}
              >
                <div className="flex items-center justify-between border-b border-[var(--ad-border)] px-4 py-3">
                  <strong className="text-xs uppercase tracking-wide">
                    {t(snapshot.label)}
                  </strong>
                  <span className="text-xs text-[var(--ad-text-muted)]">
                    {t("Desktop + responsive mobile layout")}
                  </span>
                </div>
                {snapshot.renderUrl ? (
                  <iframe
                    className="h-[760px] w-full bg-[rgb(13,13,13)]"
                    loading="lazy"
                    sandbox="allow-scripts allow-same-origin"
                    src={snapshot.renderUrl}
                    title={t("{label} real frontend renderer", {
                      label: t(snapshot.label),
                    })}
                  />
                ) : (
                  <div className="p-6 text-sm text-[var(--ad-text-muted)]">
                    {snapshot.contentVersionId
                      ? t(
                          "Renderer unavailable: avatar, hero, and chat must each resolve to their exact operational asset.",
                        )
                      : t(
                          "Renderer unavailable until an immutable ContentVersion exists.",
                        )}
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      ) : null}
      <details className="mt-5 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)]">
        <summary className="cursor-pointer p-4 font-semibold">
          {t("Current and draft assets")}
        </summary>
        <div className="grid gap-4 border-t border-[var(--ad-border)] p-4 lg:grid-cols-2">
          {snapshots.map((snapshot) => (
            <article
              className={cn(
                "overflow-hidden rounded-xl border bg-[var(--ad-surface)]",
                snapshot.label === "Draft Preview"
                  ? "border-[var(--ad-yellow-text)]"
                  : "border-[var(--ad-border)]",
              )}
              key={snapshot.label}
            >
              <div className="border-b border-[var(--ad-border)] px-4 py-3 text-xs font-semibold uppercase tracking-wide">
                {t(snapshot.label)}
              </div>
              <div className="p-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  {(
                    [
                      ["character_cover", "Avatar / discovery", "aspect-[4/5]"],
                      ["character_hero", "Character hero", "aspect-video"],
                      ["character_chat", "Chat image", "aspect-[4/5]"],
                    ] as const
                  ).map(([purpose, label, aspect]) => {
                    const slot = snapshot.assetPack[purpose];
                    return (
                      <figure
                        className="overflow-hidden rounded-lg border border-[var(--ad-border)] bg-black/[0.04]"
                        key={purpose}
                      >
                        <div
                          className={cn(
                            "grid place-items-center overflow-hidden",
                            aspect,
                          )}
                        >
                          {slot.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element -- operator blob URLs are not compatible with Next image optimization
                            <img
                              alt={t("{name} {slot} {snapshot}", {
                                name: snapshot.name,
                                slot: t(label),
                                snapshot: t(snapshot.label),
                              })}
                              className="h-full w-full object-cover"
                              src={slot.imageUrl}
                            />
                          ) : (
                            <span className="px-3 text-center text-xs font-semibold text-[var(--ad-text-muted)]">
                              {slot.status === "missing"
                                ? t("{label} not selected", { label: t(label) })
                                : t("{label} unavailable", { label: t(label) })}
                            </span>
                          )}
                        </div>
                        <figcaption className="border-t border-[var(--ad-border)] px-3 py-2 text-[11px]">
                          <strong>{t(label)}</strong>
                          <span className="mt-0.5 block break-all text-[var(--ad-text-muted)]">
                            {slot.assetId ?? t("No asset ID")}
                          </span>
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
                <div className="mt-4">
                  <h3 className="text-lg font-semibold">{snapshot.name}</h3>
                  <p className="mt-2 text-sm leading-6 text-[var(--ad-text-muted)]">
                    {snapshot.description}
                  </p>
                  <h4 className="mt-5 text-xs font-semibold uppercase tracking-wide">
                    {t("Opening")}
                  </h4>
                  <p className="mt-2 text-sm">
                    {String(snapshot.opening.firstMessage ?? t("Unavailable"))}
                  </p>
                  <details className="mt-5 text-xs">
                    <summary className="cursor-pointer font-semibold">
                      {t("Immutable evidence")}
                    </summary>
                    <pre className="mt-2 overflow-auto whitespace-pre-wrap rounded bg-black/[0.04] p-3">
                      {JSON.stringify(
                        {
                          releaseId: snapshot.releaseId,
                          contentVersionId: snapshot.contentVersionId,
                          assetPack: snapshot.assetPack,
                          persona: snapshot.persona,
                          appearance: snapshot.appearance,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </div>
              </div>
            </article>
          ))}
        </div>
      </details>
    </div>
  );
}
