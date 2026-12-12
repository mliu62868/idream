import { completeSignupRecoveryCode } from "./signup-recovery";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { Prisma } from "@prisma/client";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import path from "node:path";
import {
  MAIN_TO_CHAT_EVENTS,
  redgraftLtx25VideoProductionRecipe,
  compileCharacterSoul,
  mockVideoMp4Bytes,
} from "@idream/shared";
import { FREE_DAILY_MESSAGES } from "@idream/shared/chat/limits";
import { videoSequenceDtoSchema, videoSequenceQuoteSchema, voiceClipQuoteSchema } from "@idream/shared/contracts";
import { resolveLocalBlobPath } from "@idream/shared/storage/local-blob";
import { hasPendingCompanionMemoryMutation } from "@/server/modules/chat/companion-memory-authority";
import { ACCOUNT_DELETION_GRACE_PERIOD_MS } from "@/server/account-deletion-authority";
import { generationFinalizationQueueNames } from "@/server/ai/generation-finalize-drain";
import {
  characterVisualProfileSnapshotHash,
  referenceSetSnapshotHash,
} from "@/server/modules/admin-v2/characters/release-snapshot";
import { jobQueue } from "@/server/jobs/queue";
import { prisma } from "@/server/lib/db";
import { characterContentHash } from "@/server/modules/admin-v2/shared/character-content-identity";
import { relationshipWorkspacePath } from "../../../chat/src/agent-runtime/workspace";
import { redeemCodeHash } from "@/server/lib/redeem-codes";
const accountErasureCompletionReceiptSource =
  "main.product_projection:chat.account_erasure_completion_v2";

test.beforeAll(async () => {
  await cleanupPublicE2EFixtures();
});

test.afterEach(async () => {
  await cleanupPublicE2EFixtures();
});

function uniqueEmail(tag: string) {
  return `e2e-ui-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@customer.invalid`;
}

function uniqueName(tag: string) {
  return `E2E ${tag} ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
}

test("collections expose every member, native video, public pagination, and owner-only removal", async ({ page, browser }, testInfo) => {
  const { email } = await startSignedInAdultSession(page, "collection-details");
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const id = `e2e-ui-collection-details-${suffix}`;
  const name = `E2E Mixed collection ${suffix}`;
  const mediaIds: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const mediaId = await seedDownloadableMedia(email);
    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId }, select: { storageKey: true } });
    await writeFile(resolveLocalBlobPath(asset.storageKey!), whitePng(64, 64));
    await prisma.mediaAsset.update({ where: { id: mediaId }, data: { width: 64, height: 64 } });
    mediaIds.push(mediaId);
  }
  // A one-frame mock validates downloads, but cannot prove native playback.
  // This fixture is CPU-generated testsrc, 3 seconds / 72 frames at 24 fps.
  mediaIds.push(await seedDownloadableVideoMedia(
    email,
    await readFile(path.join(process.cwd(), "src/e2e/fixtures/collection-playback.mp4")),
  ));
  await prisma.mediaAsset.updateMany({ where: { id: { in: mediaIds } }, data: { visibility: "public_pack" } });
  await prisma.mediaCollection.create({ data: {
    id, ownerId: user.id, name, visibility: "public",
    items: { create: mediaIds.map((mediaAssetId, sortOrder) => ({ mediaAssetId, sortOrder })) },
  } });
  const listIds = Array.from({ length: 21 }, (_, index) => `e2e-ui-collection-page-${suffix}-${String(index).padStart(2, "0")}`);
  for (const [index, collectionId] of listIds.entries()) await prisma.mediaCollection.create({ data: {
    id: collectionId, ownerId: user.id, name: `Paged collection ${index} ${suffix}`, visibility: "public",
    items: { create: { mediaAssetId: mediaIds[4]! } },
  } });
  const contentUrl = (mediaId: string, extension: string) => `/user-content/${Buffer.from(mediaId).toString("base64url")}/content.${extension}`;
  const href = `/community?collection=${encodeURIComponent(id)}`;
  await page.goto(`/feed?item=${encodeURIComponent(`collection:${id}`)}`);
  const feedCard = page.getByTestId("feed-collection-card").filter({ hasText: name });
  await expect(feedCard).toBeVisible();
  await feedCard.getByRole("link", { name: "View", exact: true }).click();
  const detail = page.getByRole("region", { name: "Collection details" });
  await expect(detail.getByTestId("collection-detail-item")).toHaveCount(12);
  const fifth = detail.locator(`img[src="${contentUrl(mediaIds[4]!, "png")}"]`);
  await fifth.scrollIntoViewIfNeeded();
  await expect.poll(() => fifth.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth === 64)).toBe(true);
  await detail.getByRole("button", { name: "Load more items" }).click();
  await expect(detail.getByTestId("collection-detail-item")).toHaveCount(13);
  const video = detail.locator("video");
  await expect(video).toHaveAttribute("src", contentUrl(mediaIds[12]!, "mp4"));
  await video.scrollIntoViewIfNeeded();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => Number.isFinite(element.duration) && element.duration > 0)).toBe(true);
  await video.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(1);
  const playback = await video.evaluate((element: HTMLVideoElement) => {
    element.pause();
    return { duration: element.duration, currentTime: element.currentTime, decodedFrames: element.getVideoPlaybackQuality().totalVideoFrames };
  });
  expect(playback.duration).toBeCloseTo(3, 2);

  const removed = page.waitForResponse((response) => response.request().method() === "DELETE"
    && new URL(response.url()).pathname === `/api/v1/media/collections/${id}/items/${mediaIds[4]}`);
  await detail.getByRole("button", { name: "Remove item 5 from collection", exact: true }).click();
  expect((await removed).status()).toBe(200);
  await expect(detail.locator(`[data-media-id="${mediaIds[4]}"]`)).toHaveCount(0);
  await expect.poll(() => prisma.mediaCollectionItem.count({ where: { collectionId: id, mediaAssetId: mediaIds[4] } })).toBe(0);
  expect(await prisma.mediaAsset.findUnique({ where: { id: mediaIds[4]! }, select: { deletedAt: true } })).toEqual({ deletedAt: null });
  expect(await prisma.mediaCollectionItem.count({ where: { collectionId: listIds[0], mediaAssetId: mediaIds[4] } })).toBe(1);
  await page.reload();
  await expect(detail.getByTestId("collection-detail-item")).toHaveCount(12);
  await expect(detail.locator(`[data-media-id="${mediaIds[4]}"]`)).toHaveCount(0);

  await page.goto("/profile?tab=media");
  await expect(page.locator(`[data-media-id="${mediaIds[4]}"]`)).toBeVisible();
  await page.getByRole("region", { name: "Your collections" }).getByRole("link").filter({ hasText: name }).click();
  await expect(detail.getByRole("heading", { name, exact: true })).toBeVisible();
  await detail.getByRole("link", { name: "All collections" }).click();
  const pageRequests: string[] = [];
  page.on("request", (request) => { const url = new URL(request.url()); if (url.pathname === "/api/v1/community/collections" && url.searchParams.has("cursor")) pageRequests.push(url.search); });
  const lastCard = page.getByTestId("community-collection-card").filter({ hasText: `Paged collection 0 ${suffix}` });
  for (let index = 0; index < 10 && await lastCard.count() === 0; index += 1) await page.getByRole("button", { name: "Show more collections", exact: true }).click();
  await expect(lastCard).toBeVisible();
  expect(pageRequests.length).toBeGreaterThan(0);

  const visitor = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const anonymous = await visitor.newPage();
    await anonymous.request.post("/api/v1/age-gate/accept", { data: { sourcePath: href } });
    await anonymous.goto(href);
    const publicDetail = anonymous.getByRole("region", { name: "Collection details" });
    await expect(publicDetail.getByTestId("collection-detail-item")).toHaveCount(12);
    await expect(publicDetail.getByRole("button", { name: "Save collection" })).toHaveCount(0);
    await expect(publicDetail.getByRole("button", { name: /Remove item/ })).toHaveCount(0);
  } finally { await visitor.close(); }
  await testInfo.attach("collection-consumption", { body: JSON.stringify({ collectionId: id, mediaIds, removedMediaId: mediaIds[4], playback, collectionPageRequests: pageRequests.length, fixture: "run-owned PNG and MP4 bytes; no model requests" }, null, 2), contentType: "application/json" });
});

test("creator profile paginates all 25 qualified public characters", async ({ page, browser }, testInfo) => {
  await startSignedInAdultSession(page, "creator-pagination-viewer");
  const prefix = `e2e-ui-creator-pages-${Date.now()}`;
  const owner = await prisma.user.create({ data: {
    id: `${prefix}-owner`, email: `${prefix}-owner@customer.invalid`, displayName: "E2E Paged Creator", dataClass: "customer",
  } });
  const ids = Array.from({ length: 25 }, (_, index) => `${prefix}-${String(index).padStart(2, "0")}`);
  for (const [index, id] of ids.entries()) {
    await prisma.character.create({ data: {
      id, creatorId: owner.id, name: `E2E Paged Companion ${String(index).padStart(2, "0")}`, age: 28,
      description: "A controlled public character for the creator pagination browser test.",
      source: "user", visibility: "public", status: "approved", appearance: {}, advancedDetails: {},
      createdAt: new Date("2030-01-01T00:00:00.000Z"),
    } });
    await seedStrictPublicCharacterAuthority({ characterId: id, ownerId: owner.id });
  }
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`/creators/${owner.id}`);
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  await expect(page.getByRole("heading", { level: 1, name: owner.displayName! })).toBeVisible();
  await expect(page.getByText("25 characters · 0 followers")).toBeVisible();
  const cards = page.locator(`a[href^="/characters/${prefix}-"]`);
  await expect(cards).toHaveCount(24);
  const moreResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === `/api/v1/creators/${owner.id}` && url.searchParams.has("cursor");
  }).then(async (response) => ({ status: response.status(), body: await response.json() }));
  await page.getByRole("button", { name: "Load more characters", exact: true }).click();
  const more = await moreResponse;
  expect(more.status).toBe(200);
  expect(more.body.data.characters.map((item: { id: string }) => item.id)).toEqual([ids[0]]);
  expect(more.body.data.nextCursor).toBeNull();
  await expect(cards).toHaveCount(25);
  const hrefs = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
  // Discovery links also carry their signed entry attribution as a query.
  expect(hrefs.map((href) => href?.split("?")[0])).toEqual([...ids].reverse().map((id) => `/characters/${id}`));
  expect(new Set(hrefs).size).toBe(25);
  await page.screenshot({ path: testInfo.outputPath("creator-all-25.png"), fullPage: true });
  await page.reload();
  await expect(cards).toHaveCount(24);
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "Load more characters", exact: true }).click();
  await expect(cards).toHaveCount(25);
  await page.locator(`a[href^="/characters/${ids[0]}"]`).click();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Paged Companion 00" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "E2E Paged Companion 00" })).toBeVisible();
  expect(await prisma.generationJob.count({ where: { userId: owner.id } })).toBe(0);
  expect(pageErrors).toEqual([]);
  await testInfo.attach("creator-pagination-evidence", { contentType: "application/json", body: JSON.stringify({
    browser: browser.version(), channel: testInfo.project.use.channel, ownerId: owner.id,
    qualifiedCharacters: 25, hrefs, lastPage: more.body.data, refresh: true, lastCharacterOpened: ids[0],
    generationRequests: 0, pageErrors,
  }, null, 2) });
});

test("roadmap paginates 13 ideas with persistent last-page voting and current status filters", async ({ page, browser }, testInfo) => {
  const { email } = await startSignedInAdultSession(page, "roadmap-pagination");
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  const prefix = `e2e-ui-roadmap-pages-${Date.now()}`;
  const ids = Array.from({ length: 13 }, (_, index) => `${prefix}-${String(index).padStart(2, "0")}`);
  await prisma.productFeedbackItem.createMany({ data: ids.map((id, index) => ({
    id, createdById: user.id, source: "user", title: `E2E Roadmap page idea ${String(index).padStart(2, "0")}`,
    description: "A controlled idea for real browser pagination and vote verification.", category: "feature", status: "under_review", voteCount: 0,
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
  })) });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/helpdesk");
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  const fixtureCards = page.getByTestId("feedback-items").locator("article").filter({ hasText: "E2E Roadmap page idea" });
  await expect(fixtureCards).toHaveCount(12);
  await page.getByRole("button", { name: "Load more ideas", exact: true }).click();
  await expect(fixtureCards).toHaveCount(13);
  const beforeVote = await fixtureCards.locator("h4").allTextContents();
  expect(beforeVote).toEqual(ids.map((_, index) => `E2E Roadmap page idea ${String(index).padStart(2, "0")}`).reverse());
  const last = fixtureCards.filter({ hasText: "E2E Roadmap page idea 00" });
  const voteResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/feedback/items/${ids[0]}/vote`)
    .then(async (response) => ({ status: response.status(), body: await response.json() }));
  await last.getByRole("button", { name: /Vote 0/ }).click();
  const vote = await voteResponse;
  expect(vote.status).toBe(200);
  expect(vote.body.data.item).toMatchObject({ id: ids[0], userVoted: true, voteCount: 1 });
  await expect(last.getByRole("button", { name: /Voted 1/ })).toHaveAttribute("aria-pressed", "true");
  expect(await fixtureCards.locator("h4").allTextContents()).toEqual(beforeVote);
  expect(await prisma.productFeedbackVote.count({ where: { userId: user.id, itemId: ids[0] } })).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("roadmap-all-13-voted.png"), fullPage: true });
  await page.getByRole("button", { name: "Refresh roadmap items" }).click();
  await expect(fixtureCards).toHaveCount(12);
  await page.getByRole("button", { name: "Load more ideas", exact: true }).click();
  await expect(fixtureCards).toHaveCount(13);
  await expect(last.getByRole("button", { name: /Voted 1/ })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(fixtureCards).toHaveCount(12);
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "Load more ideas", exact: true }).click();
  await expect(last.getByRole("button", { name: /Voted 1/ })).toHaveAttribute("aria-pressed", "true");
  // This fixture transition isolates public projection from the independently
  // covered Admin command workflow; the browser reads the same persisted row.
  await prisma.productFeedbackItem.update({ where: { id: ids[0] }, data: { status: "planned" } });
  await page.getByLabel("Roadmap status").selectOption("planned");
  await expect(fixtureCards).toHaveCount(1);
  await expect(last).toContainText("planned");
  await prisma.productFeedbackItem.update({ where: { id: ids[0] }, data: { status: "shipped" } });
  await page.getByRole("button", { name: "Refresh roadmap items" }).click();
  await expect(fixtureCards).toHaveCount(0);
  await page.getByLabel("Roadmap status").selectOption("shipped");
  await expect(fixtureCards).toHaveCount(1);
  await expect(last).toContainText("shipped");
  await expect(last.getByRole("button", { name: /Voted 1/ })).toHaveAttribute("aria-pressed", "true");
  expect(await prisma.productFeedbackItem.findUnique({ where: { id: ids[0] }, select: { voteCount: true, status: true } })).toEqual({ voteCount: 1, status: "shipped" });
  expect(await prisma.generationJob.count({ where: { userId: user.id } })).toBe(0);
  expect(pageErrors).toEqual([]);
  await testInfo.attach("roadmap-pagination-evidence", { contentType: "application/json", body: JSON.stringify({
    browser: browser.version(), channel: testInfo.project.use.channel, itemIds: ids, beforeVote,
    lastItemId: ids[0], vote: vote.body.data.item, refreshedAndReloaded: true,
    plannedThenShipped: true, onePersistedVote: true, generationRequests: 0, pageErrors,
  }, null, 2) });
});

function helpDeskResumeTarget(page: Page) {
  const next = new URL(page.url()).searchParams.get("next");
  expect(next).toMatch(/^\/helpdesk\?resume=[\w-]+$/);
  return next!;
}

async function waitForAuthWorkspaceReady(page: Page) {
  const readyForm = page
    .locator('form[data-auth-ready="true"]')
    .filter({ visible: true });
  await expect(readyForm).toHaveCount(1);
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
}

async function readyGlobalSearch(page: Page) {
  // The header is visible while restored access still makes its input inert.
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  const input = page.getByRole("searchbox", {
    name: "Search characters, guides, and generators",
  });
  await expect(input).toBeVisible();
  return input;
}

async function localStorageKeysStartingWith(page: Page, prefix: string) {
  return page.evaluate((storagePrefix) => {
    return Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index),
    ).filter(
      (key): key is string =>
        typeof key === "string" && key.startsWith(storagePrefix),
    );
  }, prefix);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function whitePng(width: number, height: number) {
  const rows = Array.from({ length: height }, () => {
    const row = Buffer.alloc(1 + width * 3, 255);
    row[0] = 0;
    return row;
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const chunk = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(chunk), 0);
  return Buffer.concat([length, chunk, crc]);
}

const pngCrcTable = new Uint32Array(256).map((_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return crc >>> 0;
});

function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = pngCrcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function internalToken() {
  return process.env.INTERNAL_TOKEN ?? "development-internal-token";
}

async function startSignedInAdultSession(page: Page, tag: string) {
  const email = uniqueEmail(tag);
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const signup = await page.request.post("/api/v1/auth/signup", {
    data: {
      email,
      password: "Fixture-pass-1004",
      name: `E2E ${tag}`,
    },
  });
  expect(signup.ok(), await signup.text()).toBeTruthy();
  return { email };
}

async function seedLegacyPlaceholderMedia(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const id = `e2e-ui-legacy-media-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  await prisma.mediaAsset.create({
    data: {
      id,
      ownerId: user.id,
      type: "image",
      url: "/images/ourdream/card-sarah-mercer.webp",
      thumbnailUrl: "/images/ourdream/card-sarah-mercer.webp",
      prompt: "legacy generated media without stored output",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, legacyPlaceholder: true },
    },
  });
  return id;
}

async function seedCreatedCharacterForStatus(email: string, status: "removed" | "rejected") {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const characterId = `e2e-ui-created-appeal-${status}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const characterName = uniqueName(`Created ${status} appeal`);
  await prisma.character.create({
    data: {
      id: characterId,
      creatorId: user.id,
      name: characterName,
      age: 25,
      description: `E2E ${status} created character used to verify direct creator appeal entry.`,
      visibility: "public",
      status,
      appearance: {},
      advancedDetails: {},
    },
  });
  await prisma.characterStats.create({ data: { characterId } });
  const report = await prisma.contentReport.create({
    data: { reporterId: user.id, targetType: "character", targetId: characterId, category: "quality", status: "resolved" },
  });
  const decision = await prisma.moderationReview.create({
    data: { reportId: report.id, reviewerId: "seed-admin-user", decision: status === "removed" ? "remove" : "reject", notes: "Existing creator decision for appeal recovery." },
  });
  return { characterId, characterName, userId: user.id, decisionId: decision.id };
}

async function seedRedeemCode(code: string, dreamcoins: number) {
  const codeHash = redeemCodeHash(code);
  await prisma.redeemCode.upsert({
    where: { codeHash },
    update: { reward: { dreamcoins }, status: "active" },
    create: {
      id: code,
      codeHash,
      reward: { dreamcoins },
      status: "active",
    },
  });
}

async function seedDownloadableMedia(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const id = `e2e-ui-profile-media-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const storageKey = `e2e/profile/${id}.png`;
  const target = resolveLocalBlobPath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, whitePng(1, 1));
  await prisma.mediaAsset.create({
    data: {
      id,
      ownerId: user.id,
      type: "image",
      url: `/user-content/${Buffer.from(id, "utf8").toString("base64url")}/content.png`,
      thumbnailUrl: null,
      storageKey,
      contentType: "image/png",
      width: 1,
      height: 1,
      prompt: "profile downloadable media",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, providerKey: storageKey },
    },
  });
  return id;
}

async function seedBlankProfileMedia(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const id = `e2e-ui-profile-blank-media-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const storageKey = `e2e/profile/${id}.png`;
  const target = resolveLocalBlobPath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, whitePng(16, 16));
  await prisma.mediaAsset.create({
    data: {
      id,
      ownerId: user.id,
      type: "image",
      url: `/user-content/${Buffer.from(id, "utf8").toString("base64url")}/content.png`,
      thumbnailUrl: null,
      storageKey,
      contentType: "image/png",
      width: 16,
      height: 16,
      prompt: "blank profile media for preview fallback regression",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, providerKey: storageKey, blankPreview: true },
    },
  });
  return id;
}

async function seedProfileMutedTagFixture(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const tag = await prisma.tag.upsert({
    where: { slug: "slow-burn" },
    update: { label: "Slow Burn" },
    create: {
      id: `e2e-ui-profile-tag-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      slug: "slow-burn",
      label: "Slow Burn",
      category: "mood",
    },
  });
  const characterId = `e2e-ui-profile-muted-tag-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  await prisma.character.create({
    data: {
      id: characterId,
      creatorId: user.id,
      name: uniqueName("profile muted tag"),
      age: 25,
      description: "seeded for Profile muted tag preferences",
      visibility: "public",
      status: "approved",
      style: "realistic",
      gender: "female",
      appearance: {},
      advancedDetails: {},
      tags: { create: { tagId: tag.id } },
      stats: {
        create: {
          chatsCount: 25,
          likesCount: 25,
        },
      },
    },
  });
  return tag.slug;
}

async function seedCommunityCampaigns(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const titles = [`Community Campaign A ${suffix}`, `Community Campaign B ${suffix}`];
  for (const [index, title] of titles.entries()) {
    const mediaId = `e2e-ui-community-campaign-media-${suffix}-${index}`;
    await prisma.mediaAsset.create({
      data: {
        id: mediaId,
        ownerId: user.id,
        type: "image",
        url: index === 0
          ? "/images/ourdream/card-sarah-mercer.webp"
          : "/images/ourdream/promo-card-female.webp",
        thumbnailUrl: index === 0
          ? "/images/ourdream/card-sarah-mercer.webp"
          : "/images/ourdream/promo-card-female.webp",
        visibility: "unlisted",
        safetyStatus: "passed",
        metadata: { e2e: true },
      },
    });
    await prisma.mediaAssetPlacement.create({
      data: {
        id: `e2e-ui-community-campaign-placement-${suffix}-${index}`,
        mediaAssetId: mediaId,
        slot: "campaign",
        targetType: "campaign",
        targetId: `e2e-ui-community-campaign-${suffix}`,
        status: "published",
        publishedAt: new Date(Date.now() + index),
        createdById: user.id,
        verificationState: "passed",
        verifiedAt: new Date(Date.now() + index),
        metadata: {
          ctaLabel: "Open Community",
          eyebrow: "Featured",
          href: "/community",
          title,
        },
      },
    });
  }
  return { firstTitle: titles[1], secondTitle: titles[0] };
}

async function seedOwnedIdentityMedia(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const characterId = `e2e-ui-owned-gallery-character-${suffix}`;
  const characterName = `E2E Owned Gallery ${suffix}`;
  const mediaId = `e2e-ui-owned-gallery-media-${suffix}`;
  const storageKey = `e2e/generate/${mediaId}.png`;
  const target = resolveLocalBlobPath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, whitePng(1, 1));
  const character = await prisma.character.create({
    data: {
      id: characterId,
      creatorId: user.id,
      name: characterName,
      age: 25,
      description: "Owned character used to verify Gallery identity actions.",
      visibility: "private",
      status: "approved",
      appearance: {},
      advancedDetails: {},
    },
  });
  const soul = compileCharacterSoul({
    name: character.name,
    age: character.age,
    gender: character.gender ?? "female",
    characterPromise: character.description,
    detailsMarkdown: "Warm, attentive, and playful in conversation.",
  });
  if (!soul.ok) throw new Error("Owned E2E Character Soul must compile");
  const openingSnapshot = { firstMessage: "Welcome back. How is your day going?" };
  const content = await prisma.characterContentVersion.create({ data: {
    characterId,
    version: 1,
    // Chat-sourced Generate re-derives this hash; a fixture-only formula would
    // make the frozen chat content look tampered.
    contentHash: characterContentHash({
      personaSnapshot: soul.snapshot,
      openingSnapshot,
      appearanceSnapshot: {},
    }),
    personaSnapshot: soul.snapshot as unknown as Prisma.InputJsonValue,
    openingSnapshot,
    appearanceSnapshot: {},
    sourceType: "playwright",
  } });
  await prisma.character.update({ where: { id: characterId }, data: { currentContentVersionId: content.id } });
  await prisma.characterStats.create({ data: { characterId } });
  await prisma.mediaAsset.create({
    data: {
      id: mediaId,
      ownerId: user.id,
      characterId,
      type: "image",
      url: `/user-content/${Buffer.from(mediaId, "utf8").toString("base64url")}/content.png`,
      thumbnailUrl: null,
      storageKey,
      contentType: "image/png",
      width: 1,
      height: 1,
      prompt: "owned character media for Gallery identity action regression",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, providerKey: storageKey },
    },
  });
  return { characterId, characterName, mediaId };
}

async function seedOwnedCharacterGenerationAuthority(email: string) {
  const character = await seedOwnedIdentityMedia(email);
  const visualProfileId = `${character.characterId}:visual-profile`;
  const referenceSetRevisionId = `${character.characterId}:reference-set`;
  const visualProfile = {
    id: visualProfileId,
    characterId: character.characterId,
    version: 1,
    status: "active",
    style: "realistic",
    identityPrompt: `Stable identity for ${character.characterName}`,
    negativeIdentityPrompt:
      "different face, different hairstyle, identity drift",
    faceTraits: {},
    hairTraits: {},
    bodyTraits: {},
    signatureTraits: {},
    styleTraits: { style: "realistic" },
    anchorAssetIds: [character.mediaId],
    adapterRefs: {},
    evidenceState: "qualified",
    createdFrom: "playwright_chat_variation_authority",
  } satisfies Prisma.CharacterVisualProfileUncheckedCreateInput;
  await prisma.character.update({
    where: { id: character.characterId },
    data: { imageAssetId: character.mediaId },
  });
  await prisma.characterVisualProfile.create({
    data: {
      ...visualProfile,
      immutableHash: characterVisualProfileSnapshotHash(visualProfile),
    },
  });
  const referenceSnapshot = {
    visualProfileId,
    revision: 1,
    selectorVersion: "playwright-v1",
    references: [
      {
        mediaAssetId: character.mediaId,
        position: 0,
        role: "primary_face",
        weight: 1,
      },
    ],
  };
  await prisma.referenceSetRevision.create({
    data: {
      id: referenceSetRevisionId,
      visualProfileId,
      revision: 1,
      status: "active",
      selectorVersion: referenceSnapshot.selectorVersion,
      snapshotHash: referenceSetSnapshotHash(referenceSnapshot),
      createdFrom: "playwright_chat_variation_authority",
      references: {
        create: referenceSnapshot.references.map((reference) => ({
          ...reference,
          selectionReason: "Playwright canonical chat variation identity anchor",
        })),
      },
    },
  });
  return {
    ...character,
    visualProfileId,
    referenceSetRevisionId,
  };
}

async function seedBlankGalleryMedia(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const mediaId = `e2e-ui-blank-gallery-media-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const storageKey = `e2e/generate/${mediaId}.png`;
  const target = resolveLocalBlobPath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, whitePng(16, 16));
  await prisma.mediaAsset.create({
    data: {
      id: mediaId,
      ownerId: user.id,
      type: "image",
      url: `/user-content/${Buffer.from(mediaId, "utf8").toString("base64url")}/content.png`,
      thumbnailUrl: null,
      storageKey,
      contentType: "image/png",
      width: 16,
      height: 16,
      prompt: "blank gallery media for preview fallback regression",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, providerKey: storageKey, blankPreview: true },
    },
  });
  return mediaId;
}

async function ensureGenerationPreset(
  id: string,
  type: "background" | "pose" | "outfit" | "mode",
  label: string,
  controls: Record<string, string>,
  scope: "built_in" | "community" = "built_in",
) {
  await prisma.generationPreset.upsert({
    where: { id },
    update: {
      scope,
      type,
      label,
      controls,
      visibility: "public",
      status: "active",
    },
    create: {
      id,
      scope,
      type,
      label,
      controls,
      visibility: "public",
      status: "active",
    },
  });
}

async function seedDownloadableVideoMedia(email: string, bytes: Uint8Array = mockVideoMp4Bytes()) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const id = `e2e-ui-profile-video-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const storageKey = `e2e/profile/${id}.mp4`;
  const target = resolveLocalBlobPath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  await prisma.mediaAsset.create({
    data: {
      id,
      ownerId: user.id,
      type: "video",
      url: `/user-content/${Buffer.from(id, "utf8").toString("base64url")}/content.mp4`,
      thumbnailUrl: null,
      storageKey,
      contentType: "video/mp4",
      prompt: "profile downloadable video media",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, providerKey: storageKey },
    },
  });
  return id;
}

async function seedCompletedChatImageAttachment(input: {
  email: string;
  sessionId: string;
  messageId: string;
  characterId: string;
  fixture?: "valid" | "blank";
}) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email: input.email },
    select: { id: true },
  });
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const mediaId = `e2e-ui-chat-image-media-${suffix}`;
  const attachmentId = `e2e-ui-chat-image-attachment-${suffix}`;
  const generationJobId = `e2e-ui-chat-image-job-${suffix}`;
  const fixture = input.fixture ?? "valid";
  const contentType = fixture === "blank" ? "image/png" : "image/jpeg";
  const extension = fixture === "blank" ? "png" : "jpg";
  const storageKey = `e2e/chat/${mediaId}.${extension}`;
  const target = resolveLocalBlobPath(storageKey);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    fixture === "blank"
      ? whitePng(16, 16)
      : await readFile(
          path.resolve(
            process.cwd(),
            "public",
            "images",
            "ourdream",
            "card-sarah-mercer.webp",
          ),
        ),
  );
  const mediaUrl =
    `/user-content/${Buffer.from(mediaId, "utf8").toString("base64url")}/content.${extension}`;
  await prisma.generationJob.create({
    data: {
      id: generationJobId,
      userId: user.id,
      characterId: input.characterId,
      mode: "image",
      controls: {},
      presetIds: [],
      outputCount: 1,
      status: "completed",
      sourceType: "chat_image",
      sourceId: attachmentId,
    },
  });
  await prisma.mediaAsset.create({
    data: {
      id: mediaId,
      ownerId: user.id,
      sourceJobId: generationJobId,
      characterId: input.characterId,
      type: "image",
      url: mediaUrl,
      thumbnailUrl: fixture === "blank" ? null : mediaUrl,
      storageKey,
      contentType,
      width: fixture === "blank" ? 16 : 512,
      height: fixture === "blank" ? 16 : 640,
      prompt: fixture === "blank" ? "E2E blank completed chat image" : "E2E completed chat image",
      visibility: "private",
      safetyStatus: "passed",
      metadata: { e2e: true, fixture: `completed-chat-image-${fixture}` },
    },
  });
  const turn = await prisma.chatTurn.findFirstOrThrow({
    where: { sessionId: input.sessionId, assistantMessageId: input.messageId },
    select: { id: true, attempt: true },
  });
  await prisma.chatTurnAttachment.create({
    data: {
      id: attachmentId,
      turnId: turn.id,
      kind: "generated_image",
      status: "completed",
      generationJobId,
      mediaAssetId: mediaId,
      promptHint:
        fixture === "blank"
          ? "E2E blank in-character image from this chat moment"
          : "E2E completed in-character image from this chat moment",
      width: fixture === "blank" ? 16 : 512,
      height: fixture === "blank" ? 16 : 640,
      metadata: { e2e: true, fixture: `completed-chat-image-${fixture}`, costDreamcoins: 5, attempt: turn.attempt },
    },
  });
  return { attachmentId, mediaId };
}

async function grantVoicePlayback(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  await prisma.entitlement.upsert({
    where: { userId_key: { userId: user.id, key: "voice_enabled" } },
    update: { value: true, source: "test", expiresAt: null },
    create: { userId: user.id, key: "voice_enabled", value: true, source: "test" },
  });
  await prisma.entitlement.upsert({
    where: { userId_key: { userId: user.id, key: "voice_minutes" } },
    update: { value: 30, source: "test", expiresAt: null },
    create: { userId: user.id, key: "voice_minutes", value: 30, source: "test" },
  });
  return user.id;
}

async function seedCompletedVoiceChat(page: Page, characterId: string) {
  const response = await page.request.post("/api/v1/chat/sessions", {
    data: { characterId, title: "Voice playback fixture" },
  });
  expect(response.ok()).toBe(true);
  const payload = await response.json() as { data: { session: { id: string } } };
  const sessionId = payload.data.session.id;
  const session = await prisma.recentChat.findUniqueOrThrow({ where: { sessionId } });
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const userMessageId = `e2e-ui-voice-user-${suffix}`;
  const assistantMessageId = `e2e-ui-voice-assistant-${suffix}`;
  const assistantText =
    "Here is a calm voice playback fixture for the browser. It should become playable and stay tied to this assistant turn.";
  const now = new Date();
  await prisma.chatTurn.create({
    data: {
      id: `e2e-ui-voice-turn-${suffix}`,
      sessionId,
      idempotencyKey: `e2e-ui-voice-${suffix}`,
      requestHash: `e2e-ui-voice-${suffix}`,
      userMessageId,
      assistantMessageId,
      userContent: "Read this reply aloud.",
      userStatus: "sent",
      assistantContent: assistantText,
      assistantStatus: "sent",
      model: "e2e-fixture",
      memoryEnabled: session.memoryEnabled,
      characterContentVersionId: session.characterContentVersionId,
      characterReleaseId: session.characterReleaseId,
      characterVisualProfileId: session.characterVisualProfileId,
      characterVisualProfileVersion: session.characterVisualProfileVersion,
      terminalAt: now,
      createdAt: new Date(now.getTime() - 1_000),
    },
  });
  return { assistantMessageId, assistantText, sessionId };
}

async function seedChatDailyQuotaAtLimit(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const now = new Date();
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const sessionId = `e2e-ui-chat-quota-session-${suffix}`;
  await prisma.recentChat.create({
    data: {
      sessionId,
      userId: user.id,
      characterId: "melissa-burke",
      title: "Quota fixture",
      activeKey: `${user.id}:melissa-burke`,
      lastMessageAt: now,
    },
  });
  await prisma.chatTurn.createMany({
    data: Array.from({ length: FREE_DAILY_MESSAGES }, (_, index) => ({
      id: `e2e-ui-chat-quota-turn-${suffix}-${index}`,
      sessionId,
      idempotencyKey: `e2e-ui-chat-quota-${suffix}-${index}`,
      requestHash: `e2e-ui-chat-quota-${suffix}-${index}`,
      userMessageId: `e2e-ui-chat-quota-user-${suffix}-${index}`,
      assistantMessageId: `e2e-ui-chat-quota-assistant-${suffix}-${index}`,
      userContent: `quota fixture ${index}`,
      userStatus: "sent",
      assistantContent: `quota reply ${index}`,
      assistantStatus: "sent",
      memoryEnabled: true,
      terminalAt: now,
      createdAt: now,
    })),
  });
  // The allowance authority survives transcript deletion; old transcript rows alone do not consume quota.
  await prisma.chatTurnUsageFact.createMany({
    data: Array.from({ length: FREE_DAILY_MESSAGES }, (_, index) => ({
      turnId: `e2e-ui-chat-quota-turn-${suffix}-${index}`,
      userId: user.id,
      productDay: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
    })),
  });
  return user.id;
}

async function clearDreamcoins(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  await prisma.dreamcoinLedger.deleteMany({ where: { userId: user.id } });
  return user.id;
}

async function seedGenerationRecoveryJobs(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const failedJobId = `e2e-ui-generate-failed-${suffix}`;
  const blockedJobId = `e2e-ui-generate-blocked-${suffix}`;
  await prisma.generationJob.createMany({
    data: [
      {
        id: failedJobId,
        userId: user.id,
        mode: "image",
        outputCount: 1,
        status: "failed",
        costDreamcoins: 5,
        controls: {},
        presetIds: [],
        errorCode: "provider_timeout",
        createdAt: new Date(Date.now() - 2_000),
      },
      {
        id: blockedJobId,
        userId: user.id,
        mode: "image",
        outputCount: 1,
        status: "blocked",
        costDreamcoins: 5,
        controls: {},
        presetIds: [],
        errorCode: "request_blocked",
        createdAt: new Date(Date.now() - 1_000),
      },
    ],
  });
  return { blockedJobId, failedJobId };
}

function chatFsRoot() {
  const configuredRoot = process.env.CHAT_FS_ROOT;
  if (
    process.env.PLAYWRIGHT_E2E !== "1" ||
    !configuredRoot ||
    !path.isAbsolute(configuredRoot) ||
    !path.basename(configuredRoot).startsWith("playwright-chat-")
  ) {
    throw new Error(
      "Managed Playwright CHAT_FS_ROOT is required; refusing the ambient chat file store",
    );
  }
  return path.resolve(configuredRoot);
}

async function fileExists(target: string) {
  try {
    await readFile(target);
    return true;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

async function seedCanonicalRelationshipFile(userId: string, characterId: string) {
  const dir = relationshipWorkspacePath(path.join(chatFsRoot(), "companion-memory"), userId, characterId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "purge-sentinel.txt");
  await writeFile(file, "Canonical relationship data that must disappear after confirmed memory clear.\n");
  return file;
}

async function cleanupPublicE2EFixtures() {
  const fixtureCharacters = await prisma.character.findMany({
    where: {
      OR: [
        { id: { startsWith: "e2e-ui-" } },
        { name: { startsWith: "E2E " } },
        { name: { startsWith: "Dreamer " } },
        { description: { contains: "seeded for Explore UI filtering" } },
        { description: { contains: "used to verify community dreamer profile reporting" } },
        { creator: { is: { email: { startsWith: "e2e-ui-" } } } },
      ],
    },
    select: {
      id: true,
      creatorId: true,
    },
  });

  const now = new Date();
  const characterIds = fixtureCharacters.map((character) => character.id);
  const e2eUsers = await prisma.user.findMany({
    where: { email: { startsWith: "e2e-ui-" } },
    select: { id: true },
  });
  await cleanupChatDatabaseFixtures(e2eUsers.map((user) => user.id));
  const creatorIds = [
    ...new Set([
      ...fixtureCharacters
        .map((character) => character.creatorId)
        .filter((creatorId): creatorId is string => Boolean(creatorId)),
      ...e2eUsers.map((user) => user.id),
    ]),
  ];
  const generationJobs =
    creatorIds.length > 0
      ? await prisma.generationJob.findMany({
          where: { userId: { in: creatorIds } },
          select: { id: true },
        })
      : [];
  const mediaAssets =
    creatorIds.length > 0
      ? await prisma.mediaAsset.findMany({
          where: { ownerId: { in: creatorIds } },
          select: { id: true, storageKey: true },
        })
      : [];
  const mediaCollections =
    creatorIds.length > 0
      ? await prisma.mediaCollection.findMany({
          where: { ownerId: { in: creatorIds } },
          select: { id: true },
        })
      : [];
  const generationJobIds = generationJobs.map((job) => job.id);
  const mediaAssetIds = mediaAssets.map((asset) => asset.id);
  const mediaCollectionIds = mediaCollections.map((collection) => collection.id);

  if (characterIds.length > 0) {
    await prisma.characterSubmission.deleteMany({
      where: { characterId: { in: characterIds } },
    });
  }

  await Promise.all(
    generationJobIds.flatMap((jobId) => [
      jobQueue.removeByDedupePrefix(`generation:${jobId}`, [...generationFinalizationQueueNames]),
      jobQueue.removeByDedupePrefix(`generation-finalize:${jobId}:`, [...generationFinalizationQueueNames]),
    ]),
  );

  const contentReportTargets = [
    ...(characterIds.length > 0 ? [{ targetId: { in: characterIds } }] : []),
    ...(mediaAssetIds.length > 0 ? [{ targetId: { in: mediaAssetIds } }] : []),
    ...(mediaCollectionIds.length > 0
      ? [{ targetId: { in: mediaCollectionIds } }, { targetId: { in: mediaCollectionIds.map((id) => `collection:${id}`) } }]
      : []),
    ...(creatorIds.length > 0
      ? [{ targetType: "user_profile", targetId: { in: creatorIds } }]
      : []),
  ];
  if (contentReportTargets.length > 0) {
    const reportIds = await prisma.contentReport.findMany({
      where: { OR: contentReportTargets },
      select: { id: true },
    });
    if (reportIds.length > 0) {
      await prisma.moderationReview.deleteMany({
        where: { reportId: { in: reportIds.map((report) => report.id) } },
      });
    }
    await prisma.contentReport.deleteMany({ where: { OR: contentReportTargets } });
  }

  await Promise.all(
    e2eUsers.flatMap((user) => [
      rm(path.join(chatFsRoot(), "mem", user.id), { recursive: true, force: true }),
      rm(path.join(chatFsRoot(), "sessions", user.id), { recursive: true, force: true }),
    ]),
  );
  await Promise.all(
    mediaAssets.flatMap((asset) =>
      asset.storageKey
        ? [rm(resolveLocalBlobPath(asset.storageKey), { force: true })]
        : [],
    ),
  );

  const moderationTargets = [
    ...(characterIds.length > 0 ? [{ targetId: { in: characterIds } }] : []),
    ...(mediaAssetIds.length > 0 ? [{ targetId: { in: mediaAssetIds } }] : []),
    ...(mediaCollectionIds.length > 0
      ? [{ targetId: { in: mediaCollectionIds } }, { targetId: { in: mediaCollectionIds.map((id) => `collection:${id}`) } }]
      : []),
    ...(generationJobIds.length > 0 ? [{ targetId: { in: generationJobIds } }] : []),
  ];
  if (moderationTargets.length > 0) {
    await prisma.moderationEvent.deleteMany({ where: { OR: moderationTargets } });
  }
  if (mediaAssetIds.length > 0) {
    await prisma.characterVisualReferenceSnapshot.deleteMany({
      where: { mediaAssetId: { in: mediaAssetIds } },
    });
  }

  if (characterIds.length > 0) {
    await prisma.character.updateMany({
      where: { id: { in: characterIds } },
      data: {
        visibility: "private",
        status: "removed",
        deletedAt: now,
      },
    });
  }

  if (creatorIds.length === 0) return;
  await prisma.productFeedbackVote.deleteMany({
    where: { userId: { in: creatorIds } },
  });
  await prisma.productFeedbackItem.deleteMany({
    where: {
      OR: [{ createdById: { in: creatorIds } }, { title: { startsWith: "E2E " } }],
    },
  });
  await prisma.analyticsEvent.deleteMany({
    where: {
      OR: [
        { userId: { in: creatorIds } },
        { anonymousId: { startsWith: "e2e-ui-" } },
      ],
    },
  });
  await prisma.user.deleteMany({
    where: {
      id: { in: creatorIds },
      email: { startsWith: "e2e-ui-" },
    },
  });
}

async function cleanupChatDatabaseFixtures(userIds: string[]) {
  if (userIds.length === 0) return;
  await prisma.recentChat.deleteMany({ where: { userId: { in: userIds } } });
}

test("help desk submits a tracked support request", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "helpdesk");
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await prisma.user.update({ where: { id: user.id }, data: { dataClass: "customer" } });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  let failFeedbackListRequest = true;
  await page.route("**/api/v1/feedback/items", async (route) => {
    if (route.request().method() !== "GET" || !failFeedbackListRequest) {
      await route.continue();
      return;
    }
    failFeedbackListRequest = false;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: { message: "forced roadmap failure" } }),
    });
  });

  await page.goto("/helpdesk");
  await expect(page.getByRole("heading", { name: /get support without losing context/i })).toBeVisible();
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  const feedbackListStatus = page.getByTestId("feedback-list-status");
  await expect(feedbackListStatus).toContainText("Could not load feature voting.", { timeout: 10_000 });
  await expect(feedbackListStatus).toHaveAttribute("role", "alert");
  await expect(feedbackListStatus).toHaveAttribute("aria-live", "assertive");
  await feedbackListStatus.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("heading", { name: "Saved generator recipes" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(feedbackListStatus).toHaveCount(0);

  await page.getByLabel("Category").selectOption("generation");
  await page.getByLabel("Subject").fill("Generation job stuck");
  await page
    .getByTestId("helpdesk-form")
    .getByLabel("Details", { exact: true })
    .fill("The image generation job stayed queued after I refreshed the generator.");
  await page.getByRole("button", { name: /submit request/i }).click();

  await expect(page.getByTestId("helpdesk-status")).toContainText(/SUP-/);
  await expect(page.getByTestId("helpdesk-status")).toContainText(/received/i);
  await expect(page.getByTestId("helpdesk-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("helpdesk-status")).toHaveAttribute("aria-live", "polite");
  await page.getByRole("link", { name: "View request", exact: true }).click();
  const ticket = page.getByTestId("helpdesk-history").locator("article").filter({ hasText: "Generation job stuck" });
  await expect(ticket).toBeInViewport();
  await ticket.getByRole("button", { name: "View conversation" }).click();
  await expect(ticket.getByText("The image generation job stayed queued after I refreshed the generator.")).toBeVisible();

  const featureTitle = uniqueName("Feature voting");
  await expect(page.getByRole("heading", { name: /vote on what should ship next/i })).toBeVisible();
  await page.getByLabel("Feedback type").selectOption("feature");
  await page.getByLabel("Feature title").fill(featureTitle);
  await page
    .getByLabel("Feature details")
    .fill("Let beta users vote on roadmap priorities from the Help Desk.");
  await page.getByRole("button", { name: /submit idea/i }).click();
  await expect(page.getByTestId("feedback-status")).toContainText(/submitted/i);
  await expect(page.getByTestId("feedback-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("feedback-status")).toHaveAttribute("aria-live", "polite");
  const featureCard = page.getByTestId("feedback-items").locator("article").filter({
    hasText: featureTitle,
  });
  await expect(featureCard).toHaveCount(1, { timeout: 10_000 });
  await expect(featureCard.getByRole("button", { name: /Voted 1/ })).toBeVisible();

  await featureCard.getByRole("button", { name: /Voted 1/ }).click();
  await expect(page.getByTestId("feedback-status")).toContainText(/Vote removed/i);
  await expect(featureCard.getByRole("button", { name: /Vote 0/ })).toBeVisible();
  await featureCard.getByRole("button", { name: /Vote 0/ }).click();
  await expect(page.getByTestId("feedback-status")).toContainText(/Vote counted/i);
  await expect(featureCard.getByRole("button", { name: /Voted 1/ })).toBeVisible();

  const appealTarget = `appeal-target-${Date.now()}`;
  const appealDecision = `decision-e2e-helpdesk-${Date.now()}`;
  await prisma.character.create({
    data: {
      id: appealTarget,
      creatorId: user.id,
      name: uniqueName("Helpdesk appeal target"),
      age: 28,
      description: "A customer-owned Character with a moderation decision under appeal.",
      appearance: {},
      advancedDetails: {},
      status: "removed",
      visibility: "private",
    },
  });
  const appealReport = await prisma.contentReport.create({
    data: {
      reporterId: user.id,
      targetType: "character",
      targetId: appealTarget,
      category: "other_prohibited_content",
      status: "closed",
    },
  });
  await prisma.moderationReview.create({
    data: {
      id: appealDecision,
      reportId: appealReport.id,
      reviewerId: "e2e-reviewer",
      decision: "actioned",
    },
  });
  await expect(page.getByRole("heading", { name: /ask for another review/i })).toBeVisible();
  await page.getByLabel("Target type").selectOption("character");
  await page.getByLabel("Target ID or link").fill(appealTarget);
  await page.getByLabel("Decision reference").fill(appealDecision);
  await page
    .getByLabel("Appeal details")
    .fill("Please review this character decision again with the attached context.");
  await page.getByRole("button", { name: /submit appeal/i }).click();
  await expect(page.getByTestId("appeal-status")).toContainText(/Appeal submitted/);
  await expect(page.getByTestId("appeal-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("appeal-status")).toHaveAttribute("aria-live", "polite");

  const appeal = await prisma.appeal.findFirst({
    where: { userId: user.id, targetType: "character", targetId: appealTarget },
  });
  expect(appeal).toMatchObject({
    appealText: "Please review this character decision again with the attached context.",
    originalDecisionId: appealDecision,
    status: "open",
  });
  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((message) => !message.includes("favicon"))).toEqual([]);
});

test("help desk signup redirect preserves anonymous support request draft", async ({ page }) => {
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/helpdesk" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("helpdesk-signup-redirect");
  const subject = uniqueName("Helpdesk support redirect");
  const description =
    "The anonymous support request should preserve details through signup before creating a tracked ticket.";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/helpdesk");
  await expect(page.getByRole("heading", { name: /get support without losing context/i })).toBeVisible();
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  const supportForm = page.getByTestId("helpdesk-form");
  const supportDetails = supportForm.locator('textarea[name="description"]');
  await supportForm.getByLabel("Category").selectOption("chat");
  await supportForm.getByLabel("Subject").fill(subject);
  await supportDetails.fill(description);
  await expect(supportForm.getByLabel("Subject")).toHaveValue(subject);
  await expect(supportDetails).toHaveValue(description);
  await supportForm.getByRole("button", { name: /submit request/i }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  helpDeskResumeTarget(page);
  const anonymousSupportKeys = await localStorageKeysStartingWith(
    page,
    "ourdream.helpdesk.supportDraft.v1:anonymous:",
  );
  expect(anonymousSupportKeys).toHaveLength(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.sessionStorage.getItem("ourdream.helpdesk.resume.v1"),
      ),
    )
    .not.toBeNull();

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Helpdesk Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/helpdesk");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(supportForm.getByLabel("Category")).toHaveValue("chat");
  await expect(supportForm.getByLabel("Subject")).toHaveValue(subject);
  await expect(supportDetails).toHaveValue(description);
  await expect(page.getByTestId("helpdesk-status")).toContainText(/support draft was restored/i);

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      page.evaluate((key) => window.localStorage.getItem(key), anonymousSupportKeys[0]!),
    )
    .toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.helpdesk.supportDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .not.toBeNull();

  await supportForm.getByRole("button", { name: /submit request/i }).click();
  await expect(page.getByTestId("helpdesk-status")).toContainText(/SUP-/);
  await expect(page.getByTestId("helpdesk-status")).toContainText(/received/i);
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.helpdesk.supportDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .toBeNull();

  const request = await prisma.supportRequest.findFirst({
    where: { userId: user.id, subject },
  });
  expect(request).toMatchObject({
    category: "chat",
    description,
    diagnosticConsent: true,
    status: "received",
  });
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes("favicon") && !message.includes("status of 401 (Unauthorized)"),
    ),
  ).toEqual([]);
});

test("help desk signup redirect preserves anonymous roadmap idea draft", async ({ page }) => {
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/helpdesk" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("helpdesk-feedback-signup-redirect");
  const title = uniqueName("Helpdesk roadmap redirect");
  const description =
    "The anonymous roadmap idea should preserve details through signup before submission.";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/helpdesk");
  await expect(page.getByRole("heading", { name: /vote on what should ship next/i })).toBeVisible();
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  const feedbackForm = page.getByTestId("feedback-form");
  const feedbackDetails = feedbackForm.locator('textarea[name="feedbackDescription"]');
  await feedbackForm.getByLabel("Feedback type").selectOption("improvement");
  await feedbackForm.getByLabel("Feature title").fill(title);
  await feedbackDetails.fill(description);
  await expect(feedbackForm.getByLabel("Feature title")).toHaveValue(title);
  await expect(feedbackDetails).toHaveValue(description);
  await feedbackForm.getByRole("button", { name: /submit idea/i }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  helpDeskResumeTarget(page);
  const anonymousFeedbackKeys = await localStorageKeysStartingWith(
    page,
    "ourdream.helpdesk.feedbackDraft.v1:anonymous:",
  );
  expect(anonymousFeedbackKeys).toHaveLength(1);

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Helpdesk Feedback Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/helpdesk");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(feedbackForm.getByLabel("Feedback type")).toHaveValue("improvement");
  await expect(feedbackForm.getByLabel("Feature title")).toHaveValue(title);
  await expect(feedbackDetails).toHaveValue(description);
  await expect(page.getByTestId("feedback-status")).toContainText(/roadmap draft was restored/i);

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      page.evaluate((key) => window.localStorage.getItem(key), anonymousFeedbackKeys[0]!),
    )
    .toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.helpdesk.feedbackDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .not.toBeNull();

  await feedbackForm.getByRole("button", { name: /submit idea/i }).click();
  await expect(page.getByTestId("feedback-status")).toContainText(/submitted/i);
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.helpdesk.feedbackDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .toBeNull();

  const item = await prisma.productFeedbackItem.findFirst({
    where: { createdById: user.id, title },
  });
  expect(item).toMatchObject({
    category: "improvement",
    description,
    status: "under_review",
    voteCount: 1,
  });
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes("favicon") && !message.includes("status of 401 (Unauthorized)"),
    ),
  ).toEqual([]);
});

test("help desk signup redirect applies anonymous roadmap vote intent", async ({ page }) => {
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/helpdesk" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("helpdesk-vote-signup-redirect");
  const ownerId = `e2e-ui-feedback-owner-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const itemId = `e2e-ui-feedback-vote-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const title = uniqueName("Helpdesk vote redirect");
  const description = "Anonymous voters should return from signup with this vote applied.";

  await prisma.user.create({
    data: {
      id: ownerId,
      email: `${ownerId}@customer.invalid`,
      emailVerified: true,
      displayName: "E2E Feedback Owner",
    },
  });
  await prisma.productFeedbackItem.create({
    data: {
      id: itemId,
      createdById: ownerId,
      title,
      description,
      category: "feature",
      status: "under_review",
      voteCount: 0,
    },
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/helpdesk");
  await expect(page.getByRole("heading", { name: /vote on what should ship next/i })).toBeVisible();
  await expect(page.locator("[data-age-gate-content]")).not.toHaveAttribute("inert", "");
  const feedbackCard = page.getByTestId("feedback-items").locator("article").filter({ hasText: title });
  await expect(feedbackCard).toBeVisible({ timeout: 10_000 });
  await feedbackCard.getByRole("button", { name: /Vote 0/ }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  helpDeskResumeTarget(page);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.sessionStorage.getItem("ourdream.helpdesk.resume.v1"),
      ),
    )
    .toContain(itemId);
  await waitForAuthWorkspaceReady(page);

  await page.getByLabel("Display name").fill("E2E Helpdesk Vote Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/helpdesk");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByTestId("feedback-status")).toContainText(/Vote counted/i, {
    timeout: 10_000,
  });
  const votedCard = page.getByTestId("feedback-items").locator("article").filter({ hasText: title });
  await expect(votedCard.getByRole("button", { name: /Voted 1/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.sessionStorage.getItem("ourdream.helpdesk.resume.v1"),
      ),
    )
    .toBeNull();

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      prisma.productFeedbackVote.findUnique({
        where: { userId_itemId: { userId: user.id, itemId } },
      }),
    )
    .not.toBeNull();
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes("favicon") && !message.includes("status of 401 (Unauthorized)"),
    ),
  ).toEqual([]);
});

test("help desk signup redirect preserves anonymous appeal draft", async ({ page }) => {
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/helpdesk" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("helpdesk-appeal-signup-redirect");
  const targetId = `appeal-signup-target-${Date.now()}`;
  const decisionId = `decision-signup-${Date.now()}`;
  const appealText =
    "The anonymous appeal should preserve target and context through signup before submission.";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/helpdesk");
  await expect(page.getByRole("heading", { name: /ask for another review/i })).toBeVisible();
  const appealForm = page.getByTestId("appeal-form");
  const appealDetails = appealForm.locator('textarea[name="appealText"]');
  await appealForm.getByLabel("Target type").selectOption("character");
  await appealForm.getByLabel("Target ID or link").fill(targetId);
  await appealForm.getByLabel("Decision reference").fill(decisionId);
  await appealDetails.fill(appealText);
  await appealForm.getByRole("button", { name: /submit appeal/i }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  helpDeskResumeTarget(page);
  const anonymousAppealKeys = await localStorageKeysStartingWith(
    page,
    "ourdream.helpdesk.appealDraft.v1:anonymous:",
  );
  expect(anonymousAppealKeys).toHaveLength(1);

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Helpdesk Appeal Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/helpdesk");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(appealForm.getByLabel("Target type")).toHaveValue("character");
  await expect(appealForm.getByLabel("Target ID or link")).toHaveValue(targetId);
  await expect(appealForm.getByLabel("Decision reference")).toHaveValue(decisionId);
  await expect(appealDetails).toHaveValue(appealText);
  await expect(page.getByTestId("appeal-status")).toContainText(/appeal draft was restored/i);

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await prisma.character.create({
    data: {
      id: targetId,
      creatorId: user.id,
      name: uniqueName("Signup appeal target"),
      age: 28,
      description: "A customer-owned Character whose appeal draft survived signup.",
      appearance: {},
      advancedDetails: {},
      status: "removed",
      visibility: "private",
    },
  });
  const report = await prisma.contentReport.create({
    data: {
      reporterId: user.id,
      targetType: "character",
      targetId,
      category: "other_prohibited_content",
      status: "closed",
    },
  });
  await prisma.moderationReview.create({
    data: {
      id: decisionId,
      reportId: report.id,
      reviewerId: "e2e-reviewer",
      decision: "actioned",
    },
  });
  await expect
    .poll(() =>
      page.evaluate((key) => window.localStorage.getItem(key), anonymousAppealKeys[0]!),
    )
    .toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.helpdesk.appealDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .not.toBeNull();

  await appealForm.getByRole("button", { name: /submit appeal/i }).click();
  await expect(page.getByTestId("appeal-status")).toContainText(/Appeal submitted/);
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.helpdesk.appealDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .toBeNull();

  const appeal = await prisma.appeal.findFirst({
    where: { userId: user.id, targetType: "character", targetId },
  });
  expect(appeal).toMatchObject({
    appealText,
    originalDecisionId: decisionId,
    status: "open",
  });
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes("favicon") && !message.includes("status of 401 (Unauthorized)"),
    ),
  ).toEqual([]);
});

async function enableVideoGenerationForUser(email: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const previousFlag = await prisma.featureFlag.findUnique({
    where: { key: "video_gen" },
    select: { enabled: true, rolloutPercent: true },
  });
  // Deluxe includes Premium controls: the successful Scene journey requires
  // both video access and permission to enter its motion prompt (PRD UP-05).
  for (const key of ["video_generation", "premium_controls"]) {
    await prisma.entitlement.upsert({
      where: { userId_key: { userId: user.id, key } },
      update: { value: true, source: "e2e" },
      create: { userId: user.id, key, value: true, source: "e2e" },
    });
  }
  await prisma.featureFlag.update({
    where: { key: "video_gen" },
    data: { enabled: true, rolloutPercent: 100 },
  });
  return { previousFlag };
}

async function restoreVideoGenerationRuntime(previousRuntime: {
  previousFlag: {
    enabled: boolean;
    rolloutPercent: number;
  } | null;
}) {
  const { previousFlag } = previousRuntime;
  if (!previousFlag) {
    await prisma.featureFlag.update({
      where: { key: "video_gen" },
      data: { enabled: false, rolloutPercent: 0 },
    });
  } else {
    await prisma.featureFlag.update({
      where: { key: "video_gen" },
      data: previousFlag,
    });
  }
}

async function seedCommunityDreamer() {
  // Zero out prior e2e dreamers' stats so scores never accumulate across runs. The old
  // approach (topScore + offset) grew the score ~1.5M every run and eventually overflowed
  // character_stats.likesCount (INT4). A bounded constant (real seed data tops out well
  // under 1M) keeps this freshly seeded dreamer the top-ranked one without unbounded growth.
  await prisma.characterStats.deleteMany({
    where: { character: { creatorId: { startsWith: "e2e-ui-dreamer-" } } },
  });

  const id = `e2e-ui-dreamer-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const characterId = `${id}-character`;
  const score = 1_000_000 + Math.floor(Math.random() * 1_000);
  const displayName = `Dreamer ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  await prisma.user.create({
    data: {
      id,
      email: `${id}@customer.invalid`,
      emailVerified: true,
      displayName,
    },
  });
  await prisma.character.create({
    data: {
      id: characterId,
      creatorId: id,
      name: `${displayName} Companion`,
      age: 24,
      description: "A public character used to verify community dreamer profile reporting.",
      visibility: "public",
      status: "approved",
      appearance: {},
      advancedDetails: {},
    },
  });
  await prisma.characterStats.create({
    data: {
      characterId,
      likesCount: score,
      chatsCount: score,
    },
  });
  const authority = await seedStrictPublicCharacterAuthority({
    characterId,
    ownerId: id,
  });
  return { id, displayName, characterId, avatarUrl: authority.avatarUrl };
}

async function seedFeedCollection() {
  const ownerId = `e2e-ui-feed-collection-owner-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const mediaId = `${ownerId}-media`;
  const collectionId = `${ownerId}-collection`;
  const name = uniqueName("Feed Collection");
  await prisma.user.create({
    data: {
      id: ownerId,
      email: `${ownerId}@customer.invalid`,
      emailVerified: true,
      displayName: "Feed Collection Creator",
    },
  });
  await prisma.mediaAsset.create({
    data: {
      id: mediaId,
      ownerId,
      type: "image",
      url: "/images/ourdream/card-alexa-reeves.webp",
      thumbnailUrl: "/images/ourdream/card-alexa-reeves.webp",
      prompt: "feed collection public preview",
      visibility: "public_pack",
      safetyStatus: "passed",
      metadata: { e2e: true },
    },
  });
  await prisma.mediaCollection.create({
    data: {
      id: collectionId,
      ownerId,
      name,
      visibility: "public",
      items: { create: { mediaAssetId: mediaId, sortOrder: 0 } },
    },
  });
  return { id: collectionId, itemId: `collection:${collectionId}`, name };
}

async function seedExploreCharacters(token: string) {
  const creatorId = `e2e-ui-explore-creator-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const otherCreatorId = `e2e-ui-explore-other-creator-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  await prisma.user.create({
    data: {
      id: creatorId,
      email: `${creatorId}@customer.invalid`,
      emailVerified: true,
      displayName: "Explore Creator",
    },
  });
  await prisma.user.create({
    data: {
      id: otherCreatorId,
      email: `${otherCreatorId}@customer.invalid`,
      emailVerified: true,
      displayName: "Explore Other Creator",
    },
  });
  const romantic = await prisma.tag.upsert({
    where: { slug: "romantic" },
    update: { label: "Romantic", category: "mood" },
    create: { id: `e2e-ui-romantic-${Date.now()}`, slug: "romantic", label: "Romantic", category: "mood" },
  });
  const specs = [
    {
      suffix: "alpha",
      name: `${token} Alpha`,
      age: 22,
      chats: 300,
      gender: "female",
      createdAt: "2026-01-01T00:00:00Z",
    },
    {
      suffix: "beta",
      name: `${token} Beta`,
      age: 30,
      chats: 200,
      gender: "female",
      createdAt: "2026-03-01T00:00:00Z",
    },
    {
      suffix: "gamma",
      name: `${token} Gamma`,
      age: 38,
      chats: 100,
      gender: "female",
      createdAt: "2026-06-01T00:00:00Z",
    },
    {
      suffix: "delta",
      name: `${token} Delta`,
      age: 30,
      chats: 400,
      gender: "male",
      createdAt: "2026-05-01T00:00:00Z",
    },
  ];
  const ids: Record<string, string> = {};
  for (const spec of specs) {
    const id = `e2e-ui-explore-${spec.suffix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    ids[spec.suffix] = id;
    await prisma.character.create({
      data: {
        id,
        creatorId: spec.suffix === "delta" ? otherCreatorId : creatorId,
        name: spec.name,
        age: spec.age,
        description: `${spec.name} seeded for Explore UI filtering.`,
        visibility: "public",
        status: "approved",
        style: "realistic",
        gender: spec.gender,
        appearance: {},
        advancedDetails: {},
        createdAt: new Date(spec.createdAt),
        tags: { create: { tagId: romantic.id } },
        stats: {
          create: {
            likesCount: spec.chats,
            chatsCount: spec.chats,
          },
        },
      },
    });
    await seedStrictPublicCharacterAuthority({
      characterId: id,
      ownerId: spec.suffix === "delta" ? otherCreatorId : creatorId,
    });
  }
  return { ...ids, creatorId, otherCreatorId } as {
    alpha: string;
    beta: string;
    gamma: string;
    delta: string;
    creatorId: string;
    otherCreatorId: string;
  };
}

async function seedStrictPublicCharacterAuthority(input: {
  characterId: string;
  ownerId: string;
}) {
  const releaseId = `${input.characterId}:release`;
  const projectId = `${input.characterId}:project`;
  const validationRunId = `${releaseId}:validation`;
  const snapshotHash = `${releaseId}:snapshot`;
  const character = await prisma.character.findUniqueOrThrow({ where: { id: input.characterId } });
  const soul = compileCharacterSoul({
    name: character.name,
    age: character.age,
    gender: character.gender ?? "female",
    characterPromise: character.description ?? "A warm and attentive conversation partner.",
    detailsMarkdown: "Respond naturally, stay attentive, and remember the details of the conversation.",
  });
  if (!soul.ok) throw new Error("Public E2E Character Soul must compile");
  const content = await prisma.characterContentVersion.create({ data: {
    id: `${releaseId}:content`, characterId: character.id, version: 1,
    contentHash: soul.snapshot.compiled.fingerprint,
    personaSnapshot: soul.snapshot as unknown as Prisma.InputJsonValue,
    openingSnapshot: { firstMessage: "Hi, how is your day going?" },
    appearanceSnapshot: character.appearance as Prisma.InputJsonValue,
    sourceType: "playwright",
  } });
  const sourceFiles = {
    character_avatar: "card-sarah-mercer.webp",
    character_hero: "card-alexa-reeves.webp",
    character_chat: "card-lola-moonstruck.webp",
  } as const;
  const placements = await Promise.all(
    Object.entries(sourceFiles).map(async ([slotKey, sourceFile], index) => {
      const assetId = `${input.characterId}:${slotKey}`;
      const storageKey = `e2e/public-characters/${input.characterId}/${slotKey}.jpg`;
      const target = resolveLocalBlobPath(storageKey);
      const source = path.resolve(
        process.cwd(),
        "public",
        "images",
        "ourdream",
        sourceFile,
      );
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, await readFile(source));
      await prisma.mediaAsset.create({
        data: {
          id: assetId,
          ownerId: input.ownerId,
          type: "image",
          url: `/user-content/${Buffer.from(assetId, "utf8").toString("base64url")}/content.jpg`,
          thumbnailUrl: null,
          storageKey,
          contentType: "image/jpeg",
          width: 512,
          height: 640,
          prompt: `E2E strict public ${slotKey}`,
          visibility: "public_pack",
          safetyStatus: "passed",
          metadata: {
            e2e: true,
            provider: "pipeline",
            providerKey: storageKey,
            synthetic: false,
          },
        },
      });
      return {
        slotKey: slotKey as keyof typeof sourceFiles,
        assetId,
        slotVersion: 1,
        runId: `${releaseId}:run:${index}`,
        itemId: `${releaseId}:item:${index}`,
        reviewDecisionId: `${releaseId}:decision:${index}`,
        generationJobId: `${releaseId}:job:${index}`,
      };
    }),
  );
  const avatar = placements.find(
    (placement) => placement.slotKey === "character_avatar",
  )!;
  const visualProfileId = `${input.characterId}:visual-profile`;
  const referenceSetRevisionId = `${input.characterId}:reference-set`;
  await prisma.character.update({
    where: { id: input.characterId },
    data: { imageAssetId: avatar.assetId, currentContentVersionId: content.id },
  });
  await prisma.mediaAsset.updateMany({
    where: { id: { in: placements.map((placement) => placement.assetId) } },
    data: { characterId: input.characterId },
  });
  const visualProfile = {
    id: visualProfileId,
    characterId: input.characterId,
    version: 1,
    status: "active",
    style: "realistic",
    identityPrompt: `Stable identity for ${input.characterId}`,
    negativeIdentityPrompt:
      "different face, different hairstyle, identity drift",
    faceTraits: {},
    hairTraits: {},
    bodyTraits: {},
    signatureTraits: {},
    styleTraits: { style: "realistic" },
    anchorAssetIds: [avatar.assetId],
    adapterRefs: {},
    evidenceState: "qualified",
    createdFrom: "playwright_strict_public_authority",
  } satisfies Prisma.CharacterVisualProfileUncheckedCreateInput;
  await prisma.characterVisualProfile.create({
    data: {
      ...visualProfile,
      immutableHash: characterVisualProfileSnapshotHash(visualProfile),
    },
  });
  const referenceSnapshot = {
    visualProfileId,
    revision: 1,
    selectorVersion: "playwright-v1",
    references: [
      {
        mediaAssetId: avatar.assetId,
        position: 0,
        role: "primary_face",
        weight: 1,
      },
      {
        mediaAssetId: placements.find(
          (placement) => placement.slotKey === "character_hero",
        )!.assetId,
        position: 1,
        role: "identity_reference",
        weight: 0.8,
      },
    ],
  };
  await prisma.referenceSetRevision.create({
    data: {
      id: referenceSetRevisionId,
      visualProfileId,
      revision: 1,
      status: "active",
      selectorVersion: referenceSnapshot.selectorVersion,
      snapshotHash: referenceSetSnapshotHash(referenceSnapshot),
      createdFrom: "playwright_strict_public_authority",
      references: {
        create: referenceSnapshot.references.map((reference) => ({
          ...reference,
          selectionReason:
            reference.role === "primary_face"
              ? "Playwright canonical identity anchor"
              : "Playwright supporting identity reference",
        })),
      },
    },
  });
  await prisma.characterProject.create({
    data: {
      id: projectId,
      characterId: input.characterId,
    },
  });
  await prisma.characterRevision.create({ data: {
    id: `${releaseId}:revision`, projectId, revision: 1,
    characterContentVersionId: content.id,
    projectSnapshot: {},
  } });
  await prisma.characterRelease.create({
    data: {
      id: releaseId,
      projectId,
      revisionId: `${releaseId}:revision`,
      characterContentVersionId: `${releaseId}:content`,
      visualProfileId,
      visualProfileVersion: 1,
      referenceSetRevisionId,
      generationProvenance: {
        schemaVersion: "character-release-generation-provenance-v2",
        policyVersion: "character-release-policy-v2",
        requiredReleaseRoute: {
          routeFingerprint: `${releaseId}:route`,
          matrixKey: "e2e-public-character",
          generationProfileKey: "e2e-public-profile",
          generationProfileVersion: 1,
          workflowKey: "e2e-public-workflow",
          workflowVersion: 1,
        },
        placements: placements.map((placement) => ({
          slotKey: placement.slotKey,
          assetId: placement.assetId,
          generationJobId: placement.generationJobId,
          provider: "pipeline",
        })),
      },
      releasePlacementManifest: {
        schemaVersion: 2,
        placements,
      },
      snapshotHash,
      readiness: "ready",
      status: "published",
      publishedAt: new Date(),
    },
  });
  await prisma.releaseValidationRun.create({
    data: {
      id: validationRunId,
      releaseId,
      snapshotHash,
      policyVersion: "character-release-policy-v2",
      result: "passed",
      finishedAt: new Date(),
    },
  });
  await prisma.publicCatalogQualification.create({
    data: {
      id: `${releaseId}:qualification`,
      releaseId,
      releaseSnapshotHash: snapshotHash,
      kind: "generated_release",
      validationRunId,
      evidence: {
        schemaVersion: "public-catalog-qualification-v1",
        policyVersion: "character-release-policy-v2",
      },
    },
  });
  await prisma.characterServing.create({
    data: {
      id: `${releaseId}:serving`,
      characterId: input.characterId,
      currentReleaseId: releaseId,
      state: "live",
    },
  });
  return {
    avatarAssetId: avatar.assetId,
    avatarUrl: `/user-content/${Buffer.from(avatar.assetId, "utf8").toString("base64url")}/content.jpg`,
  };
}

async function expectContentReport(
  targetType: string,
  targetId: string,
  expected?: { category: string; description: string },
) {
  await expect
    .poll(
      async () => {
        const report = await prisma.contentReport.findFirst({
          where: { targetType, targetId },
          orderBy: { createdAt: "desc" },
          select: { category: true, description: true },
        });
        if (!report) return null;
        return expected
          ? { category: report.category, description: report.description ?? "" }
          : { found: true };
      },
      { timeout: 10_000 },
    )
    .toEqual(expected ?? { found: true });
}

// SPEC: 举报现在先开弹窗 —— 用户选一个理由，可选地写一段说明，再提交。
// INTENT: 六个入口共用同一个弹窗，所以这里也只写一遍。以前每个入口都是一键提交，
//         后台永远只看得到写死的 other_prohibited_content 和一句系统文案。
async function submitReportDialog(page: Page, reasonLabel: string, note: string) {
  const dialog = page.getByTestId("report-dialog");
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole("radio", { name: reasonLabel }).check();
  await dialog.getByRole("textbox").fill(note);
  await dialog.getByRole("button", { name: "Submit report" }).click();
}

async function latestGenerationJob(ctx: APIRequestContext, mode: "image" | "video") {
  const response = await ctx.get("/api/v1/generation/jobs", {
    params: { mode, limit: 1 },
  });
  expect(response.ok()).toBeTruthy();
  const payload = (await response.json()) as {
    data?: { items?: Array<{ id: string; status: string }> };
  };
  const job = payload.data?.items?.[0];
  expect(job?.id).toBeTruthy();
  return job as { id: string; status: string };
}

async function latestImageJob(ctx: APIRequestContext) {
  return latestGenerationJob(ctx, "image");
}

async function generationJobStatus(ctx: APIRequestContext, jobId: string) {
  const jobResponse = await ctx.get(`/api/v1/generation/jobs/${jobId}`);
  expect(jobResponse.ok()).toBeTruthy();
  const payload = (await jobResponse.json()) as {
    data?: { job?: { status: string; errorCode?: string | null } };
  };
  return payload.data?.job;
}

async function expectGeneratedAssetServed(
  ctx: APIRequestContext,
  jobId: string,
  mediaType: "image" | "video" = "image",
) {
  const jobResponse = await ctx.get(`/api/v1/generation/jobs/${jobId}`);
  expect(jobResponse.ok()).toBeTruthy();
  const payload = (await jobResponse.json()) as {
    data?: {
      assets?: Array<{
        id: string;
        url: string;
        contentType?: string | null;
      }>;
    };
  };
  const asset = payload.data?.assets?.[0];
  if (!asset) throw new Error(`Generation job ${jobId} did not return an asset`);
  expect(asset.id).toBeTruthy();
  expect(asset.url).toMatch(/^\/user-content\//);

  const mediaResponse = await ctx.get(asset.url);
  expect(mediaResponse.ok(), `${asset.url} returned ${mediaResponse.status()}`).toBeTruthy();
  expect(mediaResponse.headers()["content-type"]).toContain(`${mediaType}/`);
  const bytes = await mediaResponse.body();
  expect(bytes.length).toBeGreaterThan(0);
  if (mediaType === "video") {
    expectMp4Bytes(bytes, asset.url);
    return asset;
  }

  const header = bytes.subarray(0, 12).toString("hex");
  const looksLikeImage =
    header.startsWith("89504e47") ||
    header.startsWith("ffd8ff") ||
    header.startsWith("47494638") ||
    header.startsWith("52494646");
  expect(looksLikeImage, `${asset.url} did not return decodable image bytes`).toBeTruthy();
  return asset;
}

function expectMp4Bytes(bytes: Buffer, url: string) {
  const header = bytes.subarray(4, 12).toString("ascii");
  expect(header, `${url} did not return an MP4 ftyp box`).toBe("ftypisom");
}

async function drainWorker(ctx: APIRequestContext, jobId: string) {
  let lastStatus = "unknown";
  const workerBatches: unknown[] = [];
  const deadline = Date.now() + 90_000;
  for (let attempt = 0; Date.now() < deadline; attempt += 1) {
    const current = await generationJobStatus(ctx, jobId);
    lastStatus = current?.status ?? "missing";
    if (lastStatus === "completed") return;
    if (["failed", "blocked", "refunded"].includes(lastStatus)) {
      throw new Error(`Generation reached ${lastStatus}: ${current?.errorCode ?? "no error code"}`);
    }

    const worker = await ctx.post("/api/internal/worker", {
      headers: { authorization: `Bearer ${internalToken()}` },
      timeout: 90_000,
    });
    expect(worker.ok()).toBeTruthy();
    workerBatches.push((await worker.json()) as unknown);

    const job = await generationJobStatus(ctx, jobId);
    lastStatus = job?.status ?? "missing";
    if (lastStatus === "completed") return;
    if (["failed", "blocked", "refunded"].includes(lastStatus)) {
      throw new Error(`Generation reached ${lastStatus}: ${job?.errorCode ?? "no error code"}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(
    `Generation did not complete after worker drain; last status ${lastStatus}; worker batches ${JSON.stringify(workerBatches)}`,
  );
}

async function expectGenerationAccepted(page: Page, timeout = 10_000) {
  const status = page.getByTestId("generator-status");
  await expect(status).toHaveAttribute("role", "status");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(status).toHaveText(/Generation (?:queued|complete)\./, { timeout });
}

async function generateAndChooseCharacterIdentity(page: Page, resume = false) {
  const deadline = Date.now() + 90_000;
  await page
    .getByRole("button", { name: resume ? "Check preview status" : /^(Generate|Retry) preview candidates$/ })
    .click();
  const progress = page.getByTestId("create-preview-progress");
  await expect(progress).toHaveAttribute("role", "status");
  await expect(progress).toHaveAttribute("aria-live", "polite");
  await expect(progress).toHaveText(
    /Candidate [1-4] of 4 · (queued|processing|completed) · \d completed/,
    { timeout: 10_000 },
  );
  const candidates = page.getByTestId("create-preview-candidates").locator("button");
  // Gen runs separately; an empty Main worker batch does not settle its jobs.
  // Use the existing generation completion budget for the whole preview pack.
  while (Date.now() < deadline) {
    if ((await candidates.count()) === 4) break;
    const currentProgress = await progress.textContent();
    if (/\b(failed|blocked|refunded)\b/i.test(currentProgress ?? "")) {
      throw new Error(`Character preview reached a terminal failure: ${currentProgress}`);
    }
    const worker = await page.request.post("/api/internal/worker", {
      headers: { authorization: `Bearer ${internalToken()}` },
      timeout: Math.max(1, deadline - Date.now()),
    });
    expect(worker.ok(), await worker.text()).toBeTruthy();
    await page.waitForTimeout(350);
  }
  await expect(candidates).toHaveCount(4, { timeout: Math.max(1, deadline - Date.now()) });
  await expect(progress).toHaveText("Candidate 4 of 4 · completed · 4 completed");
  await page.getByRole("button", { name: "Use image and continue" }).click();
  await expect(page.getByTestId("create-step-publish")).toBeVisible({ timeout: 10_000 });
}

async function expectAssistantReplyVisible(page: Page) {
  const assistantMessages = page
    .getByTestId("chat-message-assistant")
    .filter({ has: page.getByTestId("chat-regenerate") });
  await expect(assistantMessages).toHaveCount(1, { timeout: 15_000 });
  await expect
    .poll(async () => (await assistantMessages.textContent())?.trim().length ?? 0, {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
  return assistantMessages;
}

async function expectMessageActionsBelowContent(bubble: Locator) {
  const geometry = await bubble.evaluate((element) => {
    // Message text lives in its own pre-wrap span; collapsed actions take no box.
    const contentRects = Array.from(element.querySelectorAll("[data-chat-text]")).flatMap((node) => {
      if (!node.textContent?.trim()) return [];
      const range = document.createRange();
      range.selectNodeContents(node);
      return Array.from(range.getClientRects(), (rect) => ({ bottom: rect.bottom }));
    });
    const bounds = element.getBoundingClientRect();
    const actions = Array.from(element.querySelectorAll("button"), (button) => button.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({ top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom }));
    return { contentRects, actions, bounds: { left: bounds.left, right: bounds.right, bottom: bounds.bottom } };
  });
  expect(geometry.contentRects.length).toBeGreaterThan(0);
  expect(geometry.actions.length).toBeGreaterThan(0);
  const textBottom = Math.max(...geometry.contentRects.map((rect) => rect.bottom));
  for (const action of geometry.actions) {
    expect(action.top).toBeGreaterThanOrEqual(textBottom - 1);
    expect(action.left).toBeGreaterThanOrEqual(geometry.bounds.left - 1);
    expect(action.right).toBeLessThanOrEqual(geometry.bounds.right + 1);
    expect(action.bottom).toBeLessThanOrEqual(geometry.bounds.bottom + 1);
  }
}

test("explore UI syncs filters to URL and paginates results", async ({ page }) => {
  await startSignedInAdultSession(page, "explore");
  const token = `E2E Explore ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  const ids = await seedExploreCharacters(token);
  const follow = await page.request.post(`/api/v1/users/${ids.creatorId}/follow`);
  expect(follow.ok(), await follow.text()).toBeTruthy();

  await page.goto(`/?q=${encodeURIComponent(token)}&limit=2`);
  const alpha = page.locator(`a[href^="/characters/${ids.alpha}"]`);
  const beta = page.locator(`a[href^="/characters/${ids.beta}"]`);
  const gamma = page.locator(`a[href^="/characters/${ids.gamma}"]`);
  const delta = page.locator(`a[href^="/characters/${ids.delta}"]`);

  await expect(alpha).toBeVisible({ timeout: 10_000 });
  await expect(beta).toBeVisible({ timeout: 10_000 });
  await expect(alpha).toContainText("Explore Creator");
  await expect(beta).toContainText("Explore Creator");
  await expect(alpha).not.toContainText("@ourdream");
  await expect(gamma).toHaveCount(0);

  await page.getByRole("button", { name: "Load more" }).click();
  await expect(gamma).toBeVisible({ timeout: 10_000 });

  await expect(page.getByRole("button", { name: "Sort characters" })).toContainText("For You");
  await page.getByRole("button", { name: "Sort characters" }).click();
  await page.getByRole("menuitem", { name: "Newest" }).click();
  await expect(page).toHaveURL(/sort=newest/);
  await expect(gamma).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: "Sort characters" }).click();
  await page.getByRole("menuitem", { name: "Popular · Month" }).click();
  await expect(page).toHaveURL(/sort=popular/);
  await expect(alpha).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: "Sort characters" }).click();
  await page.getByRole("menuitem", { name: "Following" }).click();
  await expect(page).toHaveURL(/sort=following/);
  await expect(alpha).toBeVisible({ timeout: 10_000 });
  await expect(beta).toBeVisible({ timeout: 10_000 });
  await expect(delta).toHaveCount(0);

  await page.getByRole("button", { name: "Sort characters" }).click();
  await page.getByRole("menuitem", { name: "For You" }).click();
  await expect(page).not.toHaveURL(/sort=following/);

  await page.getByRole("combobox", { name: "Gender filter" }).selectOption("male");
  await expect(page).toHaveURL(/gender=male/);
  await expect(delta).toBeVisible({ timeout: 10_000 });
  await expect(gamma).toHaveCount(0);

  await expect(page.getByRole("button", { name: "Romantic" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("button", { name: "Group Chats" })).toHaveCount(0);
  await page.getByRole("button", { name: "Romantic" }).click();
  await expect(page).toHaveURL(/tags=romantic/);
  await expect(delta).toBeVisible({ timeout: 10_000 });

  await page.goto(`/?q=${encodeURIComponent(token)}&gender=any&age_min=25&age_max=34&limit=4`);
  await expect(page.getByRole("combobox", { name: "Age filter" })).toHaveValue("25-34");
  await expect(beta).toBeVisible({ timeout: 10_000 });
  await expect(delta).toBeVisible({ timeout: 10_000 });
  await expect(alpha).toHaveCount(0);
  await expect(gamma).toHaveCount(0);

  await page.getByRole("combobox", { name: "Age filter" }).selectOption("35+");
  await expect(page).toHaveURL(/age_min=35/);
  await expect(gamma).toBeVisible({ timeout: 10_000 });
  await expect(beta).toHaveCount(0);
  await expect(delta).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 812 });
  await expect(page.getByRole("textbox", { name: "Search characters" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Primary mobile navigation" }),
  ).toBeVisible();
});

test("explore character grid exposes retryable load errors and empty results", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "explore-grid-status");
  const token = `E2E Empty ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  let allowCharacters = false;

  await page.route("**/api/v1/characters?**", async (route) => {
    if (!allowCharacters) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { message: "forced character grid failure" },
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.goto(`/?q=${encodeURIComponent(token)}&gender=any`);

  const status = page.getByTestId("character-grid-status");
  await expect(status).toContainText("Could not load characters.", { timeout: 10_000 });
  await expect(status).toHaveAttribute("role", "alert");
  await expect(status).toHaveAttribute("aria-live", "assertive");

  allowCharacters = true;
  await status.getByRole("button", { name: "Retry" }).click();

  await expect(status).toContainText("No characters found", { timeout: 10_000 });
  await expect(status).toHaveAttribute("role", "status");
  await expect(status).toHaveAttribute("aria-live", "polite");
  const clearFilters = status.getByRole("button", { name: "Clear search and filters" });
  await expect(clearFilters).toBeVisible();
  await clearFilters.click();
  await expect(page.getByRole("combobox", { name: "Gender filter" })).toHaveValue("any");

  const staleToken = `E2E Stale ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  const seeded = await seedExploreCharacters(staleToken);
  await page.goto(`/?q=${encodeURIComponent(staleToken)}&gender=any&limit=2`);
  const staleCharacter = page.locator(`a[href^="/characters/${seeded.alpha}"]`);
  await expect(staleCharacter).toBeVisible({ timeout: 10_000 });

  allowCharacters = false;
  await page
    .locator('input[aria-label="Search characters"][placeholder^="Search by"]')
    .fill(`E2E Missing ${Date.now()} ${Math.floor(Math.random() * 1e6)}`);

  await expect(status).toContainText("Could not load characters.", { timeout: 10_000 });
  await expect(status).toHaveAttribute("role", "alert");
  await expect(status).toHaveAttribute("aria-live", "assertive");
  await expect(staleCharacter).toHaveCount(0);
});

test("mobile explore keeps bottom nav fixed and cards unobscured", async ({ page }) => {
  await startSignedInAdultSession(page, "mobile-explore");
  await page.setViewportSize({ width: 390, height: 812 });
  const token = `E2E Mobile ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  const ids = await seedExploreCharacters(token);
  const optimizedStaticMediaRequests: string[] = [];
  page.on("request", (request) => {
    const requestUrl = request.url().toLowerCase();
    if (
      requestUrl.includes("/_next/image?") &&
      requestUrl.includes("%2fimages%2fourdream%2f") &&
      (requestUrl.includes(".webp") || requestUrl.includes(".avif"))
    ) {
      optimizedStaticMediaRequests.push(request.url());
    }
  });

  await page.goto(`/?q=${encodeURIComponent(token)}&gender=any&limit=4`);
  const bottomNav = page.getByRole("navigation", { name: "Primary mobile navigation" });
  await expect(bottomNav).toBeVisible({ timeout: 10_000 });
  await expect(bottomNav).toHaveCSS("position", "fixed");

  for (const [label, href] of [
    ["Explore", "/"],
    ["Chat", "/chat"],
    ["Create", "/create"],
    ["Generate", "/generate"],
  ] as const) {
    await expect(bottomNav.getByRole("link", { name: label })).toHaveAttribute("href", href);
  }
  await expect(bottomNav.getByRole("link", { name: "Explore" })).toHaveCSS(
    "color",
    "rgb(255, 255, 255)",
  );

  const filtersButton = page.getByRole("button", { name: "Filters", exact: true });
  await expect(filtersButton).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("combobox", { name: "Gender filter" })).toBeHidden();
  await filtersButton.click();
  await expect(filtersButton).toHaveAttribute("aria-expanded", "true");
  for (const name of ["Gender filter", "Style filter", "Age filter"] as const) {
    const box = await page.getByRole("combobox", { name }).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }

  await page.setViewportSize({ width: 834, height: 1_112 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    )
    .toBe(true);
  for (const name of ["Gender filter", "Style filter", "Age filter"] as const) {
    const box = await page.getByRole("combobox", { name }).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(834);
  }
  await page.setViewportSize({ width: 390, height: 812 });

  const cards = [ids.delta, ids.alpha, ids.beta, ids.gamma].map((id) =>
    page.locator(`a[href^="/characters/${id}"]`),
  );
  for (const card of cards) await expect(card).toBeVisible({ timeout: 10_000 });

  const firstRowBoxes = await Promise.all([cards[0].boundingBox(), cards[1].boundingBox()]);
  expect(firstRowBoxes[0]).not.toBeNull();
  expect(firstRowBoxes[1]).not.toBeNull();
  expect(Math.abs(firstRowBoxes[0]!.y - firstRowBoxes[1]!.y)).toBeLessThan(8);
  expect(firstRowBoxes[1]!.x).toBeGreaterThan(firstRowBoxes[0]!.x + firstRowBoxes[0]!.width * 0.8);

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await cards[3].scrollIntoViewIfNeeded();
  const [lastCardBox, navBox] = await Promise.all([cards[3].boundingBox(), bottomNav.boundingBox()]);
  expect(lastCardBox).not.toBeNull();
  expect(navBox).not.toBeNull();
  expect(lastCardBox!.y + lastCardBox!.height).toBeLessThanOrEqual(navBox!.y - 4);

  await bottomNav.getByRole("link", { name: "Generate" }).click();
  await expect(page).toHaveURL(/\/generate$/);
  await expect(bottomNav.getByRole("link", { name: "Generate" })).toHaveCSS(
    "color",
    "rgb(255, 255, 255)",
  );
  expect(optimizedStaticMediaRequests).toEqual([]);
});

test("mobile app shell menu exposes the full product navigation", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/generate" },
  });
  await page.setViewportSize({ width: 390, height: 812 });

  await page.goto("/generate");
  const menuButton = page.getByRole("button", { name: "Open navigation menu" });
  await expect(menuButton).toBeVisible({ timeout: 10_000 });
  await menuButton.click();

  const appNavigation = page.getByRole("navigation", { name: "App navigation" });
  await expect(appNavigation).toBeVisible();

  for (const [label, href] of [
    ["Feed", "/feed"],
    ["Community", "/community"],
    // A signed-out visitor gets sign-in entries where members see Profile.
    ["Log in", "/login?next=%2Fgenerate"],
    ["Join free", "/signup?next=%2Fgenerate"],
    ["Upgrade", "/upgrade"],
  ] as const) {
    await expect(appNavigation.getByRole("link", { name: label })).toHaveAttribute("href", href);
  }

  await appNavigation.getByRole("link", { name: "Community" }).click();
  await expect(page).toHaveURL(/\/community$/);
});

test("mobile explore menu shares the full product navigation", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/" },
  });
  await page.setViewportSize({ width: 390, height: 812 });

  await page.goto("/");
  const menuButton = page.getByRole("button", { name: "Open navigation menu" });
  await expect(menuButton).toBeVisible({ timeout: 10_000 });
  await menuButton.click();

  const appNavigation = page.getByRole("navigation", { name: "App navigation" });
  await expect(appNavigation).toBeVisible();

  for (const [label, href] of [
    ["Safety Center", "/safety/introduction"],
    ["More", "/resources-hub"],
    ["Log in", "/login"],
    ["Upgrade", "/upgrade"],
  ] as const) {
    await expect(appNavigation.getByRole("link", { name: label })).toHaveAttribute("href", href);
  }
});

test("explore budgets above-the-fold images and bypasses redundant static optimization", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "explore-lcp");
  const lcpWarnings: string[] = [];
  const optimizedStaticMediaRequests: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Largest Contentful Paint")) {
      lcpWarnings.push(message.text());
    }
  });
  page.on("request", (request) => {
    const requestUrl = request.url().toLowerCase();
    if (
      requestUrl.includes("/_next/image?") &&
      requestUrl.includes("%2fimages%2fourdream%2f") &&
      (requestUrl.includes(".webp") || requestUrl.includes(".avif"))
    ) {
      optimizedStaticMediaRequests.push(request.url());
    }
  });

  await page.goto("/");
  await expect.poll(() => page.locator('a[href^="/characters/"]').count(), {
    timeout: 10_000,
  }).toBeGreaterThanOrEqual(10);
  const promoImage = page
    .getByRole("link", { name: "Compare upgrade plans" })
    .first()
    .locator('img[src*="promo-card-female"]');
  await expect(promoImage).toBeVisible();

  const characterImages = await page
    .locator('a[href^="/characters/"] img')
    .evaluateAll((images) =>
      images.slice(0, 10).map((image) => image.getAttribute("loading")),
    );

  expect(characterImages).toEqual([
    "eager",
    "eager",
    "eager",
    "eager",
    "eager",
    "lazy",
    "lazy",
    "lazy",
    "lazy",
    "lazy",
  ]);
  await expect(promoImage).toHaveAttribute("loading", "eager");
  expect(lcpWarnings).toEqual([]);
  expect(optimizedStaticMediaRequests).toEqual([]);
});

test("global header search routes app pages into Explore results", async ({ page }) => {
  await startSignedInAdultSession(page, "global-search");
  const token = `E2E Global Search ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  const ids = await seedExploreCharacters(token);

  await page.goto("/generate?characterId=melissa-burke");
  const globalSearch = await readyGlobalSearch(page);

  await globalSearch.fill(token);
  await expect(globalSearch).toHaveValue(token);
  await globalSearch.press("Enter");

  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe(token);
  await expect(page.locator(`a[href^="/characters/${ids.alpha}"]`)).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(`a[href^="/characters/${ids.beta}"]`)).toBeVisible({
    timeout: 10_000,
  });
});

test("global header search suggestions open character detail", async ({ page }) => {
  await startSignedInAdultSession(page, "global-search-suggestions");
  const token = `E2E Search Suggest ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  const ids = await seedExploreCharacters(token);

  await page.goto("/generate?characterId=melissa-burke");
  const globalSearch = await readyGlobalSearch(page);

  await globalSearch.fill(`${token} Alpha`);
  await expect(globalSearch).toHaveValue(`${token} Alpha`);
  await expect(page.getByRole("listbox", { name: "Search suggestions" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("option", { name: `Open ${token} Alpha` })).toBeVisible();

  await globalSearch.press("ArrowDown");
  await globalSearch.press("Enter");

  await expect.poll(() => new URL(page.url()).pathname).toBe(`/characters/${ids.alpha}`);
});

test("global header search suggestions open guide routes", async ({ page }) => {
  await startSignedInAdultSession(page, "global-search-route-suggestions");

  await page.goto("/generate?characterId=melissa-burke");
  const globalSearch = await readyGlobalSearch(page);

  await globalSearch.fill("character cards");
  await expect(page.getByRole("listbox", { name: "Search suggestions" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("option", { name: "Open Character Cards" })).toBeVisible();

  await globalSearch.press("ArrowDown");
  await globalSearch.press("Enter");

  await expect.poll(() => new URL(page.url()).pathname).toBe("/guides/character-cards");
  await expect(page.getByRole("heading", { name: "Character Cards", exact: true })).toBeVisible({
    timeout: 10_000,
  });
});

test("global header search suggestions expose empty status semantics", async ({ page }) => {
  await startSignedInAdultSession(page, "global-search-empty-status");

  await page.goto("/generate?characterId=melissa-burke");
  const globalSearch = await readyGlobalSearch(page);

  const query = `zz no suggestions ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  await globalSearch.fill(query);
  await expect(page.getByRole("listbox", { name: "Search suggestions" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(globalSearch).toHaveAttribute("aria-describedby", "app-search-status");
  await expect(page.getByTestId("app-search-status")).toHaveText("No suggestions found");
  await expect(page.getByTestId("app-search-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("app-search-status")).toHaveAttribute("aria-live", "polite");
});

test("global search rejects malformed 200 responses instead of showing a false empty state", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "global-search-malformed-status");
  await page.route("**/api/v1/search/suggest?**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: {} }),
    });
  });

  await page.goto("/generate?characterId=melissa-burke");
  const globalSearch = await readyGlobalSearch(page);
  await globalSearch.fill("malformed authority");

  await expect(page.getByTestId("app-search-status")).toHaveText(
    "Search suggestions unavailable",
  );
  await expect(page.getByRole("listbox", { name: "Search suggestions" }).getByRole("button", {
    name: "Retry search suggestions",
  })).toBeVisible();
  await expect(page.getByTestId("app-search-status")).not.toHaveText(
    "No suggestions found",
  );
});

test("global search distinguishes dependency failure from an intentional empty result", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "global-search-dependency-status");
  await page.route("**/api/v1/search/suggest?**", async (route) => {
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: { code: "DEPENDENCY_UNAVAILABLE", message: "Search unavailable" },
      }),
    });
  });

  await page.goto("/generate?characterId=melissa-burke");
  const globalSearch = await readyGlobalSearch(page);
  await globalSearch.fill("dependency authority");

  await expect(page.getByTestId("app-search-status")).toHaveText(
    "Search suggestions unavailable",
  );
  await expect(page.getByRole("listbox", { name: "Search suggestions" }).getByRole("button", {
    name: "Retry search suggestions",
  })).toBeVisible();
});

test("global header signup redirect returns anonymous generator intent", async ({
  page,
}) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/generate" },
  });
  const email = uniqueEmail("generate-signup-redirect");

  await page.goto("/generate");
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  const joinFree = page.locator("header").getByRole("link", { name: "Join Free" });
  await expect(joinFree).toHaveAttribute("href", "/signup?next=%2Fgenerate");
  await joinFree.click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/generate");
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Generate Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate" })).toBeVisible({
    timeout: 10_000,
  });
});

test("global header login redirect returns existing user to generator intent", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "generate-login-redirect");
  const logout = await page.request.post("/api/v1/auth/logout");
  expect(logout.ok(), await logout.text()).toBeTruthy();

  await page.goto("/generate?characterId=melissa-burke");
  await expect(page.getByText("Balance", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue("melissa-burke", {
    timeout: 10_000,
  });

  const login = page.getByRole("link", { name: "Login" });
  await expect(login).toHaveAttribute(
    "href",
    "/login?next=%2Fgenerate%3FcharacterId%3Dmelissa-burke",
  );
  await login.click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/login");
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    "/generate?characterId=melissa-burke",
  );
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Login" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe("melissa-burke");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue("melissa-burke", {
    timeout: 10_000,
  });
});

test("generate preset signup redirect preserves anonymous preset draft", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/generate" },
  });
  await ensureGenerationPreset("seed-preset-background-studio", "background", "Studio", {
    background: "studio",
    lighting: "cinematic",
  });
  const email = uniqueEmail("generate-preset-signup-redirect");
  const presetLabel = uniqueName("Generate preset signup redirect");

  await page.goto("/generate");
  await page.getByTestId("generator-advanced-toggle").click();
  await expect(page.getByTestId("my-presets")).toBeVisible({ timeout: 10_000 });
  await page.getByLabel("Background").selectOption("seed-preset-background-studio");
  await page.getByTestId("my-presets").getByLabel("Preset name").fill(presetLabel);
  await page.getByTestId("my-presets").getByRole("button", { name: "Save" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toMatch(
    /^\/generate\?presetResume=[\w-]+$/,
  );
  const anonymousPresetKeys = await localStorageKeysStartingWith(
    page,
    "idream.generatePresetDraft.v1:anonymous:",
  );
  expect(anonymousPresetKeys).toHaveLength(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.sessionStorage.getItem(
          "idream.generatePresetDraftTransfer.v1",
        ),
      ),
    )
    .not.toBeNull();
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Generate Preset Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByText("Preset draft restored. Save it to add it to My Presets.")).toBeVisible({
    timeout: 10_000,
  });
  await page.getByTestId("generator-advanced-toggle").click();
  await expect(page.getByTestId("my-presets").getByLabel("Preset name")).toHaveValue(presetLabel);
  await expect(page.getByLabel("Background")).toHaveValue("seed-preset-background-studio");

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      page.evaluate((key) => window.localStorage.getItem(key), anonymousPresetKeys[0]!),
    )
    .toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `idream.generatePresetDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .not.toBeNull();

  await page.getByTestId("my-presets").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(`Saved preset "${presetLabel}".`)).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `idream.generatePresetDraft.v1:user:${userId}`,
          ),
        user.id,
      ),
    )
    .toBeNull();

  const savedPreset = await prisma.generationPreset.findFirst({
    where: { ownerId: user.id, label: presetLabel },
    select: { controls: true },
  });
  expect(savedPreset?.controls).toEqual(
    expect.objectContaining({ backgroundPresetId: "seed-preset-background-studio" }),
  );
});

test("create signup redirect returns anonymous draft to the builder", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", { data: { sourcePath: "/create" } });
  const characterName = uniqueName("Create signup redirect");
  const email = uniqueEmail("create-signup-redirect");

  await page.goto("/create");
  await expect(page.getByTestId("create-step-identity")).toBeVisible();
  await page.getByLabel("Name").fill(characterName);
  await page.getByTestId("create-next").click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toMatch(
    /^\/create\?draftResume=[\w-]+$/,
  );
  const anonymousCreateKeys = await localStorageKeysStartingWith(
    page,
    "ourdream.create.draft.v2:anonymous:",
  );
  expect(anonymousCreateKeys).toHaveLength(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.sessionStorage.getItem(
          "ourdream.create.draft.transfer.v1",
        ),
      ),
    )
    .not.toBeNull();
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Create Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/create");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByTestId("create-step-identity")).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveValue(characterName);

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      page.evaluate((key) => window.localStorage.getItem(key), anonymousCreateKeys[0]!),
    )
    .toBeNull();
  await expect
    .poll(() =>
      page.evaluate(
        (userId) =>
          window.localStorage.getItem(
            `ourdream.create.draft.v2:user:${userId}`,
          ),
        user.id,
      ),
    )
    .toContain(characterName);
});

test("create UI walks the multi-step builder and shows the character in My AI", async ({ page }) => {
  test.setTimeout(120_000);
  await startSignedInAdultSession(page, "create");
  const characterName = uniqueName("Create");

  await page.goto("/create");
  // Step 1 — Identity
  await expect(page.getByTestId("create-step-identity")).toBeVisible();
  await page.getByLabel("Name").fill(characterName);
  await page.getByTestId("create-next").click();
  // Step 2 — Appearance
  await expect(page.getByTestId("create-step-appearance")).toBeVisible();
  await page.getByTestId("create-next").click();
  // Step 3 — Soul
  await expect(page.getByTestId("create-step-soul")).toBeVisible();
  await page.getByLabel("Character promise").fill(
    "A warm, observant companion who makes everyday conversations thoughtful and playful.",
  );
  await page.getByLabel("First message").fill("Welcome back. What made you smile today?");
  await page.getByLabel("Additional details (optional)").fill(
    "A complete E2E-created companion used to verify the creator and My AI loop.",
  );
  await page.getByTestId("create-next").click();
  // Step 4 — a ready identity image is needed before saving.
  await expect(page.getByTestId("create-step-preview")).toBeVisible();
  await expect(page.getByTestId("create-next")).toBeDisabled();
  await generateAndChooseCharacterIdentity(page);
  // Step 5 — private save to My AI.
  await expect(page.getByTestId("create-step-publish")).toBeVisible();
  await page.getByTestId("create-submit").click();

  await expect(page.getByText(`Saved ${characterName} to My AI.`)).toBeVisible({
    timeout: 20_000,
  });
  // Use the create-success CTA (in the wizard <section>), not the sidebar nav link of the same name.
  await page.locator("section").getByRole("link", { name: "My AI" }).click();
  await expect(page).toHaveURL(/\/custom/);

  await page.getByRole("button", { name: "created" }).click();
  const createdCard = page.locator('a[href^="/characters/"]').filter({ hasText: characterName });
  await expect(createdCard).toBeVisible({ timeout: 10_000 });
  const originalHref = await createdCard.first().getAttribute("href");
  expect(originalHref).toBeTruthy();
  const originalCard = page.locator(`a[href="${originalHref}"]`);
  const originalShell = originalCard.locator("xpath=..");
  const editedName = `${characterName} Edited`;
  const editedDescription = "Edited from My AI to verify created-character management.";

  // CR-06: Edit reopens the full wizard on an edit draft; unchanged looks keep the identity.
  await originalShell.getByRole("link", { name: "Edit character" }).click();
  await expect(page).toHaveURL(/\/create\?edit=/);
  await expect(page.getByRole("heading", { name: `Edit ${characterName}` })).toBeVisible({ timeout: 10_000 });
  await page.getByPlaceholder("Nova Reyes").fill(editedName);
  await page.getByTestId("create-next").click();
  await page.getByTestId("create-next").click();
  await page.getByLabel("Character promise").fill(editedDescription);
  await page.getByTestId("create-next").click();
  await expect(page.getByTestId("edit-identity-kept")).toBeVisible();
  await page.getByTestId("create-next").click();
  await page.getByTestId("create-submit").click();
  await expect(page.getByText(`Saved changes to ${editedName}.`, { exact: false })).toBeVisible({ timeout: 20_000 });
  await page.goto("/custom");
  await page.getByRole("button", { name: "created" }).click();
  await expect(originalCard).toContainText(editedName, { timeout: 10_000 });
  await expect(originalCard).toContainText(editedDescription, { timeout: 10_000 });

  await originalShell.getByRole("button", { name: "Duplicate character" }).click();
  await expect(page.getByText("Character duplicated to your created tab.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    page.locator('a[href^="/characters/"]').filter({ hasText: `${editedName} Copy` }),
  ).toBeVisible({ timeout: 10_000 });

  await originalShell.getByRole("button", { name: "Publish" }).click();
  await expect(
    page.getByText("Character is saved and awaiting publication preparation. Sharing starts after publication."),
  ).toBeVisible({ timeout: 10_000 });
  await expect(originalShell.getByText("awaiting publication", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  const sharedCharacterId = originalHref!.split("/").at(-1)!;
  expect(await prisma.character.findUnique({ where: { id: sharedCharacterId }, select: { status: true, visibility: true } }))
    .toEqual({ status: "approved", visibility: "public" });
  expect(await prisma.characterServing.findUnique({ where: { characterId: sharedCharacterId }, select: { state: true, currentReleaseId: true } }))
    .toEqual({ state: "inactive", currentReleaseId: null });

  await originalShell.getByRole("button", { name: "Delete character" }).click();
  await expect(page.getByText("Press Confirm delete to remove this character.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(originalCard).toBeVisible();

  await originalShell.getByRole("button", { name: "Confirm delete character" }).click();
  await expect(page.getByText("Character deleted.")).toBeVisible({ timeout: 10_000 });
  await expect(originalCard).toHaveCount(0, { timeout: 10_000 });
});

test("created removed character links to a prefilled Help Desk appeal", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "created-appeal");
  const { characterId, characterName, userId, decisionId } = await seedCreatedCharacterForStatus(email, "removed");
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/custom");
  await page.getByRole("button", { name: "created" }).click();
  const createdCard = page.locator('a[href^="/characters/"]').filter({ hasText: characterName });
  await expect(createdCard).toBeVisible({ timeout: 10_000 });
  const characterShell = createdCard.locator("xpath=..");
  await expect(characterShell.getByText("removed", { exact: true })).toBeVisible();

  const appealLink = characterShell.getByRole("link", {
    name: `Appeal decision for ${characterName}`,
  });
  await expect(appealLink).toBeVisible();
  const href = await appealLink.getAttribute("href");
  expect(href).toContain("/helpdesk?");
  const appealUrl = new URL(href ?? "", "http://127.0.0.1");
  expect(appealUrl.searchParams.get("appealTargetId")).toBe(characterId);

  await appealLink.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/helpdesk");
  expect(new URL(page.url()).hash).toBe("#appeals");

  const appealForm = page.getByTestId("appeal-form");
  await expect(appealForm.getByLabel("Target type")).toHaveValue("character");
  await expect(appealForm.getByLabel("Target ID or link")).toHaveValue(characterId);
  await expect(appealForm.getByLabel("Appeal details")).toHaveValue(
    new RegExp(`Please review this character decision again\\. Character: ${escapeRegExp(characterName)}\\.`),
  );
  await expect(page.getByTestId("appeal-status")).toContainText(/prefilled from your selected item/i);

  await appealForm.getByRole("button", { name: /submit appeal/i }).click();
  await expect(page.getByTestId("appeal-status")).toContainText(/Appeal submitted/);

  const appeal = await prisma.appeal.findFirst({
    where: { userId, targetType: "character", targetId: characterId },
  });
  expect(appeal).toMatchObject({
    appealText: `Please review this character decision again. Character: ${characterName}.`,
    status: "open",
    originalDecisionId: decisionId,
  });
  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((message) => !message.includes("favicon"))).toEqual([]);
});

test("create UI resumes a draft and prepares public characters for publication", async ({ page }) => {
  test.setTimeout(120_000);
  await startSignedInAdultSession(page, "create-review");
  const characterName = uniqueName("Create review");

  await page.goto("/create");
  await expect(page.getByTestId("create-step-identity")).toBeVisible();
  await page.getByLabel("Name").fill(characterName);
  await page.getByLabel("Age").fill("17");
  await page.getByTestId("create-next").click();
  // The refusal lands on the field itself: focused, marked invalid, described by its error.
  await expect(page.locator("#create-field-age")).toBeFocused();
  await expect(page.locator("#create-field-age")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#create-field-age")).toHaveAttribute("aria-describedby", "create-field-age-error");
  await expect(page.locator("#create-field-age-error")).toHaveText("Age must be between 18 and 120.");
  await expect(page.getByTestId("create-step-identity")).toBeVisible();

  await page.getByLabel("Age").fill("24");
  await page.getByTestId("create-next").click();
  await expect(page.getByTestId("create-step-appearance")).toBeVisible({ timeout: 10_000 });

  await page.reload();
  await expect(page.getByTestId("create-step-appearance")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("heading", { name: characterName })).toBeVisible();

  await page.getByLabel("Appearance").fill("editorial portrait lighting with a confident smile");
  await page.getByTestId("create-next").click();
  await expect(page.getByTestId("create-step-soul")).toBeVisible({ timeout: 10_000 });
  await page.getByLabel("Character promise").fill(
    "A curious storyteller who turns small moments into engaging conversations.",
  );
  await page.getByLabel("First message").fill("There you are. Tell me about your day.");
  await page.getByLabel("Additional details (optional)").fill(
    "A public review submission that verifies failed preview recovery and pending review UX.",
  );
  await page.getByTestId("create-next").click();
  await expect(page.getByTestId("create-step-preview")).toBeVisible({ timeout: 10_000 });

  await page.route("**/api/v1/character-drafts/**/preview", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: { code: "provider_unavailable", message: "Preview service unavailable." },
      }),
    });
  });
  await page.getByRole("button", { name: "Generate preview candidates", exact: true }).click();
  await expect(page.getByText("Checking is paused. Queued images keep generating. Check again later or use a ready image.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByText("Preview service unavailable.")).toBeVisible();
  await expect(page.getByTestId("create-next")).toBeDisabled();
  await expect(page.getByTestId("create-step-publish")).toHaveCount(0);

  await page.unroute("**/api/v1/character-drafts/**/preview");
  await generateAndChooseCharacterIdentity(page, true);
  const publishStep = page.getByTestId("create-step-publish");
  await expect(publishStep).toBeVisible({ timeout: 10_000 });
  await publishStep.getByRole("button", { name: "Public", exact: true }).click();
  await page.getByTestId("create-submit").click();
  await expect(
    page.getByText(`${characterName} is saved and awaiting publication preparation. Sharing starts after publication.`),
  ).toBeVisible({ timeout: 20_000 });

  await page.getByRole("link", { name: "View in My AI" }).click();
  await expect(page).toHaveURL(/\/custom/);
  await page.getByRole("button", { name: "created" }).click();
  const createdCard = page.locator('a[href^="/characters/"]').filter({ hasText: characterName });
  await expect(createdCard).toBeVisible({ timeout: 10_000 });
  await expect(createdCard.locator("xpath=..").getByText("awaiting publication", { exact: true })).toBeVisible();
  const character = await prisma.character.findFirstOrThrow({ where: { name: characterName } });
  expect(character).toMatchObject({ status: "approved", visibility: "public" });
  expect(await prisma.characterSubmission.findFirstOrThrow({ where: { characterId: character.id } }))
    .toMatchObject({ status: "approved", reviewerId: null, reviewedAt: null });
  expect(await prisma.characterServing.findUnique({ where: { characterId: character.id }, select: { state: true, currentReleaseId: true } }))
    .toEqual({ state: "inactive", currentReleaseId: null });
});

test("character detail signup redirect returns anonymous chat intent to the character", async ({
  page,
}) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/characters/melissa-burke" },
  });
  const email = uniqueEmail("character-signup-redirect");

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Chat" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    "/characters/melissa-burke?resume=chat",
  );
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Character Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  // The detail page consumes resume=chat and opens the chat the guest asked
  // for without a second click.
  await expect(page).toHaveURL(/\/chat\/[^/]+$/, { timeout: 15_000 });
});

test("character detail like signup redirect returns anonymous intent and persists", async ({
  page,
}) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/characters/melissa-burke" },
  });
  const email = uniqueEmail("character-like-signup-redirect");

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });
  const detailActions = page.getByTestId("character-detail-actions");
  await detailActions.getByRole("button", { name: "Like" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/characters/melissa-burke");
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Character Like Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByTestId("character-detail-actions").getByRole("button", { name: "Like" }).click();
  await expect(
    page.getByTestId("character-detail-actions").getByRole("button", { name: "Liked" }),
  ).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Character liked.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("character-detail-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("character-detail-status")).toHaveAttribute(
    "aria-live",
    "polite",
  );

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      prisma.characterLike.findUnique({
        where: { userId_characterId: { userId: user.id, characterId: "melissa-burke" } },
      }),
    )
    .not.toBeNull();

  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible({
    timeout: 10_000,
  });
  const likedProfileCard = page.locator('a[href^="/characters/melissa-burke"]').filter({
    hasText: "Melissa Burke",
  });
  await expect(likedProfileCard).toHaveCount(1, { timeout: 10_000 });
  await expect(likedProfileCard.locator("img")).toHaveAttribute("loading", "eager");
});

test("character detail generate signup redirect preserves character intent", async ({
  page,
}) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/characters/melissa-burke" },
  });
  const email = uniqueEmail("character-generate-signup-redirect");

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });

  const detailActions = page.getByTestId("character-detail-actions");
  const generateLink = detailActions.getByRole("link", { name: "Generate" });
  await expect(generateLink).toHaveAttribute("href", "/generate?characterId=melissa-burke");
  await generateLink.click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe("melissa-burke");
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue("melissa-burke", {
    timeout: 10_000,
  });

  const joinFree = page.locator("header").getByRole("link", { name: "Join Free" });
  await expect(joinFree).toHaveAttribute(
    "href",
    "/signup?next=%2Fgenerate%3FcharacterId%3Dmelissa-burke",
  );
  await joinFree.click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    "/generate?characterId=melissa-burke",
  );

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Character Generate Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe("melissa-burke");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue("melissa-burke", {
    timeout: 10_000,
  });
});

test("chat UI starts from character detail, sends a message, and persists history", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "chat-ui");
  const message = `hello from chat ui ${Date.now()}`;

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);

  const openingBubble = page.getByTestId("chat-message-assistant");
  await expect(openingBubble).toHaveCount(1, { timeout: 10_000 });
  await expect
    .poll(async () => (await openingBubble.textContent())?.trim().length ?? 0)
    .toBeGreaterThan(0);
  await expect(openingBubble.getByTestId("chat-regenerate")).toHaveCount(0);
  await expect(openingBubble.getByTestId("chat-play-voice")).toBeVisible();
  // Report sits behind the per-message "More actions" toggle.
  await expect(openingBubble.getByRole("button", { name: "More actions" })).toBeVisible();
  await expect(openingBubble.getByRole("button")).toHaveCount(2);
  await expectMessageActionsBelowContent(openingBubble);
  await openingBubble.getByRole("button", { name: "More actions" }).click();
  await expect(openingBubble.getByRole("button", { name: "Report message" })).toBeVisible();
  await openingBubble.getByRole("button", { name: "Fewer actions" }).click();

  const messageInput = page.getByRole("textbox", { name: "Message", exact: true });
  const sendButton = page.getByRole("button", { name: "Send message" });
  await expect(sendButton).toBeDisabled();
  await messageInput.fill("   ");
  await expect(sendButton).toBeDisabled();
  await messageInput.fill(message);
  await expect(sendButton).toBeEnabled();
  await sendButton.click();

  await expect(page.getByTestId("chat-message-user").filter({ hasText: message })).toBeVisible({
    timeout: 10_000,
  });
  const reportedMessage = page.getByTestId("chat-message-user").filter({ hasText: message });
  await reportedMessage.getByRole("button", { name: "More actions" }).click();
  await expect(reportedMessage.getByRole("button", { name: "Report message" })).toBeVisible();
  const reportedMessageId = await reportedMessage.getAttribute("data-message-id");
  expect(reportedMessageId).toBeTruthy();
  await reportedMessage.getByRole("button", { name: "Report message" }).click();
  await submitReportDialog(page, "Harassment, hate, or threats", "E2E: chat message report note.");
  await expect(page.getByText("Report submitted.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("chat-session-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("chat-session-status")).toHaveAttribute("aria-live", "polite");
  await expectContentReport("chat_message", reportedMessageId ?? "", {
    category: "harassment_or_hate",
    description: "E2E: chat message report note.",
  });
  const assistantReply = await expectAssistantReplyVisible(page);
  await expectMessageActionsBelowContent(reportedMessage);
  await expectMessageActionsBelowContent(assistantReply);

  await page.reload();
  await expect(page.getByTestId("chat-message-user").filter({ hasText: message })).toBeVisible({
    timeout: 10_000,
  });
  await expectAssistantReplyVisible(page);
});

test("chat UI opens Generate with character context and renders chat image attachments", async ({
  page,
}, testInfo) => {
  const { email } = await startSignedInAdultSession(page, "chat-image-ui");
  const character = await seedOwnedCharacterGenerationAuthority(email);
  const characterId = character.characterId;
  const message = `please make an image from this chat ${Date.now()}`;

  await page.goto(`/characters/${characterId}`);
  await expect(page.getByRole("heading", { name: character.characterName })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  const sessionId = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(sessionId).toBeTruthy();

  const headerGenerate = page.getByTestId("chat-generate-link");
  await expect(headerGenerate).toHaveAttribute("href", `/generate?characterId=${characterId}`);
  await headerGenerate.click();
  await expect(page).toHaveURL(new RegExp(`/generate\\?characterId=${characterId}$`), {
    timeout: 10_000,
  });
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue(characterId, {
    timeout: 10_000,
  });
  await page.goBack();
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/chat/${sessionId}`);

  await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByTestId("chat-message-user").filter({ hasText: message })).toBeVisible({
    timeout: 10_000,
  });
  await expectAssistantReplyVisible(page);
  const assistantBubble = page
    .getByTestId("chat-message-assistant")
    .filter({ has: page.getByTestId("chat-regenerate") });
  const assistantMessageId = await assistantBubble.getAttribute("data-message-id");
  expect(assistantMessageId).toBeTruthy();

  const firstTerminal = await prisma.chatTurn.findUniqueOrThrow({
    where: { assistantMessageId: assistantMessageId! },
    select: { id: true, attempt: true, assistantStatus: true, assistantContent: true, terminalEvidence: true },
  });
  await testInfo.attach("chat-image-first-terminal-accounting", {
    body: JSON.stringify(firstTerminal, null, 2), contentType: "application/json",
  });
  // The native call opens a quote. Extraction finds no separate text request.
  expect(firstTerminal).toMatchObject({
    attempt: 1,
    assistantStatus: "sent",
    assistantContent: "",
    terminalEvidence: {
      replyUsage: { promptTokens: 24, completionTokens: 16, reasoningTokens: null },
      execution: { steps: 2, toolCalls: 1 },
      tools: [{
        name: "request_character_media",
        callId: expect.stringMatching(/^call_/),
        effectScope: "turn_action",
        intent: { requestedNudity: "unspecified" },
      }],
    },
  });
  expect(firstTerminal.terminalEvidence).toHaveProperty("modelRequests.length", 2);
  expect(firstTerminal.terminalEvidence).toHaveProperty("modelRequests.1.purpose", "media_extraction");

  const quote = await prisma.chatTurnAttachment.findFirstOrThrow({
    where: { turn: { assistantMessageId: assistantMessageId! }, kind: "generated_image" },
    select: { id: true, generationJobId: true, status: true, errorCode: true, metadata: true },
  });
  expect(quote).toMatchObject({ status: "awaiting_confirmation", generationJobId: null });
  await expect(assistantBubble.getByTestId("chat-media-quote-card")).toBeVisible();
  const confirmation = page.waitForResponse(response =>
    response.request().method() === "POST" && response.url().includes(`/attachments/${quote.id}/media-quote/confirm`),
  );
  await assistantBubble.getByTestId("chat-media-quote-confirm").click();
  expect((await confirmation).status()).toBe(202);
  const attachment = await prisma.chatTurnAttachment.findUniqueOrThrow({ where: { id: quote.id } });
  expect(attachment.generationJobId).toBeTruthy();
  expect(firstTerminal.terminalEvidence).toHaveProperty("mediaResponse", { version: 1, attachmentId: attachment.id });
  await drainWorker(page.request, attachment.generationJobId!);
  const { id: mediaId } = await expectGeneratedAssetServed(page.request, attachment.generationJobId!);
  await page.reload();

  const completedImage = page.getByTestId("chat-image-attachment");
  await expect(completedImage).toBeVisible({ timeout: 10_000 });
  await expect(completedImage).toHaveAttribute("data-asset-id", mediaId);
  await expect(completedImage).toHaveAttribute("src", /\/user-content\/.+\/(?:thumbnail\.webp|content\.(?:jpg|png|webp))$/);
  await expect.poll(() => completedImage.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(completedImage).toHaveAttribute("alt", "Character image from this chat");
  const generatedJob = await prisma.generationJob.findUniqueOrThrow({ where: { id: attachment.generationJobId! } });
  expect(generatedJob.characterId).toBe(characterId);
  expect(generatedJob.sourceType).toBe("chat_image");
  expect(generatedJob.costDreamcoins).toBeGreaterThan(0);
  const debits = await prisma.dreamcoinLedger.findMany({
    where: { sourceId: generatedJob.id, delta: { lt: 0 } },
    select: { id: true, delta: true },
  });
  expect(debits).toHaveLength(1);
  expect(debits[0]?.delta).toBe(-generatedJob.costDreamcoins);

  // Reply regeneration recovers the existing card and runs only extraction;
  // it must neither select another media action nor charge for the image again.
  const regenerateResponse = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().includes(`/messages/${assistantMessageId}/regenerate`),
  );
  await assistantBubble.getByTestId("chat-regenerate").click();
  expect((await regenerateResponse).ok()).toBe(true);
  await expectAssistantReplyVisible(page);
  await expect.poll(() => prisma.chatTurn.findUnique({
    where: { assistantMessageId: assistantMessageId! }, select: { attempt: true, assistantStatus: true },
  })).toEqual({ attempt: 2, assistantStatus: "sent" });

  const regeneratedTerminal = await prisma.chatTurn.findUniqueOrThrow({
    where: { assistantMessageId: assistantMessageId! },
    select: { id: true, attempt: true, assistantStatus: true, assistantContent: true, terminalEvidence: true },
  });
  await testInfo.attach("chat-image-regenerated-terminal-accounting", {
    body: JSON.stringify(regeneratedTerminal, null, 2), contentType: "application/json",
  });
  expect(regeneratedTerminal).toMatchObject({
    attempt: 2,
    assistantStatus: "sent",
    assistantContent: "",
    terminalEvidence: {
      replyUsage: { promptTokens: 12, completionTokens: 8, reasoningTokens: null },
      execution: { steps: 1, toolCalls: 0 },
      tools: [],
      mediaResponse: { version: 1, attachmentId: attachment.id },
    },
  });
  expect(regeneratedTerminal.terminalEvidence).toHaveProperty("modelRequests.length", 1);
  expect(regeneratedTerminal.terminalEvidence).toHaveProperty("modelRequests.0.purpose", "media_extraction");
  await expect(assistantBubble.getByTestId("chat-image-attachment")).toHaveAttribute("data-asset-id", mediaId);
  expect(await prisma.chatTurnAttachment.findMany({
    where: { turn: { assistantMessageId: assistantMessageId! } },
    select: { id: true, generationJobId: true, mediaAssetId: true, status: true },
  })).toEqual([{ id: attachment.id, generationJobId: generatedJob.id, mediaAssetId: mediaId, status: "completed" }]);
  expect(await prisma.generationJob.count({ where: { characterId, sourceType: "chat_image" } })).toBe(1);
  expect(await prisma.mediaAsset.count({ where: { sourceJobId: generatedJob.id } })).toBe(1);
  expect(await prisma.dreamcoinLedger.findMany({
    where: { sourceId: generatedJob.id, delta: { lt: 0 } }, select: { id: true, delta: true },
  })).toEqual(debits);
  await expect(assistantBubble.getByRole("button", { name: "More like this" })).toBeVisible();
  await expect(assistantBubble.getByRole("button", { name: "Looks like them" })).toBeVisible();
  await expect(assistantBubble.getByRole("button", { name: "Doesn't match" })).toBeVisible();
  await expect(assistantBubble.getByRole("button", { name: "Use for identity" })).toBeVisible();
  await assistantBubble.getByRole("button", { name: "Looks like them" }).click();
  await expect(page.getByText("Thanks — this image looks like the character.")).toBeVisible();
  const feedbackUser = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  await expect
    .poll(() =>
      prisma.generationFeedback.findFirst({
        where: {
          actorId: feedbackUser.id,
          mediaAssetId: mediaId,
          dimension: "identity",
          value: "match",
          active: true,
        },
      }),
    )
    .not.toBeNull();

  await seedCompletedChatImageAttachment({
    email,
    sessionId,
    messageId: assistantMessageId ?? "",
    characterId,
    fixture: "blank",
  });
  await page.reload();
  await expect(assistantBubble.getByTestId("chat-image-preview-fallback")).toContainText(
    "Preview unavailable",
    { timeout: 10_000 },
  );
  await expect(assistantBubble.getByTestId("chat-image-attachment")).toHaveCount(1);
  await expect(assistantBubble.getByRole("button", { name: "More like this" })).toHaveCount(2);

  await assistantBubble.getByRole("button", { name: "More like this" }).first().click();
  await expect(page.getByText("Variation queued. It will appear in Generate and Gallery.")).toBeVisible({
    timeout: 10_000,
  });
  const variationJob = await prisma.generationJob.findFirstOrThrow({
    where: {
      sourceMeta: { path: ["sourceMediaId"], equals: mediaId },
      sourceType: "media_variation",
    },
    orderBy: { createdAt: "desc" },
  });
  expect(variationJob.characterId).toBe(characterId);
  expect(variationJob.userId).toBe(
    (await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id,
  );
  expect(variationJob.prompt).toContain("More like this image:");
  expect(variationJob.momentSpec).toBeTruthy();
  expect(variationJob.referenceSetRevisionId).toBe(character.referenceSetRevisionId);
  expect(variationJob.referenceManifest).not.toBeNull();
  expect(variationJob.idempotencyKey).toBeTruthy();
  expect(variationJob.controls).toMatchObject({
    generationQuoteAuthority: {
      schemaVersion: "generation-quote-authority-v1",
      profileId: variationJob.profileId,
      profileVersion: variationJob.profileVersion,
      outputCount: variationJob.outputCount,
      costDreamcoins: variationJob.costDreamcoins,
    },
  });

  // The attachment's Generate link selects the durable Main Turn and its image,
  // so Generate opens with that chat context rather than a bare character.
  const attachmentGenerate = assistantBubble.getByRole("link", { name: "Open in Generate" }).first();
  const generateTurn = await prisma.chatTurn.findUniqueOrThrow({
    where: { assistantMessageId: assistantMessageId! }, select: { id: true },
  });
  const generateHref = new URL((await attachmentGenerate.getAttribute("href"))!, page.url());
  expect(generateHref.pathname).toBe("/generate");
  expect(Object.fromEntries(generateHref.searchParams)).toEqual({
    characterId,
    chatSessionId: expect.any(String),
    chatTurnId: generateTurn.id,
    chatAttempt: "2",
    chatMediaAssetId: mediaId,
  });
  await attachmentGenerate.click();
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 10_000 }).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe(characterId);
  const generatorContext = page.getByTestId("generator-context");
  await expect(generatorContext).toContainText(
    "The original source and its available character identity are attached.",
    { timeout: 10_000 },
  );
  await expect(generatorContext.getByAltText("Original source image")).toBeVisible();
});

test("chat hub signup redirect returns anonymous user to the hub", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/chat" },
  });
  const email = uniqueEmail("chat-hub-signup-redirect");

  await page.goto("/chat");
  const authPanel = page.getByTestId("chat-hub-auth-required");
  await expect(authPanel).toBeVisible({ timeout: 10_000 });
  await expect(authPanel.getByRole("heading", { name: "Sign in to see your chats" })).toBeVisible();
  await expect(authPanel.getByRole("link", { name: "Log in" })).toHaveAttribute(
    "href",
    "/login?next=%2Fchat",
  );
  await expect(authPanel.getByRole("link", { name: "Join free" })).toHaveAttribute(
    "href",
    "/signup?next=%2Fchat",
  );
  const startPanel = page.getByTestId("chat-hub-start-panel");
  await expect(startPanel).toBeVisible();
  const featuredCharacter = startPanel.getByTestId("chat-hub-character-card").first();
  await expect(featuredCharacter).toBeVisible({ timeout: 10_000 });
  await expect(featuredCharacter).toHaveAttribute("aria-label", /^Chat with .+/);
  await expect(featuredCharacter).toHaveAttribute("href", /^\/characters\/[^/]+$/);
  await expect(startPanel.getByRole("link", { name: "Explore characters" })).toHaveAttribute(
    "href",
    "/",
  );
  await expect(startPanel.getByRole("link", { name: "Create private character" })).toHaveAttribute(
    "href",
    "/create",
  );
  await authPanel.getByRole("link", { name: "Join free" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/chat");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Chat Hub Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/chat");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your chats" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("heading", { name: "No chats yet" })).toBeVisible();
  await expect(page.getByTestId("chat-hub-start-panel")).toBeVisible();
  await expect(page.getByTestId("chat-hub-character-card")).toHaveCount(3);
});

test("chat hub exposes retryable load errors as an assertive alert", async ({ page }) => {
  await startSignedInAdultSession(page, "chat-hub-load-error");
  let failSessionsRequest = true;
  await page.route("**/api/v1/chat/sessions", (route) => {
    if (!failSessionsRequest) {
      void route.continue();
      return;
    }
    failSessionsRequest = false;
    void route.fulfill({
      body: JSON.stringify({ ok: false, error: { message: "forced chat hub failure" } }),
      contentType: "application/json",
      status: 500,
    });
  });

  await page.goto("/chat");
  const status = page.getByTestId("chat-hub-status");
  await expect(status).toContainText("Couldn't load your chats", { timeout: 10_000 });
  await expect(status).toHaveAttribute("role", "alert");
  await expect(status).toHaveAttribute("aria-live", "assertive");

  await status.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("heading", { name: "No chats yet" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId("chat-hub-start-panel")).toBeVisible();
});

test("chat session deep links prompt anonymous users to log back in", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "chat-session-auth-return");

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  const sessionPath = new URL(page.url()).pathname;
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible({
    timeout: 10_000,
  });

  await page.context().clearCookies();
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: sessionPath },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  await page.goto(sessionPath);

  const authPanel = page.getByTestId("chat-session-auth-required");
  await expect(authPanel).toBeVisible({ timeout: 10_000 });
  await expect(authPanel.getByRole("heading", { name: "Log in to continue this chat" })).toBeVisible();
  await expect(authPanel.getByRole("link", { name: "Log in" })).toHaveAttribute(
    "href",
    `/login?next=${encodeURIComponent(sessionPath)}`,
  );
  await expect(authPanel.getByRole("link", { name: "Join free" })).toHaveAttribute(
    "href",
    "/signup?next=%2Fchat",
  );
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
  await expect(page.getByText("Chat unavailable")).toHaveCount(0);

  await authPanel.getByRole("link", { name: "Log in" }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/login");
  expect(new URL(page.url()).searchParams.get("next")).toBe(sessionPath);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Login" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe(sessionPath);
  const me = await page.request.get("/api/v1/me");
  const body = await me.json();
  expect(body.data.user?.email).toBe(email);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible({
    timeout: 10_000,
  });
});

test("chat UI preserves input and shows upgrade path at the free daily limit", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "chat-quota");
  const userId = await seedChatDailyQuotaAtLimit(email);
  const draft = `quota draft ${Date.now()}`;

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  const sessionPath = new URL(page.url()).pathname;

  const messageInput = page.getByRole("textbox", { name: "Message", exact: true });
  await messageInput.fill(draft);
  const rejectedSend = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/v1/chat/sessions/${sessionPath.split("/").at(-1)}/messages`)
    .then((response) => response.status());
  await page.getByRole("button", { name: "Send message" }).click();
  expect(await rejectedSend).toBe(402);

  await expect(page.getByText("Daily free message limit reached.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId("chat-session-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("chat-session-status")).toHaveAttribute("aria-live", "polite");
  const upgradeLink = page.getByRole("link", { name: "Upgrade for unlimited messages" });
  await expect(upgradeLink).toBeVisible();
  await expect(upgradeLink).toHaveAttribute(
    "href",
    `/upgrade?returnTo=${encodeURIComponent(sessionPath)}`,
  );
  await expect(messageInput).toHaveValue(draft);
  await expect(page.getByTestId("chat-message-user").filter({ hasText: draft })).toHaveCount(0);

  expect(await prisma.chatTurn.count({ where: { session: { userId }, userContent: draft } })).toBe(0);
  expect(await prisma.chatTurnUsageFact.count({ where: { userId } })).toBe(FREE_DAILY_MESSAGES);
  // Checkout activation is outside this audit. The retained core boundary is a truthful recovery link and an intact draft.
});

test("chat UI requires the quoted Voice price confirmation and reuses accepted clips", async ({ page }) => {
  await page.addInitScript(() => {
    const originalPause = window.HTMLMediaElement.prototype.pause;
    window.HTMLMediaElement.prototype.play = function play() {
      window.dispatchEvent(
        new CustomEvent("e2e-audio-play", { detail: { src: this.currentSrc || this.src } }),
      );
      return Promise.resolve();
    };
    window.HTMLMediaElement.prototype.pause = function pause() {
      window.dispatchEvent(
        new CustomEvent("e2e-audio-pause", { detail: { src: this.currentSrc || this.src } }),
      );
      return originalPause.call(this);
    };
  });
  const { email } = await startSignedInAdultSession(page, "chat-voice");
  const characterId = "melissa-burke";
  const userId = await grantVoicePlayback(email);
  const { assistantMessageId, assistantText, sessionId } = await seedCompletedVoiceChat(
    page,
    characterId,
  );
  const voiceRequests: unknown[] = [];
  const voiceQuoteRequests: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/v1/generation/voice") voiceRequests.push(request.postDataJSON());
    if (pathname === "/api/v1/generation/voice/quote") voiceQuoteRequests.push(request.postDataJSON());
  });
  const sessionResponse = await page.request.get(`/api/v1/chat/sessions/${sessionId}`);
  expect(sessionResponse.ok()).toBe(true);
  expect((await sessionResponse.json()).data.session.ownerScope).toBe(`user:${userId}`);
  const balanceBefore = (await prisma.dreamcoinLedger.aggregate({
    where: { userId }, _sum: { delta: true },
  }))._sum.delta ?? 0;

  await page.goto(`/chat/${sessionId}`);
  const assistantBubble = page.getByTestId("chat-message-assistant").filter({
    hasText: assistantText,
  });
  await expect(assistantBubble).toBeVisible({ timeout: 10_000 });
  await expect(assistantBubble).toHaveAttribute("data-message-id", assistantMessageId);

  const playButton = assistantBubble.getByRole("button", { name: "Play voice" });
  await expect(playButton).toBeVisible();
  expect(voiceRequests).toHaveLength(0);
  expect(voiceQuoteRequests).toHaveLength(0);
  expect(await prisma.mediaAsset.count({ where: { ownerId: userId, type: "voice" } })).toBe(0);

  const quoteResponse = page.waitForResponse((response) =>
    response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/v1/generation/voice/quote",
  );
  await playButton.click();
  const quotedResponse = await quoteResponse;
  expect(quotedResponse.ok()).toBe(true);
  const quote = voiceClipQuoteSchema.parse((await quotedResponse.json()).data.quote);
  expect(quote).toMatchObject({ accepted: false, alreadyDelivered: false, allowanceMinutes: 30 });
  expect(quote.quoteToken).toEqual(expect.any(String));
  expect(quote.maxCostDreamcoins).toBe(quote.overflowCostDreamcoins);
  expect(quote.remainingAllowanceMs).toBeGreaterThan(0);
  const priceConfirmation = assistantBubble.getByRole("group", { name: "Voice playback price" });
  await expect(priceConfirmation).toBeVisible();
  await expect(priceConfirmation).toContainText(quote.maxCostDreamcoins === 0
    ? "no coin charge" : `up to ${quote.maxCostDreamcoins} Dreamcoins`);
  await expect(priceConfirmation).toContainText(`Your balance: ${balanceBefore} coins.`);
  expect(voiceRequests).toHaveLength(0);
  expect(await prisma.voiceClipRequest.count({ where: { userId } })).toBe(0);

  // Reading a price is not consent. Cancel must leave provider admission,
  // delivery and the wallet unchanged before a separately confirmed Play.
  await priceConfirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(priceConfirmation).toHaveCount(0);
  expect(voiceRequests).toHaveLength(0);
  expect((await prisma.dreamcoinLedger.aggregate({ where: { userId }, _sum: { delta: true } }))._sum.delta ?? 0).toBe(balanceBefore);
  const replacementQuoteResponse = page.waitForResponse((response) =>
    response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/v1/generation/voice/quote",
  );
  await playButton.click();
  const replacementResponse = await replacementQuoteResponse;
  expect(replacementResponse.ok()).toBe(true);
  const acceptedQuote = voiceClipQuoteSchema.parse((await replacementResponse.json()).data.quote);
  await expect(priceConfirmation).toBeVisible();
  await expect(priceConfirmation).toContainText(acceptedQuote.maxCostDreamcoins === 0
    ? "no coin charge" : `up to ${acceptedQuote.maxCostDreamcoins} Dreamcoins`);
  expect(voiceRequests).toHaveLength(0);
  const voiceResponse = page.waitForResponse((response) =>
    response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/v1/generation/voice",
  );
  await priceConfirmation.getByRole("button", { name: "Confirm and play", exact: true }).click();
  const deliveredResponse = await voiceResponse;
  expect(deliveredResponse.status()).toBe(201);
  expect(voiceQuoteRequests).toEqual(Array.from({ length: 2 }, () => ({
    characterId, messageId: assistantMessageId, sessionId, text: assistantText, intent: "play",
  })));
  expect(voiceRequests).toEqual([{
    characterId, messageId: assistantMessageId, sessionId, text: assistantText, intent: "play",
    quoteToken: acceptedQuote.quoteToken,
  }]);
  await expect
    .poll(async () => {
      const asset = await prisma.mediaAsset.findFirst({
        where: {
          ownerId: userId,
          type: "voice",
          deletedAt: null,
          metadata: { path: ["messageId"], equals: assistantMessageId },
        },
        select: { contentType: true, metadata: true, url: true },
      });
      return asset
        ? {
            contentType: asset.contentType,
            cost: (asset.metadata as { costDreamcoins?: number }).costDreamcoins,
            url: asset.url,
          }
        : null;
    }, { timeout: 10_000 })
    .toMatchObject({
      contentType: expect.stringMatching(/^audio\//),
      cost: 0,
      url: expect.stringContaining("/api/v1/media/"),
    });
  const acceptedRequest = await prisma.voiceClipRequest.findUniqueOrThrow({
    where: { userId_messageId_replyAttempt: { userId, messageId: assistantMessageId, replyAttempt: 1 } },
    include: { usageFacts: true },
  });
  expect(acceptedRequest.billingAuthority).toMatchObject({
    userId, intent: "play", maxCostDreamcoins: acceptedQuote.maxCostDreamcoins,
    overflowCostDreamcoins: acceptedQuote.overflowCostDreamcoins, allowanceMinutes: 30,
  });
  expect(acceptedRequest.usageFacts).toHaveLength(1);
  expect(acceptedRequest.usageFacts[0]).toMatchObject({ costDreamcoins: 0, mediaAssetId: acceptedRequest.mediaAssetId });
  expect((await prisma.dreamcoinLedger.aggregate({ where: { userId }, _sum: { delta: true } }))._sum.delta ?? 0).toBe(balanceBefore);
  const stopButton = assistantBubble.getByRole("button", { name: "Stop voice" });
  await expect(stopButton).toBeVisible({ timeout: 30_000 });
  await expect(stopButton).toHaveAttribute("data-state", "playing");
  await expect(stopButton).toHaveAttribute("aria-pressed", "true");
  await stopButton.click();
  await playButton.click();
  await expect(stopButton).toHaveAttribute("data-state", "playing");
  expect(voiceRequests).toHaveLength(1);
  expect(voiceQuoteRequests).toHaveLength(2);
  expect(await prisma.mediaAsset.count({ where: { ownerId: userId, type: "voice" } })).toBe(1);

  await page.reload();
  await expect(playButton).toBeVisible();
  const replayQuoteResponse = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/v1/generation/voice/quote");
  const replayVoiceResponse = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/v1/generation/voice");
  await playButton.click();
  const replayQuote = voiceClipQuoteSchema.parse((await (await replayQuoteResponse).json()).data.quote);
  expect(replayQuote).toMatchObject({ accepted: true, alreadyDelivered: true, maxCostDreamcoins: 0, quoteToken: null });
  expect((await replayVoiceResponse).status()).toBe(200);
  await expect(stopButton).toHaveAttribute("data-state", "playing");
  await expect(priceConfirmation).toHaveCount(0);
  expect((await prisma.voiceClipRequest.findUniqueOrThrow({
    where: { id: acceptedRequest.id }, include: { usageFacts: true },
  })).usageFacts).toEqual(acceptedRequest.usageFacts);
  expect((await prisma.dreamcoinLedger.aggregate({ where: { userId }, _sum: { delta: true } }))._sum.delta ?? 0).toBe(balanceBefore);
});

// P1-A management controls (plan §10.3): edit latest user turn, regenerate,
// delete message, no-memory toggle, and the session list drawer — all over the
// real chat service.
test("chat UI exposes edit, regenerate, delete, memory toggle, and the session list", async ({
  page,
}) => {
  const { email } = await startSignedInAdultSession(page, "chat-manage");
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const message = `manage me ${Date.now()}`;
  const editedMessage = `edited chat turn ${Date.now()}`;

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);

  await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByTestId("chat-message-user").filter({ hasText: message })).toBeVisible({
    timeout: 10_000,
  });
  await expectAssistantReplyVisible(page);

  // Edit the latest user turn; the paired assistant bubble regenerates in place.
  const userBubble = page.getByTestId("chat-message-user").filter({ hasText: message });
  await userBubble.getByRole("button", { name: "More actions" }).click();
  await userBubble.getByTestId("chat-edit-message").click();
  await page.getByTestId("chat-edit-input").fill(editedMessage);
  const edited = page.waitForResponse((response) =>
    response.request().method() === "PATCH" && /\/messages\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  await page.getByTestId("chat-save-edit").click();
  const editResponse = await edited;
  expect(editResponse.status()).toBe(202);
  const editResult = await editResponse.json() as { assistantMessageId: string; attempt: number };
  expect(editResult.attempt).toBe(2);
  await expect.poll(() => prisma.chatTurn.findUnique({
    where: { assistantMessageId: editResult.assistantMessageId },
    select: { attempt: true, assistantStatus: true },
  })).toEqual({ attempt: 2, assistantStatus: "sent" });
  await expect(page.getByTestId("chat-message-user").filter({ hasText: editedMessage })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId("chat-message-user").filter({ hasText: message })).toHaveCount(0);
  await expectAssistantReplyVisible(page);

  // Regenerate: the single reply bubble refreshes its content; the immutable
  // opening remains a separate, non-regenerable assistant message.
  await expect.poll(() => hasPendingCompanionMemoryMutation(prisma, user.id, "melissa-burke")).toBe(false);
  const regenerated = page.waitForResponse((response) =>
    response.request().method() === "POST" && /\/messages\/[^/]+\/regenerate$/.test(new URL(response.url()).pathname),
  );
  await page.getByTestId("chat-message-assistant").getByTestId("chat-regenerate").click();
  const regenerateResponse = await regenerated;
  expect(regenerateResponse.status()).toBe(202);
  expect(regenerateResponse.request().postDataJSON()).toEqual({ attempt: 2 });
  await expectAssistantReplyVisible(page);
  await expect.poll(() => prisma.chatTurn.findUnique({
    where: { assistantMessageId: editResult.assistantMessageId },
    select: { attempt: true, assistantStatus: true },
  })).toEqual({ attempt: 3, assistantStatus: "sent" });

  // No-memory toggle flips the header copy to the incognito explanation.
  const sessionId = new URL(page.url()).pathname.split("/").at(-1)!;
  const memoryToggled = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/v1/chat/sessions/${sessionId}/memory`,
  );
  await page.getByTestId("memory-toggle").click();
  expect((await memoryToggled).status()).toBe(200);
  await expect(page.getByText(/No-memory: this character won't read/)).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(() => hasPendingCompanionMemoryMutation(prisma, user.id, "melissa-burke")).toBe(false);

  // Session list drawer lists at least this conversation.
  await page.getByTestId("session-list-open").click();
  await expect(page.getByTestId("session-list-item").first()).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Close your chats" }).click();

  // Delete the user message only after explicit confirmation; the first click
  // arms the row but must not remove the persisted message.
  const editedBubbleBeforeConfirm = page
    .getByTestId("chat-message-user")
    .filter({ hasText: editedMessage });
  await editedBubbleBeforeConfirm.getByRole("button", { name: "More actions" }).click();
  await editedBubbleBeforeConfirm.getByTestId("chat-delete-message").click();
  await expectMessageActionsBelowContent(editedBubbleBeforeConfirm);
  await expect(page.getByText("Press Confirm delete to remove your message and the reply.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    editedBubbleBeforeConfirm.getByRole("button", { name: "Confirm delete message" }),
  ).toBeVisible();
  await page.reload();
  const editedBubbleAfterFirstClick = page
    .getByTestId("chat-message-user")
    .filter({ hasText: editedMessage });
  await expect(editedBubbleAfterFirstClick).toBeVisible({ timeout: 10_000 });
  await editedBubbleAfterFirstClick.getByRole("button", { name: "More actions" }).click();
  await editedBubbleAfterFirstClick.getByTestId("chat-delete-message").click();
  const deletedMessagePath = new URL(editResponse.url()).pathname;
  // The second tab adopts a saved reply while the first tab's confirmed
  // delete is in transit. Both operations hit Main, in a deterministic order.
  const secondTab = await page.context().newPage();
  let releaseDelete!: () => void;
  const held = new Promise<void>(resolve => { releaseDelete = resolve; });
  try {
    await secondTab.goto(page.url());
    await secondTab.getByRole("button", { name: "Previous version" }).click();
    const useReply = secondTab.getByTestId("chat-use-reply-version");
    await expect(useReply).toBeVisible();
    await page.route(editResponse.url(), async route => {
      await held;
      await route.continue();
    }, { times: 1 });
    const stale = page.waitForResponse(response => response.request().method() === "DELETE" && response.url() === editResponse.url());
    const requested = page.waitForRequest(request => request.method() === "DELETE" && request.url() === editResponse.url());
    await editedBubbleAfterFirstClick.getByRole("button", { name: "Confirm delete message" }).click();
    expect((await requested).postDataJSON()).toEqual({ attempt: 3 });
    const selected = secondTab.waitForResponse(response => response.url().endsWith("/versions/select"));
    await useReply.click();
    const adoption = await selected;
    expect(adoption.status()).toBe(200);
    expect(await adoption.json()).toMatchObject({ attempt: 4, status: "sent" });
    releaseDelete();
    expect((await stale).status()).toBe(409);
    await expect(page.getByText("This reply changed. Review it before deleting.")).toBeVisible();
    await expect(editedBubbleAfterFirstClick.getByRole("button", { name: "Confirm delete message" })).toHaveCount(0);
    const retained = await prisma.chatTurn.findUniqueOrThrow({
      where: { assistantMessageId: editResult.assistantMessageId }, select: { id: true, attempt: true, assistantStatus: true },
    });
    expect(retained).toMatchObject({ attempt: 4, assistantStatus: "sent" });
    expect(await prisma.chatTurnUsageFact.count({ where: { turnId: retained.id } })).toBe(1);
  } finally {
    releaseDelete();
    await secondTab.close();
  }
  const moreActions = editedBubbleAfterFirstClick.getByRole("button", { name: "More actions" });
  if (await moreActions.isVisible()) await moreActions.click();
  await editedBubbleAfterFirstClick.getByTestId("chat-delete-message").click();
  const deleted = page.waitForResponse((response) =>
    response.request().method() === "DELETE" && new URL(response.url()).pathname === deletedMessagePath,
  );
  await editedBubbleAfterFirstClick
    .getByRole("button", { name: "Confirm delete message" })
    .click();
  const deletion = await deleted;
  expect(deletion.status()).toBe(200);
  expect(deletion.request().postDataJSON()).toEqual({ attempt: 4 });
  await expect.poll(() => prisma.chatTurn.findUnique({
    where: { assistantMessageId: editResult.assistantMessageId },
  })).toBeNull();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await expect(page.getByTestId("chat-message-user").filter({ hasText: editedMessage })).toHaveCount(0, {
    timeout: 10_000,
  });
});

test("chat session drawer renames, archives, and redirects after deleting the current chat", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "chat-session-drawer");
  const renamedTitle = `Renamed chat ${Date.now()}`;

  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);

  let failDrawerRequest = true;
  await page.route("**/api/v1/chat/sessions", async (route) => {
    if (!failDrawerRequest) {
      await route.continue();
      return;
    }
    failDrawerRequest = false;
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: { message: "forced drawer failure" } }),
    });
  });

  await page.getByTestId("session-list-open").click();
  const drawerStatus = page.getByTestId("chat-drawer-status");
  await expect(drawerStatus).toContainText("Couldn't load your chats.", { timeout: 10_000 });
  await expect(drawerStatus).toHaveAttribute("role", "alert");
  await expect(drawerStatus).toHaveAttribute("aria-live", "assertive");
  await drawerStatus.getByRole("button", { name: "Retry" }).click();

  const sessionRow = page.getByTestId("session-list-item").first();
  await expect(sessionRow).toBeVisible({ timeout: 10_000 });

  await sessionRow.getByTestId("session-rename").click();
  await sessionRow.getByRole("textbox", { name: "Rename chat" }).fill(renamedTitle);
  await sessionRow.getByRole("textbox", { name: "Rename chat" }).press("Enter");
  await expect(sessionRow.getByText(renamedTitle)).toBeVisible({ timeout: 10_000 });

  // Archive is one-way, so the drawer asks once before doing it.
  await sessionRow.getByTestId("session-archive").click();
  await expect(sessionRow.getByTestId("session-archive")).toHaveAccessibleName("Confirm archive chat");
  await sessionRow.getByTestId("session-archive").click();
  await expect(sessionRow.getByText("Archived")).toBeVisible({ timeout: 10_000 });

  await sessionRow.getByTestId("session-delete").click();
  await expect(sessionRow.getByRole("button", { name: "Confirm delete chat" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(sessionRow).toBeVisible();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  await sessionRow.getByRole("button", { name: "Confirm delete chat" }).click();
  await expect(page).toHaveURL(/\/chat$/, { timeout: 10_000 });
  await expect(page.getByRole("heading", { name: "Your chats" })).toBeVisible({
    timeout: 10_000,
  });
});

test("chat memory panel controls memory mode and clears character memory", async ({
  page,
}) => {
  const { email } = await startSignedInAdultSession(page, "chat-memory-panel");
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });


  await page.goto("/characters/melissa-burke");
  await expect(page.getByRole("heading", { name: "Melissa Burke" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  const originalSessionUrl = page.url();
  await expect(page.getByTestId("relationship-badge")).toHaveCount(0);
  await expect(page.getByTestId("relationship-reset")).toHaveCount(0);

  await page.getByTestId("memory-panel-open").click();
  const memoryToggle = page.getByTestId("memory-toggle").last();
  await expect(memoryToggle).toHaveAttribute("aria-pressed", "true");
  await memoryToggle.click();
  await expect(memoryToggle).toHaveAttribute("aria-pressed", "false", { timeout: 10_000 });
  await memoryToggle.click();
  await expect(memoryToggle).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 });

  await expect.poll(() => hasPendingCompanionMemoryMutation(prisma, user.id, "melissa-burke")).toBe(false);
  const canonicalRelationshipPath = await seedCanonicalRelationshipFile(user.id, "melissa-burke");
  await page.getByTestId("memory-clear").click();
  await expect(page.getByRole("button", { name: "Confirm clear memory" })).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(() => fileExists(canonicalRelationshipPath)).toBe(true);
  const cleared = page.waitForResponse((response) =>
    response.request().method() === "DELETE" && new URL(response.url()).pathname === "/api/v1/chat/memory/melissa-burke",
  ).then((response) => ({ status: response.status() }));
  await page.getByRole("button", { name: "Confirm clear memory" }).click();
  const clearResponse = await cleared;
  expect(clearResponse.status).toBe(200);
  const purge = await prisma.mainOutboxEvent.findFirstOrThrow({
    where: { aggregateId: `${user.id}:melissa-burke`, eventType: MAIN_TO_CHAT_EVENTS.companionMemoryPurgeRequestedV1 },
    orderBy: { createdAt: "desc" }, select: { id: true },
  });
  await expect(page).not.toHaveURL(originalSessionUrl);
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  expect(await prisma.recentChat.findUnique({
    where: { sessionId: new URL(originalSessionUrl).pathname.split("/").at(-1)! },
    select: { status: true, memoryEnabled: true },
  })).toEqual({ status: "archived", memoryEnabled: false });
  await expect.poll(() => prisma.mainOutboxEvent.findUnique({
    where: { id: purge.id }, select: { status: true },
  })).toEqual({ status: "delivered" });
  await expect.poll(() => fileExists(canonicalRelationshipPath)).toBe(false);
  await test.info().attach("memory-clear-authority", {
    contentType: "application/json",
    body: JSON.stringify({ httpStatus: clearResponse.status, eventId: purge.id, originalSessionUrl, currentSessionUrl: page.url(), purgeStatus: "delivered", canonicalFileRemoved: true }, null, 2),
  });
  await expect(page.getByTestId("relationship-badge")).toHaveCount(0);
});

test("generator UI explains config load failures instead of showing a fake zero balance", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "generate-config-error");
  let configUnavailable = true;
  await page.route("**/api/v1/generation/config", (route) => {
    if (!configUnavailable) return route.fallback();
    return route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: { message: "Age verification required" },
      }),
    });
  });

  await page.goto("/generate");

  // On config-load failure the balance area shows a clear retry affordance (not a
  // permanent "Loading..." and not a fake "0 coins"), plus the underlying error message.
  await expect(page.getByText("Couldn't load generator. Retry.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByText("Age verification required")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByText("Loading...", { exact: true })).toHaveCount(0);
  await expect(page.getByText("0 coins", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: "Generator unavailable",
      exact: true,
    }),
  ).toBeDisabled();

  configUnavailable = false;
  const privateJobsReloaded = page.waitForResponse(
    (response) =>
      response.url().includes("/api/v1/generation/jobs?") &&
      response.status() === 200,
  );
  await page.getByRole("button", {
    name: "Couldn't load generator. Retry.",
  }).click();
  await privateJobsReloaded;
  await expect(page.getByText("Age verification required")).toHaveCount(0);
  await expect(
    page.locator("form").getByText(/^\d[\d,]* coins$/).first(),
  ).toBeVisible();
});

test("generator UI blocks insufficient-balance requests with a coin store path", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "generate-low-balance");
  await clearDreamcoins(email);
  const returnTarget = "/generate?characterId=lola-moonstruck";

  await page.goto(returnTarget);

  const insufficientBalance = page.getByTestId("generator-insufficient-balance");
  await expect(insufficientBalance).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue("lola-moonstruck");
  await expect(insufficientBalance).toContainText("Need 5 coins");
  await expect(insufficientBalance).toContainText("you have 0");
  await expect(insufficientBalance).toHaveAttribute(
    "href",
    `/coins?returnTo=${encodeURIComponent(returnTarget)}`,
  );
  await expect(insufficientBalance.getByText("Get coins")).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate" })).toBeDisabled();
});

test("mobile generator keeps queued job feedback in view after submit", async ({ page }) => {
  await startSignedInAdultSession(page, "mobile-generate-scroll");
  await page.setViewportSize({ width: 390, height: 812 });

  await page.goto("/generate?characterId=melissa-burke");
  const generate = page.getByRole("button", { name: "Generate without a prompt · 5 coins" });
  await expect(generate).toBeEnabled({ timeout: 45_000 });
  await page.getByRole("button", { name: "Gallery", exact: true }).click();
  await expect(page.getByRole("button", { name: "Images", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Videos", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await generate.scrollIntoViewIfNeeded();
  await generate.click();

  const jobCard = page.getByTestId("generator-job-card").first();
  await expect(jobCard).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(
      async () => {
        const [box, viewport] = await Promise.all([
          jobCard.boundingBox(),
          page.evaluate(() => ({ height: window.innerHeight })),
        ]);
        return Boolean(box && box.y >= 0 && box.y < viewport.height);
      },
      { timeout: 5_000 },
    )
    .toBe(true);
});

test("generator UI explains failed and blocked job recovery states", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "generate-recovery-states");
  const { blockedJobId, failedJobId } = await seedGenerationRecoveryJobs(email);

  await page.goto("/generate");

  const failedCard = page.locator(`[data-generation-job-id="${failedJobId}"]`);
  await expect(failedCard).toBeVisible({ timeout: 45_000 });
  await expect(failedCard).toContainText("Failed: The generator timed out. Your coins are back — try again.");
  await expect(
    failedCard.getByRole("button", {
      name: "Retry price unavailable",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(failedCard).toContainText(
    "The failed generation job's pinned profile version is unavailable",
  );
  await expect(
    failedCard.getByRole("button", {
      name: "Retry price check",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    failedCard.getByRole("button", {
      name: "Retry",
      exact: true,
    }),
  ).toHaveCount(0);

  const blockedCard = page.locator(`[data-generation-job-id="${blockedJobId}"]`);
  await expect(blockedCard).toBeVisible({ timeout: 10_000 });
  await expect(blockedCard).toContainText("Blocked: request_blocked");
  await expect(
    blockedCard.getByRole("button", {
      name: "Retry",
      exact: true,
    }),
  ).toHaveCount(0);
  const helpLink = blockedCard.getByRole("link", { name: "Get help" });
  await expect(helpLink).toBeVisible();
  await expect(helpLink).toHaveAttribute("href", "/helpdesk");
});

test("generator Image Edit queues a variation from a gallery source", async ({ page }) => {
  test.setTimeout(120_000);
  const { email } = await startSignedInAdultSession(page, "generate-image-edit");
  const { mediaId: sourceMediaId } =
    await seedOwnedCharacterGenerationAuthority(email);

  await page.goto("/generate");
  const imageEdit = page.getByRole("button", { name: "Image Edit" });
  await expect(imageEdit).toBeVisible({ timeout: 45_000 });
  await imageEdit.click();

  const panel = page.getByTestId("image-edit-panel");
  await expect(panel).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByRole("button", {
      name: "Select a source image",
      exact: true,
    }),
  ).toBeDisabled();

  const sourceCard = panel.locator(`[data-media-id="${sourceMediaId}"]`);
  await expect(sourceCard).toBeVisible({ timeout: 10_000 });
  await sourceCard.click();
  await expect(sourceCard).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("textbox", { name: "Edit instructions" }).fill(
    "Change the outfit to a deep red velvet jacket and keep the background unchanged.",
  );
  // Edit instructions are free; a user-written negative prompt is a Premium
  // control, so a free account sees it locked instead of hitting a 402.
  await expect(page.getByRole("textbox", { name: "Negative Prompt" })).toBeDisabled();
  await expect(page.getByText("Negative prompts are a Premium control.")).toBeVisible();
  const createEdit = page.getByRole("button", {
    name: /^Create edit · \d[\d,]* coins$/,
  });
  await expect(createEdit).toBeEnabled({ timeout: 10_000 });

  await createEdit.click();
  await expect(page.getByText("Image edit queued.")).toBeVisible({ timeout: 10_000 });
  const job = await latestImageJob(page.request);
  const stored = await prisma.generationJob.findUniqueOrThrow({
    where: { id: job.id },
    select: {
      outputCount: true,
      profileId: true,
      sourceId: true,
      sourceMeta: true,
      sourceType: true,
      prompt: true,
      negativePrompt: true,
    },
  });
  expect(stored.outputCount).toBe(1);
  expect(stored.profileId).toBe("character-image-variation");
  expect(stored.sourceType).toBe("media_variation");
  expect(stored.sourceId).toContain(`media:${sourceMediaId}:variation:`);
  expect(stored.sourceMeta).toMatchObject({ sourceMediaId });
  expect(stored.prompt).toContain("Requested edit: Change the outfit to a deep red velvet jacket");

  await drainWorker(page.request, job.id);
  await expect(page.getByText("Generation complete.")).toBeVisible({ timeout: 10_000 });
});

test("generator Gallery replaces tiny completed media with a preview fallback", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "generate-tiny-media");
  const { mediaId: tinyMediaId } = await seedOwnedIdentityMedia(email);
  const blankMediaId = await seedBlankGalleryMedia(email);

  await page.goto("/generate");
  for (const mediaId of [tinyMediaId, blankMediaId]) {
    const mediaCard = page.locator(`[data-media-id="${mediaId}"]`);
    await expect(mediaCard).toBeVisible({ timeout: 10_000 });
    await expect(mediaCard.getByTestId("gallery-media-preview-fallback")).toContainText(
      "Preview unavailable",
    );
    await expect(mediaCard.getByTestId("gallery-media-image")).toHaveCount(0);
    await expect(mediaCard.getByRole("button", { name: "Download" })).toBeVisible();
    await expect(mediaCard.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
    await expect(mediaCard.getByRole("button", { name: "Report" })).toBeVisible();
  }
});

test("generator UI queues an image job and surfaces completed media in the gallery", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { email } = await startSignedInAdultSession(page, "generate");
  const publicCharacter = await seedCommunityDreamer();
  const ownedIdentityMedia = await seedOwnedCharacterGenerationAuthority(email);
  const legacyMediaId = await seedLegacyPlaceholderMedia(email);
  await page.addInitScript(() => {
    window.open = function () {
      return {
        opener: null,
        location: { href: "" },
        close: () => undefined,
      } as Window;
    };
  });

  await page.goto(`/generate?characterId=${publicCharacter.characterId}`);
  const generate = page.getByRole("button", { name: "Generate" });
  // Generate enables once generator config (balance/models) loads. The standalone server
  // can be slow to serve the first /generate after a heavy suite run on a shared machine
  // (the page loads in ~3s in isolation); allow generous slack so this isn't flaky.
  await expect(generate).toBeEnabled({ timeout: 45_000 });
  await expect(page.getByRole("button", { name: "Video", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Videos", exact: true })).toBeVisible();
  await generate.click();

  await expectGenerationAccepted(page);
  const job = await latestImageJob(page.request);
  await drainWorker(page.request, job.id);

  await expect(page.getByText("Generation complete.")).toBeVisible({ timeout: 10_000 });
  const completedAsset = await expectGeneratedAssetServed(page.request, job.id);
  const latestResults = page.getByTestId("generator-latest-results");
  await expect(latestResults).toBeVisible({ timeout: 10_000 });
  await expect(latestResults.getByRole("button", { name: "Looks like them" })).toBeVisible();
  await expect(latestResults.getByRole("button", { name: "Doesn't look like them" })).toBeVisible();
  await expect(latestResults.getByRole("button", { name: "More like this" })).toBeVisible();
  await expect(latestResults.getByRole("button", { name: "Create a new moment" })).toBeVisible();
  await latestResults.getByRole("button", { name: "Looks like them" }).click();
  await expect(page.getByText("Recorded: looks like the character.")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Images" }).click();
  await expect(page.getByText("No images yet.")).toBeHidden({ timeout: 10_000 });
  await expect(
    page.locator(`[data-media-id="${legacyMediaId}"]`).getByTestId("gallery-media-unavailable"),
  ).toBeVisible();
  await expect(
    page.locator('[data-testid="gallery-media-image"][src*="card-sarah-mercer"]'),
  ).toHaveCount(0);
  const legacyMediaCard = page.locator(`[data-media-id="${legacyMediaId}"]`);
  await legacyMediaCard.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Press Confirm delete to remove this media.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(legacyMediaCard).toBeVisible();
  await legacyMediaCard.getByRole("button", { name: "Confirm delete media" }).click();
  await expect(page.getByText("Media deleted.")).toBeVisible({ timeout: 10_000 });
  await expect(legacyMediaCard).toHaveCount(0, { timeout: 10_000 });

  const generatedCard = page.locator(`[data-media-id="${completedAsset.id}"]`);
  await expect(generatedCard).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(
      async () =>
        (await generatedCard.getByTestId("gallery-media-image").count()) +
        (await generatedCard.getByTestId("gallery-media-preview-fallback").count()),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0);
  const generatedMediaId = completedAsset.id;
  const generatedMediaCard = page.locator(`[data-media-id="${generatedMediaId}"]`);
  await expect(generatedMediaCard.getByRole("button", { name: "Use as character image" })).toHaveCount(0);
  await expect(generatedMediaCard.getByRole("button", { name: "Add to identity" })).toHaveCount(0);
  await expect(generatedMediaCard.getByRole("button", { name: "Looks like character" })).toBeVisible();
  await expect(generatedMediaCard.getByRole("button", { name: "Doesn't match character" })).toBeVisible();
  await expect(generatedMediaCard.getByRole("button", { name: "Create variation" })).toBeVisible();
  await generatedMediaCard.getByRole("button", { name: "Report", exact: true }).click();
  await submitReportDialog(page, "Broken or unusable result", "E2E: generated media report note.");
  await expect(page.getByText("Report submitted.")).toBeVisible({ timeout: 10_000 });
  await expectContentReport("media", generatedMediaId ?? "", {
    category: "quality",
    description: "E2E: generated media report note.",
  });

  await generatedMediaCard.getByRole("button", { name: "Download" }).click();
  await expect(page.getByText("Download started.")).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(new RegExp(`/generate\\?characterId=${publicCharacter.characterId}$`));

  await page.getByRole("button", { name: "Liked" }).click();
  await page.getByRole("button", { name: "Images" }).click();
  const ownedMediaCard = page.locator(`[data-media-id="${ownedIdentityMedia.mediaId}"]`);
  await expect(ownedMediaCard).toBeVisible({ timeout: 10_000 });
  await expect(ownedMediaCard.getByTestId("gallery-media-preview-fallback")).toContainText(
    "Preview unavailable",
  );
  await expect(ownedMediaCard.getByTestId("gallery-media-image")).toHaveCount(0);
  await expect(ownedMediaCard.getByRole("button", { name: "Use as character image" })).toBeVisible();
  await expect(ownedMediaCard.getByRole("button", { name: "Add to identity" })).toBeVisible();
  await expect(ownedMediaCard.getByRole("button", { name: "Save as Look" })).toBeVisible();
  await expect(ownedMediaCard.getByRole("button", { name: "Create variation" })).toBeVisible();
  await ownedMediaCard.getByRole("button", { name: "Save as Look" }).click();
  await page.getByRole("textbox", { name: "Look name" }).fill("E2E Rainy Day");
  await page
    .getByRole("textbox", { name: "Look styling description" })
    .fill("Cream trench coat, loosely pinned curls, amber umbrella");
  await page.getByRole("button", { name: "Save Look" }).click();
  await expect(page.getByText("Look saved. You can reuse it for this character.")).toBeVisible();
  await expect
    .poll(() =>
      prisma.characterLook.findFirst({
        where: {
          characterId: ownedIdentityMedia.characterId,
          label: "E2E Rainy Day",
          status: "active",
        },
      }),
    )
    .not.toBeNull();

  // The heart flips optimistically; the Liked tab reads the server, so wait
  // for the like to commit before switching.
  const likeCommitted = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith(`/api/v1/media/${generatedMediaId}/like`),
  );
  await generatedMediaCard.getByRole("button", { name: "Like", exact: true }).click();
  expect((await likeCommitted).ok()).toBe(true);
  await page.getByRole("button", { name: "Liked" }).click();
  const likedCard = page.locator(`[data-media-id="${generatedMediaId}"]`);
  await expect(likedCard).toBeVisible({ timeout: 10_000 });
  await expect(likedCard.getByRole("button", { name: "Unlike" })).toBeVisible();

  await page.getByTestId("gallery-manage-toggle").click();
  await likedCard.getByRole("button", { name: "Select media" }).click();
  await expect(page.getByTestId("gallery-bulk-toolbar").getByText("1 selected")).toBeVisible();
  await page.getByRole("button", { name: "Make private" }).click();
  await expect(page.getByText("Updated 1 item.")).toBeVisible({ timeout: 10_000 });

  await likedCard.getByRole("button", { name: "Select media" }).click();
  await page.getByRole("button", { name: "Delete selected" }).click();
  await expect(page.getByText("Press Confirm delete selected to delete 1 item.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(likedCard).toBeVisible();
  await page.getByRole("button", { name: "Confirm delete selected" }).click();
  await expect(page.getByText("Deleted 1 item.")).toBeVisible({ timeout: 10_000 });
  await expect(likedCard).toHaveCount(0, { timeout: 10_000 });
});

test("generator UI quotes one video scene and delivers its completed sequence and gallery assets", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { email } = await startSignedInAdultSession(page, "generate-video");
  const previousRuntime = await enableVideoGenerationForUser(email);
  const owner = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const characterId = `e2e-ui-video-${Date.now()}`;
  await prisma.character.create({ data: {
    id: characterId,
    creatorId: owner.id,
    name: uniqueName("Video character"),
    age: 25,
    gender: "female",
    style: "realistic",
    description: "An attentive companion used to verify the complete video delivery journey.",
    visibility: "public",
    status: "approved",
    appearance: {},
    advancedDetails: {},
    stats: { create: {} },
  } });
  const characterAuthority = await seedStrictPublicCharacterAuthority({ characterId, ownerId: owner.id });

  try {
    await page.goto(`/generate?characterId=${characterId}`);
    await page.getByRole("button", { name: "Video", exact: true }).click();
    await page.getByRole("combobox", { name: "Video model" }).selectOption({ label: "RedGraft · multi-scene" });
    await expect(page.getByRole("combobox", { name: "Character", exact: true })).toHaveValue(characterId);
    const sequenceControls = page.getByRole("region", { name: "Video sequence", exact: true });
    const review = sequenceControls.getByRole("button", { name: "Review video price", exact: true });
    await expect(review).toBeEnabled({ timeout: 45_000 });
    await expect(sequenceControls.getByRole("combobox", { name: "Video aspect ratio" })).toHaveValue(redgraftLtx25VideoProductionRecipe.orientation);
    await expect(sequenceControls.getByRole("combobox", { name: "Video resolution" })).toHaveValue("preview");
    await expect(sequenceControls.getByRole("combobox", { name: "Video sound" })).toHaveValue("generated");
    await expect(sequenceControls.getByRole("combobox", { name: "Scene 1 duration" })).toHaveValue(String(redgraftLtx25VideoProductionRecipe.durationSeconds));
    const motion = "The character slowly waves toward the camera in this controlled video scene.";
    await sequenceControls.getByRole("textbox", { name: "Scene 1 prompt" }).fill(motion);
    const quoted = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/generation/video-sequences/quote");
    await review.click();
    const quoteResponse = await quoted;
    expect(quoteResponse.status()).toBe(200);
    const price = videoSequenceQuoteSchema.parse((await quoteResponse.json()).data?.quote);
    expect(price.costDreamcoins).toBe(100);
    expect(price.costs).toEqual([{ ordinal: 0, costDreamcoins: 100 }]);
    expect(price.scenes).toEqual([{ ordinal: 0, video: {
      durationSeconds: redgraftLtx25VideoProductionRecipe.expectedDurationSeconds,
      width: redgraftLtx25VideoProductionRecipe.width,
      height: redgraftLtx25VideoProductionRecipe.height,
      audio: "generated",
    } }]);
    const pricePanel = sequenceControls.locator('[aria-label="Video price"]');
    await expect(pricePanel).toContainText("Total 100 coins");
    const accept = pricePanel.getByRole("button", { name: "Accept 100 coins & create video", exact: true });
    await expect(accept).toBeEnabled();
    const accepted = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/generation/video-sequences");
    await accept.click();
    const acceptedResponse = await accepted;
    expect(acceptedResponse.status()).toBe(202);
    expect(acceptedResponse.request().postDataJSON()).toMatchObject({
      characterId, quoteFingerprint: price.fingerprint, audio: "generated",
      scenes: [{ prompt: motion, seconds: redgraftLtx25VideoProductionRecipe.durationSeconds }],
    });
    expect(acceptedResponse.request().headers()["idempotency-key"]).toBeTruthy();
    const sequence = videoSequenceDtoSchema.parse((await acceptedResponse.json()).data?.sequence);
    expect(sequence.scenes).toHaveLength(1);
    expect(sequence.scenes[0]!.ordinal).toBe(0);
    expect(sequence.cost).toEqual({ charged: 100, refunded: 0, finalCharge: 100 });
    const job = sequence.scenes[0]!.job;
    expect((await latestGenerationJob(page.request, "video")).id).toBe(job.id);
    const sequenceStatus = sequenceControls.locator('[aria-label="Video sequence status"]');
    await expect(sequenceStatus).toBeVisible();
    await expect(prisma.videoSequence.findUniqueOrThrow({ where: { id: sequence.id } })).resolves.toMatchObject({
      acceptedQuote: expect.objectContaining({ fingerprint: price.fingerprint, costDreamcoins: 100 }),
    });
    await expect(prisma.generationJob.findUniqueOrThrow({ where: { id: job.id } })).resolves.toMatchObject({
      characterId,
      provider: redgraftLtx25VideoProductionRecipe.runner,
      profileId: redgraftLtx25VideoProductionRecipe.profileKey,
      profileVersion: redgraftLtx25VideoProductionRecipe.recipeVersion,
      orientation: redgraftLtx25VideoProductionRecipe.orientation,
      outputCount: 1,
      controls: expect.objectContaining({
        seconds: redgraftLtx25VideoProductionRecipe.durationSeconds,
        sourceImageAssetId: characterAuthority.avatarAssetId,
        workflowKey: redgraftLtx25VideoProductionRecipe.workflowKey,
        workflowVersion: redgraftLtx25VideoProductionRecipe.workflowVersion,
      }),
    });
    await drainWorker(page.request, job.id);

    await expect(sequenceStatus.getByRole("status")).toHaveText("Sequence completed · reserved 100 · refunded 0 · final charge 100 coins", { timeout: 30_000 });
    const completedResponse = await page.request.get(`/api/v1/generation/video-sequences/${sequence.id}`);
    expect(completedResponse.ok()).toBeTruthy();
    const completed = videoSequenceDtoSchema.parse((await completedResponse.json()).data?.sequence);
    expect(completed).toMatchObject({ id: sequence.id, status: "completed", errorCode: null, cost: { charged: 100, refunded: 0, finalCharge: 100 } });
    const sceneAsset = await expectGeneratedAssetServed(page.request, job.id, "video");
    expect(completed.scenes[0]!.assets.map((asset) => asset.id)).toEqual([sceneAsset.id]);
    const sequenceAsset = completed.asset;
    expect(sequenceAsset).not.toBeNull();
    if (!sequenceAsset) throw new Error("A completed sequence must deliver its packaged video");
    expect(sequenceAsset.id).not.toBe(sceneAsset.id);
    expect(sequenceAsset).toMatchObject({ width: redgraftLtx25VideoProductionRecipe.width, height: redgraftLtx25VideoProductionRecipe.height, metadata: {
      source: "video_sequence", sequenceId: sequence.id, audio: "generated", sceneGenerationJobIds: [job.id],
    } });
    await expect(sequenceStatus.locator("video")).toHaveAttribute("src", sequenceAsset.url);
    await expect(sequenceStatus.getByRole("link", { name: "Download complete video", exact: true })).toHaveAttribute("href", sequenceAsset.downloadUrl);
    const packagedResponse = await page.request.get(sequenceAsset.url);
    expect(packagedResponse.ok()).toBeTruthy();
    expect(packagedResponse.headers()["content-type"]).toContain("video/mp4");
    expectMp4Bytes(await packagedResponse.body(), sequenceAsset.url);
    const sceneDownload = sequenceStatus.getByRole("link", { name: "Download scene 1", exact: true });
    expect(completed.scenes[0]!.assets).toHaveLength(1);
    await expect(sceneDownload).toHaveAttribute("href", completed.scenes[0]!.assets[0]!.downloadUrl);
    const downloadedScene = page.waitForEvent("download");
    await sceneDownload.click();
    const sceneFile = await downloadedScene;
    expect(await sceneFile.failure()).toBeNull();
    const sceneFilePath = await sceneFile.path();
    expect(sceneFilePath).not.toBeNull();
    const sceneResponse = await page.request.get(sceneAsset.url);
    expect(sceneResponse.ok()).toBeTruthy();
    expect(await readFile(sceneFilePath!)).toEqual(await sceneResponse.body());
    const debits = await prisma.dreamcoinLedger.findMany({ where: { userId: owner.id, sourceId: job.id } });
    expect(debits).toHaveLength(1);
    expect(debits[0]).toMatchObject({ delta: -100, reason: "generation_spend", idempotencyKey: `generation:${job.id}:reserve`, balanceAfter: price.balance - 100 });
    await page.getByRole("button", { name: "Videos" }).click();
    // A completed sequence is one Gallery result; native clips remain accessible
    // from its scene downloads (service.ts Gallery contract).
    for (const asset of [completed.scenes[0]!.assets[0]!, sequenceAsset]) {
      const download = await page.request.get(asset.downloadUrl);
      expect(download.ok()).toBeTruthy();
      expect(download.headers()["content-type"]).toContain("video/mp4");
      expect(download.headers()["content-disposition"]).toMatch(/^attachment;/);
      const inline = await page.request.get(asset.url);
      expect(inline.ok()).toBeTruthy();
      const bytes = await download.body();
      expectMp4Bytes(bytes, asset.downloadUrl);
      expect(bytes).toEqual(await inline.body());
    }
    await expect(page.getByTestId("gallery-media-video")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator(`[data-media-id="${sceneAsset.id}"]`)).toHaveCount(0);
    for (const assetId of [sequenceAsset.id]) {
      const video = page.locator(`[data-media-id="${assetId}"]`).getByTestId("gallery-media-video");
      await expect(video).toHaveCount(1);
      await expect(video).toBeVisible();
      await expect(video.locator("source")).toHaveAttribute("src", `/user-content/${Buffer.from(assetId).toString("base64url")}/content.mp4#t=0.001`);
      await video.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);
      await video.evaluate((element: HTMLVideoElement) => element.pause());
    }
    const scenePage = await page.context().newPage();
    try {
      await scenePage.goto(sceneAsset.url, { waitUntil: "domcontentloaded" });
      const nativeVideo = scenePage.locator("video");
      await expect(nativeVideo).toHaveCount(1);
      await nativeVideo.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
      await expect.poll(() => nativeVideo.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.1);
      await nativeVideo.evaluate((element: HTMLVideoElement) => element.pause());
    } finally {
      await scenePage.close();
    }
    // Stopping new video generation must not hide videos already delivered.
    await prisma.featureFlag.update({ where: { key: "video_gen" }, data: { enabled: false } });
    await page.reload();
    await expect(page.getByRole("button", { name: "Video", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Videos", exact: true }).click();
    await expect(page.getByTestId("gallery-media-video")).toHaveCount(1);
    await expect(page.locator(`[data-media-id="${sceneAsset.id}"]`)).toHaveCount(0);
    for (const assetId of [sequenceAsset.id]) {
      await expect(page.locator(`[data-media-id="${assetId}"]`).getByTestId("gallery-media-video")).toBeVisible();
    }
    const retainedScene = await page.request.get(completed.scenes[0]!.assets[0]!.downloadUrl);
    expect(retainedScene.ok()).toBeTruthy();
    expect(retainedScene.headers()["content-disposition"]).toMatch(/^attachment;/);
    expect(await retainedScene.body()).toEqual(await sceneResponse.body());
  } finally {
    await restoreVideoGenerationRuntime(previousRuntime);
  }
});

test("cancelled video sequences keep observing an active scene until its download arrives", async ({ page }, testInfo) => {
  const { email } = await startSignedInAdultSession(page, "video-cancel-poll");
  const previousRuntime = await enableVideoGenerationForUser(email);
  const owner = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const ledgerBefore = await prisma.dreamcoinLedger.count({ where: { userId: owner.id } });
  const bytes = await readFile(path.join(process.cwd(), "src/e2e/fixtures/collection-playback.mp4"));
  const mediaIds = [await seedDownloadableVideoMedia(email, bytes), await seedDownloadableVideoMedia(email, bytes)];
  const asset = (id: string) => ({ id, url: `/api/v1/media/${id}/content`, downloadUrl: `/api/v1/media/${id}/content?download=1` });
  const initial = videoSequenceDtoSchema.parse({
    id: "e2e-ui-cancel-poll-sequence", status: "generating", errorCode: null,
    request: { characterId: "e2e-ui-video-character", audio: "generated", scenes: [
      { prompt: "A calm wave", seconds: 3 }, { prompt: "Turn toward the plant", seconds: 3 }, { prompt: "Smile again", seconds: 3 },
    ] },
    scenes: ["completed", "running", "queued"].map((status, ordinal) => ({
      ordinal, narrationState: "pending", job: { id: `e2e-ui-cancel-poll-scene-${ordinal}`, status, controls: {},
        cost: { charged: 100, refunded: 0, finalCharge: 100 } }, assets: ordinal === 0 ? [asset(mediaIds[0]!)] : [],
    })),
    cost: { charged: 300, refunded: 0, finalCharge: 300 }, asset: null, createdAt: new Date().toISOString(), completedAt: null,
  });
  const cancelled = { ...initial, status: "cancelled", cost: { charged: 300, refunded: 100, finalCharge: 200 },
    scenes: initial.scenes.map(scene => scene.ordinal === 2 ? { ...scene, job: { ...scene.job, status: "cancelled", cost: { charged: 100, refunded: 100, finalCharge: 0 } } } : scene) };
  const delivered = { ...cancelled, scenes: cancelled.scenes.map(scene => scene.ordinal === 1
    ? { ...scene, job: { ...scene.job, status: "completed" }, assets: [asset(mediaIds[1]!)] } : scene) };
  let stopped = false, sequenceReads = 0;
  const posts: string[] = [];
  // This stages the observed parent/child timing in a real browser. Native
  // provider execution and refund authority are verified separately.
  await page.route("**/api/v1/generation/video-sequences**", async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (request.method() === "POST") posts.push(pathname);
    if (request.method() === "GET" && pathname === "/api/v1/generation/video-sequences") {
      await route.fulfill({ json: { ok: true, data: { sequences: [stopped ? delivered : initial] } } });
    } else if (request.method() === "POST" && pathname === `/api/v1/generation/video-sequences/${initial.id}/stop`) {
      stopped = true;
      await route.fulfill({ json: { ok: true, data: { sequence: cancelled } } });
    } else if (request.method() === "GET" && pathname === `/api/v1/generation/video-sequences/${initial.id}`) {
      sequenceReads += 1;
      await route.fulfill({ json: { ok: true, data: { sequence: stopped ? delivered : initial } } });
    } else await route.continue();
  });
  try {
    await page.goto("/generate");
    await page.getByRole("button", { name: "Video", exact: true }).click();
    await page.getByRole("combobox", { name: "Video model" }).selectOption({ label: "RedGraft · multi-scene" });
    const controls = page.getByRole("region", { name: "Video sequence", exact: true });
    const status = controls.locator('[aria-label="Video sequence status"]');
    await expect(status).toContainText("Scene 2: running");
    const readsBeforeStop = sequenceReads;
    await controls.getByRole("button", { name: "Stop remaining scenes", exact: true }).click();
    await expect(status.getByRole("status")).toHaveText("Sequence cancelled · reserved 300 · refunded 100 · current net charge 200 coins");
    await expect(status).toContainText("Scene 2: completed", { timeout: 10_000 });
    await expect(status).toContainText("Scene 3: cancelled");
    const downloaded = page.waitForEvent("download");
    await status.getByRole("link", { name: "Download scene 2", exact: true }).click();
    const download = await downloaded;
    expect(await download.failure()).toBeNull();
    const file = await download.path();
    expect(file).not.toBeNull();
    expect(await readFile(file!)).toEqual(bytes);
    await page.waitForTimeout(3_500);
    expect(sequenceReads).toBe(readsBeforeStop + 1);
    expect(posts).toEqual([`/api/v1/generation/video-sequences/${initial.id}/stop`]);
    expect(await prisma.dreamcoinLedger.count({ where: { userId: owner.id } })).toBe(ledgerBefore);
    await page.screenshot({ path: testInfo.outputPath("cancelled-sequence-delivered.png"), fullPage: true });
    await testInfo.attach("cancelled-sequence-observation", { contentType: "application/json", body: JSON.stringify({
      source: "run-owned staged sequence responses and native MP4 fixture; no model requests",
      posts, sequenceReads, finalCharge: delivered.cost.finalCharge, secondSceneMediaId: mediaIds[1],
      downloadedBytes: bytes.length, ledgerUnchanged: true,
    }, null, 2) });
  } finally {
    await restoreVideoGenerationRuntime(previousRuntime);
  }
});

test("generator user-preset round-trip and bulk media route are wired", async ({ page }) => {
  await startSignedInAdultSession(page, "presets");
  const ctx = page.request;
  const presetLabel = `E2E Studio Look ${Date.now()}`;
  await ensureGenerationPreset("seed-preset-mode-realistic", "mode", "Realistic", {
    style: "realistic",
  });
  await ensureGenerationPreset("seed-preset-background-studio", "background", "Studio", {
    background: "studio",
    lighting: "cinematic",
  });
  const communityBackgroundId = `e2e-community-background-${Date.now()}`;
  await ensureGenerationPreset(
    communityBackgroundId,
    "background",
    "Community Neon Rooftop",
    {
      background: "neon rooftop",
      lighting: "pink skyline",
    },
    "community",
  );

  try {
    await page.goto("/generate");
    await page.getByTestId("generator-advanced-toggle").click();
    await expect(page.getByTestId("my-presets")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("preset-select-style")).toBeVisible();
    const backgroundSelect = page.getByTestId("preset-select-background");
    await expect(backgroundSelect.locator(`option[value="${communityBackgroundId}"]`)).toHaveText(
      "Community · Community Neon Rooftop",
    );
    await backgroundSelect.selectOption(communityBackgroundId);
    await expect(backgroundSelect).toHaveValue(communityBackgroundId);
    await page.getByTestId("preset-select-style").selectOption("seed-preset-mode-realistic");
    await backgroundSelect.selectOption("seed-preset-background-studio");
    await page.getByTestId("my-presets").getByLabel("Preset name").fill(presetLabel);
    await page.getByTestId("my-presets").getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(`Saved preset "${presetLabel}".`)).toBeVisible({ timeout: 10_000 });

    const presetItem = page.getByTestId("my-preset-item").filter({ hasText: presetLabel });
    await expect(presetItem).toBeVisible({ timeout: 10_000 });
    await presetItem.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByText(`Applied preset "${presetLabel}".`)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId("preset-select-style")).toHaveValue("seed-preset-mode-realistic");
    await expect(page.getByLabel("Background")).toHaveValue("seed-preset-background-studio");

    const list = await ctx.get("/api/v1/generation/presets?scope=user");
    expect(list.ok()).toBeTruthy();
    const items = (await list.json()).data.items as Array<{
      id: string;
      label: string;
      controls: unknown;
    }>;
    const found = items.find((p) => p.label === presetLabel);
    expect(found).toBeTruthy();
    const presetId = found?.id ?? "";
    expect(presetId).not.toBe("");

    await presetItem.getByRole("button", { name: `Delete preset ${presetLabel}` }).click();
    await expect(page.getByText("Press Confirm delete preset to delete this preset.")).toBeVisible({
      timeout: 10_000,
    });
    await expect(presetItem).toBeVisible();
    const afterFirstClick = await ctx.get("/api/v1/generation/presets?scope=user");
    expect(afterFirstClick.ok()).toBeTruthy();
    const stillListed = (await afterFirstClick.json()).data.items as Array<{ id: string; label: string }>;
    expect(stillListed.some((p) => p.id === presetId && p.label === presetLabel)).toBe(true);
    await expect(
      prisma.generationPreset.findUniqueOrThrow({
        where: { id: presetId },
        select: { status: true },
      }),
    ).resolves.toEqual({ status: "active" });

    await presetItem.getByRole("button", { name: `Confirm delete preset ${presetLabel}` }).click();
    await expect(page.getByText("Preset deleted.")).toBeVisible({ timeout: 10_000 });
    await expect(presetItem).toHaveCount(0, { timeout: 10_000 });
    const after = await ctx.get("/api/v1/generation/presets?scope=user");
    const remaining = (await after.json()).data.items as Array<{ label: string }>;
    expect(remaining.some((p) => p.label === presetLabel)).toBe(false);
    await expect(
      prisma.generationPreset.findUniqueOrThrow({
        where: { id: presetId },
        select: { status: true },
      }),
    ).resolves.toEqual({ status: "archived" });

    // Bulk media route is reachable + schema-valid (no-op on a non-owned id).
    const bulk = await ctx.post("/api/v1/media/bulk", {
      data: { ids: ["does-not-exist"], action: "delete" },
    });
    expect(bulk.ok(), await bulk.text()).toBeTruthy();
  } finally {
    await prisma.generationPreset.deleteMany({ where: { id: communityBackgroundId } });
  }
});

test("upgrade signup redirect returns anonymous checkout intent to plans", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", { data: { sourcePath: "/upgrade" } });
  const email = uniqueEmail("upgrade-signup-redirect");
  const returnTarget = "/generate?characterId=lola-moonstruck";

  await page.goto(`/upgrade?returnTo=${encodeURIComponent(returnTarget)}`);
  await expect(page.getByTestId("upgrade-demo-checkout-notice")).toContainText(
    "No real payment is collected",
    { timeout: 10_000 },
  );
  const premiumMonthly = page.locator("article").filter({ hasText: "Premium monthly" });
  await expect(premiumMonthly).toBeVisible({ timeout: 10_000 });
  await premiumMonthly.getByRole("button", { name: "Demo activate" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    `/upgrade?plan=premium&billing=monthly&returnTo=${encodeURIComponent(returnTarget)}`,
  );
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Upgrade Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/upgrade");
  expect(new URL(page.url()).searchParams.get("plan")).toBe("premium");
  expect(new URL(page.url()).searchParams.get("billing")).toBe("monthly");
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe(returnTarget);
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByTestId("upgrade-demo-checkout-notice")).toContainText(
    "No real payment is collected",
    { timeout: 10_000 },
  );
  const returnedExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(returnedExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");
  await expect(
    premiumMonthly.getByRole("button", { name: "Demo activate" }),
  ).toBeVisible();
});

test("upgrade exposes retryable plan load errors as assertive alerts", async ({ page }) => {
  await startSignedInAdultSession(page, "upgrade-plans-load-error");
  let failPlansRequest = true;
  await page.route("**/api/v1/plans", (route) => {
    if (!failPlansRequest) {
      void route.continue();
      return;
    }
    failPlansRequest = false;
    void route.fulfill({
      body: JSON.stringify({ ok: false, error: { message: "forced plans failure" } }),
      contentType: "application/json",
      status: 500,
    });
  });

  await page.goto("/upgrade");
  const status = page.getByTestId("upgrade-plans-status");
  await expect(status).toContainText("Could not load plans.", { timeout: 10_000 });
  await expect(status).toHaveAttribute("role", "alert");
  await expect(status).toHaveAttribute("aria-live", "assertive");

  await status.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("upgrade-demo-checkout-notice")).toContainText(
    "No real payment is collected",
    { timeout: 10_000 },
  );
  await expect(page.locator("article").filter({ hasText: "Premium monthly" })).toBeVisible();
});

test("upgrade checkout failures are announced as assertive alerts", async ({ page }) => {
  await startSignedInAdultSession(page, "upgrade-checkout-failure");
  await page.route("**/api/v1/billing/checkout", (route) =>
    route.fulfill({
      body: JSON.stringify({ ok: false, error: { message: "forced checkout failure" } }),
      contentType: "application/json",
      status: 500,
    }),
  );

  await page.goto("/upgrade");
  await expect(page.getByTestId("upgrade-demo-checkout-notice")).toContainText(
    "No real payment is collected",
    { timeout: 10_000 },
  );
  const premiumMonthly = page.locator("article").filter({ hasText: "Premium monthly" });
  await premiumMonthly.getByRole("button", { name: "Demo activate" }).click();

  const checkoutResult = page.getByTestId("upgrade-checkout-result");
  await expect(checkoutResult).toContainText("forced checkout failure", { timeout: 10_000 });
  await expect(checkoutResult).toHaveAttribute("role", "alert");
  await expect(checkoutResult).toHaveAttribute("aria-live", "assertive");
});

test("character generator keeps presets, prompt, and identity controls behind Advanced settings", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "generate-character-first");
  await page.goto("/generate?characterId=melissa-burke");

  await expect(page.getByText("Character identity", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Describe the moment", { exact: true })).toBeVisible();
  await expect(page.getByText("Presets", { exact: true })).toHaveCount(0);
  await expect(page.getByText("My Presets", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Auto (identity-aware)", { exact: true })).toHaveCount(0);
  await expect(page.locator("#generator-model")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Negative Prompt" })).toHaveCount(0);

  await page.getByTestId("generator-advanced-toggle").click();

  await expect(page.getByText("Presets", { exact: true })).toBeVisible();
  await expect(page.getByText("My Presets", { exact: true })).toBeVisible();
  await expect(page.locator("#generator-model")).toHaveCount(0);
  await expect(page.getByText("Auto (identity-aware)", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "The generation route selects a model that can use this character's identity references.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Negative Prompt" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Closest match" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Natural" })).toBeVisible();
  await expect(page.getByRole("button", { name: "More expressive" })).toBeVisible();
});

test("upgrade UI activates Premium, grants dreamcoins, and unlocks prompt controls", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await startSignedInAdultSession(page, "upgrade");
  const returnTarget = "/generate?characterId=lola-moonstruck";

  await page.goto(`/upgrade?returnTo=${encodeURIComponent(returnTarget)}`);
  await expect(page.getByTestId("upgrade-demo-checkout-notice")).toContainText(
    "No real payment is collected",
    { timeout: 10_000 },
  );
  const premiumMonthly = page.locator("article").filter({ hasText: "Premium monthly" });
  await expect(premiumMonthly).toBeVisible({ timeout: 10_000 });
  await premiumMonthly.getByRole("button", { name: "Demo activate" }).click();
  await expect(
    page.getByText(
      /Premium monthly access is active until .+ It will not renew automatically\./,
    ),
  ).toBeVisible({ timeout: 10_000 });
  await expect(premiumMonthly.getByRole("button", { name: "Current plan" })).toBeDisabled();
  await expect(page.getByTestId("upgrade-checkout-result")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("upgrade-checkout-result")).toHaveAttribute("aria-live", "polite");
  await expect(
    page
      .getByTestId("upgrade-checkout-result")
      .getByRole("link", { name: "View billing & access" }),
  ).toBeVisible();
  const startGenerating = page
    .getByTestId("upgrade-checkout-result")
    .getByRole("link", { name: "Start generating" });
  await expect(startGenerating).toBeVisible();
  await expect(startGenerating).toHaveAttribute("href", returnTarget);
  await startGenerating.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe("lola-moonstruck");
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue("lola-moonstruck");

  await page.goto("/profile");
  const balanceLink = page.getByTestId("profile-balance-link");
  await expect(balanceLink).toHaveText(/^1,?750 dreamcoins$/, { timeout: 10_000 });
  await expect(balanceLink.locator("..")).toContainText("· Premium monthly");
  const billingCard = page.getByTestId("profile-billing-card");
  await expect(billingCard.getByText("Premium monthly")).toBeVisible({ timeout: 10_000 });
  await expect(
    billingCard.getByText(
      /Benefits active until .+ · no automatic renewal/,
    ),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    billingCard.getByRole("button", { name: "Cancel renewal" }),
  ).toHaveCount(0);
  await expect(
    billingCard.getByRole("button", { name: "Resume renewal" }),
  ).toHaveCount(0);
  await expect(
    billingCard.getByRole("button", { name: "Manage" }),
  ).toHaveCount(0);

  await page.goto(returnTarget);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toBeEnabled({ timeout: 10_000 });
  await prompt.fill("premium e2e prompt control");
  await expect(page.getByRole("textbox", { name: "Negative Prompt" })).toHaveCount(0);
  await expect(page.locator("#generator-model")).toHaveCount(0);
  await page.getByTestId("generator-advanced-toggle").click();
  await expect(page.getByRole("textbox", { name: "Negative Prompt" })).toBeEnabled();
  await expect(page.locator("#generator-model")).toHaveCount(0);
  await expect(page.getByText("Auto (identity-aware)", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Generate" }).click();
  await expectGenerationAccepted(page);
  const job = await latestImageJob(page.request);
  await drainWorker(page.request, job.id);
  await expect(page.getByText("Generation complete.")).toBeVisible({ timeout: 10_000 });
  const asset = await expectGeneratedAssetServed(page.request, job.id);
  await page.getByRole("button", { name: "Images" }).click();
  const generatedCard = page.locator(`[data-media-id="${asset.id}"]`);
  await expect(generatedCard).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(
      async () =>
        (await generatedCard.getByTestId("gallery-media-image").count()) +
        (await generatedCard.getByTestId("gallery-media-preview-fallback").count()),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0);
  await expect(generatedCard.getByRole("button", { name: "Create variation" })).toBeVisible();
});

test("creator profile signup redirect returns anonymous follow intent to creator", async ({
  page,
}) => {
  const dreamer = await seedCommunityDreamer();
  const creatorPath = `/creators/${dreamer.id}`;
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: creatorPath },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("creator-follow-signup-redirect");

  await page.goto(creatorPath);
  await expect(page.getByRole("heading", { name: dreamer.displayName, level: 1 })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId("creator-follow")).toHaveText(/Follow/);
  await expect(page.getByTestId("creator-follow")).toHaveAttribute("aria-pressed", "false");

  await page.getByTestId("creator-follow").click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(creatorPath);
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Creator Follow Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe(creatorPath);
  const me = await page.request.get("/api/v1/me");
  expect(me.ok(), await me.text()).toBeTruthy();
  expect((await me.json()).data.user?.email).toBe(email);
  await expect(page.getByRole("heading", { name: dreamer.displayName, level: 1 })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByTestId("creator-follow").click();
  await expect(page.getByTestId("creator-follow")).toHaveText(/Following/, { timeout: 10_000 });
  await expect(page.getByTestId("creator-follow")).toHaveAttribute("aria-pressed", "true");
});

test("community signup redirect returns anonymous follow intent to creator", async ({
  page,
}) => {
  const dreamer = await seedCommunityDreamer();
  const creatorPath = `/creators/${dreamer.id}`;
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/community" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("community-follow-signup-redirect");

  await page.goto("/community");
  const dreamerCard = page
    .getByTestId("community-dreamer-card")
    .filter({ hasText: dreamer.displayName });
  await expect(dreamerCard).toBeVisible({ timeout: 10_000 });

  await dreamerCard.getByRole("button", { name: "Follow" }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(creatorPath);
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Community Follow Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe(creatorPath);
  const me = await page.request.get("/api/v1/me");
  expect(me.ok(), await me.text()).toBeTruthy();
  expect((await me.json()).data.user?.email).toBe(email);
  await expect(page.getByRole("heading", { name: dreamer.displayName, level: 1 })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByTestId("creator-follow").click();
  await expect(page.getByTestId("creator-follow")).toHaveText(/Following/, { timeout: 10_000 });
});

test("community UI lists dreamers and reports user profiles", async ({ page }) => {
  await startSignedInAdultSession(page, "community-report");
  const dreamer = await seedCommunityDreamer();

  await page.goto("/community");
  const dreamerCard = page.getByTestId("community-dreamer-card").filter({ hasText: dreamer.displayName });
  await expect(dreamerCard).toBeVisible({ timeout: 10_000 });
  await dreamerCard.getByRole("button", { name: `Report user profile ${dreamer.displayName}` }).click();
  await submitReportDialog(page, "Spam, scam, or advertising", "E2E: dreamer profile report note.");
  await expect(page.getByText("Report submitted.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("community-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("community-status")).toHaveAttribute("aria-live", "polite");
  await expectContentReport("user_profile", dreamer.id, {
    category: "spam",
    description: "E2E: dreamer profile report note.",
  });

  // Creator public profile (§G): name links to /creators/:id, follow toggles to Following.
  await dreamerCard.getByRole("link", { name: dreamer.displayName }).click();
  await expect(page).toHaveURL(new RegExp(`/creators/${dreamer.id}$`));
  // The profile title is the h1; character cards can repeat the name as an h2 link, so pin level 1.
  await expect(page.getByRole("heading", { name: dreamer.displayName, level: 1 })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator("aside").getByRole("link", { name: "Community" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator("aside").getByRole("link", { name: "Explore" })).not.toHaveAttribute(
    "aria-current",
    "page",
  );
  const creatorCharacterCard = page.locator(`a[href^="/characters/${dreamer.characterId}"]`);
  await expect(creatorCharacterCard).toBeVisible({ timeout: 10_000 });
  const creatorCharacterImage = creatorCharacterCard.locator("img").first();
  await expect(creatorCharacterImage).toHaveAttribute("loading", "eager");
  await expect(creatorCharacterImage).toHaveAttribute("src", dreamer.avatarUrl);
  const avatarResponse = await page.request.get(dreamer.avatarUrl);
  expect(avatarResponse.ok(), await avatarResponse.text()).toBeTruthy();
  expect(avatarResponse.headers()["content-type"]).toContain("image/jpeg");
  await expect.poll(() =>
    creatorCharacterImage.evaluate((element) => {
      const image = element as HTMLImageElement;
      return image.complete && image.naturalWidth > 0;
    }),
  ).toBe(true);
  await page.getByTestId("creator-follow").click();
  await expect(page.getByTestId("creator-follow")).toHaveText(/Following/, { timeout: 10_000 });
  await page.reload();
  await expect(page.getByTestId("creator-follow")).toHaveText(/Following/, { timeout: 10_000 });
  await expect(creatorCharacterImage).toHaveAttribute("loading", "eager");
  await expect(creatorCharacterImage).toHaveAttribute("src", dreamer.avatarUrl);
});

test("community UI filters characters and shows collections", async ({ page }) => {
  const { email } = await startSignedInAdultSession(page, "community-filters");
  const token = `E2E Community ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  await seedExploreCharacters(token);
  const campaign = await seedCommunityCampaigns(email);
  const lcpWarnings: string[] = [];
  const optimizedStaticMediaRequests: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Largest Contentful Paint")) {
      lcpWarnings.push(message.text());
    }
  });
  page.on("request", (request) => {
    if (
      request.url().includes("/_next/image?") &&
      request.url().toLowerCase().includes("%2fimages%2fourdream%2f")
    ) {
      optimizedStaticMediaRequests.push(request.url());
    }
  });

  await page.goto("/community");
  await expect(page.getByRole("heading", { name: campaign.firstTitle })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("link", { name: "Open Community" })).toHaveAttribute(
    "href",
    "/community",
  );
  const campaignHero = page.getByTestId("community-campaign-hero");
  await expect(campaignHero.locator('img[src*="promo-card-female"]')).toHaveAttribute(
    "loading",
    "eager",
  );
  await expect(page.getByLabel("Campaign 1 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Next campaign" }).click();
  await expect(page.getByRole("heading", { name: campaign.secondTitle })).toBeVisible({
    timeout: 10_000,
  });
  await expect(campaignHero.locator('img[src*="card-sarah-mercer"]')).toBeVisible();
  await expect(page.getByRole("heading", { exact: true, name: "Characters" })).toBeVisible({
    timeout: 10_000,
  });

  const alphaCard = page
    .getByTestId("community-character-card")
    .filter({ hasText: `${token} Alpha` });
  const deltaCard = page
    .getByTestId("community-character-card")
    .filter({ hasText: `${token} Delta` });
  await expect(alphaCard).toBeVisible({ timeout: 10_000 });
  expect(await page.getByTestId("community-dreamer-card").count()).toBeLessThanOrEqual(3);
  await expect(page.getByTestId("community-character-card")).toHaveCount(8);
  await page.getByRole("button", { name: "Show more characters" }).click();
  await expect(page.getByTestId("community-character-card")).toHaveCount(16);

  const releaseFilter = page.getByLabel("Release", { exact: true });
  const genderFilter = page.getByLabel("Gender", { exact: true });
  const styleFilter = page.getByLabel("Style", { exact: true });
  await expect(releaseFilter).toHaveValue("all");
  await expect(genderFilter).toHaveValue("any");
  await expect(styleFilter).toHaveValue("any");

  await releaseFilter.selectOption("30d");
  await expect(releaseFilter).toHaveValue("30d");
  await releaseFilter.selectOption("all");
  await expect(releaseFilter).toHaveValue("all");

  await styleFilter.selectOption("realistic");
  await expect(styleFilter).toHaveValue("realistic");
  await expect(alphaCard).toBeVisible({ timeout: 10_000 });

  const filterAuthorityRequests: string[] = [];
  let captureFilterAuthorityRequests = true;
  page.on("request", (request) => {
    if (
      captureFilterAuthorityRequests &&
      request.url().includes("/api/v1/community/")
    ) {
      filterAuthorityRequests.push(new URL(request.url()).pathname);
    }
  });
  await genderFilter.selectOption("female");
  await expect(genderFilter).toHaveValue("female");
  await expect(alphaCard).toBeVisible({ timeout: 10_000 });
  captureFilterAuthorityRequests = false;
  expect(filterAuthorityRequests).toEqual(["/api/v1/community/leaderboards"]);
  await expect(deltaCard).toHaveCount(0);

  await genderFilter.selectOption("male");
  await expect(genderFilter).toHaveValue("male");
  await expect(deltaCard).toBeVisible({ timeout: 10_000 });
  await expect(alphaCard).toHaveCount(0);

  await expect(page.getByRole("heading", { exact: true, name: "Collections" })).toBeVisible();
  await expect.poll(() =>
    page.getByTestId("community-collection-card").count(),
  ).toBeGreaterThan(0);
  expect(await page.getByTestId("community-collection-card").count()).toBeLessThanOrEqual(3);
  expect(lcpWarnings).toEqual([]);
  expect(optimizedStaticMediaRequests).toEqual([]);
});

test("community shows explicit empty states when public data is unavailable", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "community-empty");
  await page.route("**/api/v1/community/leaderboards**", (route) =>
    route.fulfill({
      body: JSON.stringify({
        ok: true,
        data: { leaderboards: { characters: [], dreamers: [], collections: [] } },
      }),
      contentType: "application/json",
      status: 200,
    }),
  );
  await page.route("**/api/v1/community/collections", (route) =>
    route.fulfill({
      body: JSON.stringify({ ok: true, data: { collections: [] } }),
      contentType: "application/json",
      status: 200,
    }),
  );

  await page.goto("/community");

  await expect(page.getByText("Dreamers with public characters appear here.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId("community-characters-empty")).toHaveText(
    "No characters match these filters.",
  );
  await expect(page.getByText("Public collections appear here.")).toBeVisible();
});

test("feed chat signup redirect lands the guest in the chat they asked for", async ({
  page,
}) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/feed" },
  });
  const email = uniqueEmail("feed-chat-signup-redirect");

  await page.goto("/feed?item=character%3Amelissa-burke");
  await expect(page.getByRole("heading", { name: "Recommended Dreams" })).toBeVisible({
    timeout: 10_000,
  });
  const melissaFeedCard = page
    .locator('[data-testid="feed-character-card"][data-focused="true"]')
    .filter({ has: page.locator('a[href^="/characters/melissa-burke"]') });
  await expect(melissaFeedCard).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  await melissaFeedCard.getByRole("button", { name: "Chat" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/characters/melissa-burke?resume=chat");
  const authExploreClass = await page
    .locator("aside")
    .getByRole("link", { name: "Explore" })
    .getAttribute("class");
  expect(authExploreClass?.split(/\s+/)).not.toContain("bg-[rgb(46,46,46)]");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Feed Chat Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  // The character page consumes resume=chat and opens the chat the guest asked for.
  await expect(page).toHaveURL(/\/chat\/[^/]+$/, { timeout: 15_000 });
});

test("feed like signup redirect returns anonymous intent to focused feed item", async ({
  page,
}) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/feed" },
  });
  const email = uniqueEmail("feed-like-signup-redirect");

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto("/feed?item=character%3Amelissa-burke");
  await expect(page.getByRole("heading", { name: "Recommended Dreams" })).toBeVisible({
    timeout: 10_000,
  });
  const melissaFeedCard = page
    .locator('[data-testid="feed-character-card"][data-focused="true"]')
    .filter({ has: page.locator('a[href^="/characters/melissa-burke"]') });
  await expect(melissaFeedCard).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  await melissaFeedCard.getByRole("button", { name: "Like" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    "/feed?item=character%3Amelissa-burke",
  );

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Feed Like Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/feed");
  expect(new URL(page.url()).searchParams.get("item")).toBe("character:melissa-burke");
  const focusedMelissaCard = page
    .locator('[data-testid="feed-character-card"][data-focused="true"]')
    .filter({ has: page.locator('a[href^="/characters/melissa-burke"]') });
  await expect(focusedMelissaCard).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  await focusedMelissaCard.getByRole("button", { name: "Like" }).click();
  await expect(focusedMelissaCard.getByRole("button", { name: "Liked" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  await expect
    .poll(() =>
      prisma.characterLike.findUnique({
        where: { userId_characterId: { userId: user.id, characterId: "melissa-burke" } },
      }),
    )
    .not.toBeNull();
  expect(pageErrors).toEqual([]);
  expect(
    consoleErrors.filter(
      (message) =>
        !message.includes("favicon") && !message.includes("status of 401 (Unauthorized)"),
    ),
  ).toEqual([]);
});

test("feed remix signup redirect preserves anonymous generator intent", async ({ page }) => {
  await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/feed" },
  });
  const email = uniqueEmail("feed-remix-signup-redirect");

  await page.goto("/feed?item=character%3Amelissa-burke");
  await expect(page.getByRole("heading", { name: "Recommended Dreams" })).toBeVisible({
    timeout: 10_000,
  });
  const melissaFeedCard = page
    .locator('[data-testid="feed-character-card"][data-focused="true"]')
    .filter({ has: page.locator('a[href^="/characters/melissa-burke"]') });
  await expect(melissaFeedCard).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  await melissaFeedCard.getByRole("button", { name: "Remix" }).click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe("melissa-burke");
  expect(new URL(page.url()).searchParams.get("remixFeedItemId")).toBe("character:melissa-burke");
  const insufficientBalance = page.getByTestId("generator-insufficient-balance");
  await expect(insufficientBalance).toContainText("Join free to get starter coins for this remix.");
  await expect(insufficientBalance).toHaveAttribute(
    "href",
    "/signup?next=%2Fgenerate%3FcharacterId%3Dmelissa-burke%26remixFeedItemId%3Dcharacter%253Amelissa-burke",
  );
  await insufficientBalance.click();

  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    "/generate?characterId=melissa-burke&remixFeedItemId=character%3Amelissa-burke",
  );
  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Feed Remix Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  expect(new URL(page.url()).searchParams.get("characterId")).toBe("melissa-burke");
  expect(new URL(page.url()).searchParams.get("remixFeedItemId")).toBe("character:melissa-burke");
  await expect(page.getByText("Remix ready from Feed. Adjust details and generate.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("button", { name: "Generate" })).toBeEnabled({ timeout: 10_000 });
});

test("feed UI supports share, report, and remix actions", async ({ page }) => {
  test.setTimeout(120_000);
  // This journey asserts clipboard/fallback feedback. Chrome on macOS also
  // exposes native sharing, whose successful handoff or cancellation is silent.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
  });
  await startSignedInAdultSession(page, "feed-actions");
  const token = `E2E Feed ${Date.now()} ${Math.floor(Math.random() * 1e6)}`;
  const ids = await seedExploreCharacters(token);
  const alternateCollection = await seedFeedCollection();
  const collection = await seedFeedCollection();
  const characterId = ids.delta;
  const optimizedStaticMediaRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/_next/image?") &&
      request.url().toLowerCase().includes("%2fimages%2fourdream%2f")
    ) {
      optimizedStaticMediaRequests.push(request.url());
    }
  });

  await page.goto("/feed");
  const feedCards = page.locator(
    '[data-testid="feed-character-card"], [data-testid="feed-collection-card"]',
  );
  await expect(page.locator('aside nav a[href="/feed"]')).toHaveClass(/bg-\[rgb\(46,46,46\)\]/);
  await expect(feedCards.first().locator("img").first()).toHaveAttribute("loading", "eager", {
    timeout: 10_000,
  });
  await expect
    .poll(() =>
      feedCards.evaluateAll((articles) =>
        articles.slice(0, 10).map((article) => article.querySelector("img")?.getAttribute("loading")),
      ),
    )
    .toEqual([
      "eager",
      "eager",
      "eager",
      "eager",
      "lazy",
      "lazy",
      "lazy",
      "lazy",
    ]);
  await expect(feedCards).toHaveCount(8);
  expect(optimizedStaticMediaRequests).toEqual([]);
  const collectionCard = page.getByTestId("feed-collection-card").filter({ hasText: collection.name });
  await expect(collectionCard).toBeVisible({ timeout: 10_000 });
  await expect(collectionCard.getByText("Creator collection")).toBeVisible();
  await expect(collectionCard.getByText("1 item")).toBeVisible();
  const collectionCommunityHref = `/community?collection=${encodeURIComponent(collection.id)}`;
  await expect(collectionCard.getByRole("link", { name: "View" })).toHaveAttribute(
    "href",
    collectionCommunityHref,
  );
  await collectionCard.getByRole("link", { name: "View" }).click();
  await expect.poll(() => {
    const current = new URL(page.url());
    return `${current.pathname}${current.search}`;
  }).toBe(collectionCommunityHref);
  await expect(page.getByText(`Showing collection: ${collection.name}.`)).toBeVisible({
    timeout: 10_000,
  });
  const focusedCommunityCollection = page
    .getByTestId("community-collection-card")
    .filter({ hasText: collection.name });
  await expect(focusedCommunityCollection).toHaveAttribute("data-focused", "true", {
    timeout: 10_000,
  });
  const alternateCollectionHref =
    `/community?collection=${encodeURIComponent(alternateCollection.id)}`;
  await page.evaluate((href) => {
    window.history.pushState(null, "", href);
  }, alternateCollectionHref);
  await expect.poll(() => {
    const current = new URL(page.url());
    return `${current.pathname}${current.search}`;
  }).toBe(alternateCollectionHref);
  await expect(
    page.getByText(`Showing collection: ${alternateCollection.name}.`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page
      .getByTestId("community-collection-card")
      .filter({ hasText: alternateCollection.name }),
  ).toHaveAttribute("data-focused", "true", { timeout: 10_000 });
  await expect(focusedCommunityCollection).toHaveAttribute(
    "data-focused",
    "false",
  );
  await page.locator('aside nav a[href="/community"]').click();
  await expect.poll(() => {
    const current = new URL(page.url());
    return `${current.pathname}${current.search}`;
  }).toBe("/community");
  await expect(page.getByText(`Showing collection: ${collection.name}.`)).toHaveCount(0);
  await expect(
    page.locator('[data-testid="community-collection-card"][data-focused="true"]'),
  ).toHaveCount(0);

  await page.locator('aside nav a[href="/feed"]').click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/feed");
  await expect(collectionCard).toBeVisible({ timeout: 10_000 });
  await collectionCard.getByRole("button", { name: "Share" }).click();
  await expect(page.getByText(/Share link copied\.|Share link:/)).toBeVisible({ timeout: 10_000 });
  await page.goto(`/feed?item=${encodeURIComponent(collection.itemId)}`);
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  const focusedCollectionCard = page.getByTestId("feed-collection-card").filter({ hasText: collection.name });
  await expect(focusedCollectionCard).toHaveAttribute("data-focused", "true", { timeout: 10_000 });
  await focusedCollectionCard.getByRole("button", { name: "Report" }).click();
  await submitReportDialog(page, "Something else against the rules", "E2E: collection feed report note.");
  await expect(page.getByText("Report submitted.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("feed-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("feed-status")).toHaveAttribute("aria-live", "polite");
  await expectContentReport("feed_item", collection.itemId, {
    category: "other_prohibited_content",
    description: "E2E: collection feed report note.",
  });

  await page.locator('aside nav a[href="/feed"]').click();
  await expect.poll(() => {
    const current = new URL(page.url());
    return `${current.pathname}${current.search}`;
  }).toBe("/feed");
  await expect(page.getByText("Showing shared dream.")).toHaveCount(0);
  const feedCard = page.locator("article").filter({
    has: page.locator(`a[href^="/characters/${characterId}"]`),
  });
  await expect(feedCard).toHaveCount(1, { timeout: 10_000 });
  await expect(feedCard).toBeVisible();
  for (const actionName of ["Chat", "Remix", "Share", "Report"]) {
    await expect(feedCard.getByRole("button", { name: actionName })).not.toHaveAttribute(
      "aria-pressed",
      /.+/,
    );
  }
  await expect(feedCard.getByRole("button", { name: "Like" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  const liked = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/v1/feed/items/${encodeURIComponent(`character:${characterId}`)}/like`,
  );
  await feedCard.getByRole("button", { name: "Like" }).click();
  expect((await liked).status()).toBe(200);
  await expect(feedCard.getByRole("button", { name: "Liked" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.reload();
  const reloadedFeedCard = page.locator("article").filter({
    has: page.locator(`a[href^="/characters/${characterId}"]`),
  });
  await expect(page.locator("article").first().locator("img").first()).toHaveAttribute("loading", "eager", {
    timeout: 10_000,
  });
  await expect(reloadedFeedCard).toHaveCount(1, { timeout: 10_000 });
  await expect(reloadedFeedCard.getByRole("button", { name: "Liked" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await reloadedFeedCard.getByRole("button", { name: "Share" }).click();
  await expect(page.getByText(/Share link copied\.|Share link:/)).toBeVisible({ timeout: 10_000 });
  await page.goto(`/feed?item=${encodeURIComponent(`character:${characterId}`)}`);
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  const sharedFeedCard = page.locator("article").first();
  await expect(sharedFeedCard.locator("img").first()).toHaveAttribute("loading", "eager");
  await expect(sharedFeedCard.getByText("Shared dream")).toBeVisible();
  await expect(sharedFeedCard.locator(`a[href^="/characters/${characterId}"]`)).toBeVisible();
  const focusedPaginationRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === "/api/v1/feed" &&
      url.searchParams.has("cursor")
    ) {
      focusedPaginationRequests.push(request.url());
    }
  });
  await page.getByRole("button", { name: "Load more" }).click();
  await expect.poll(() => focusedPaginationRequests.length).toBe(1);
  expect(
    new URL(focusedPaginationRequests[0]!).searchParams.get("item"),
  ).toBe(`character:${characterId}`);
  await expect.poll(() => feedCards.count()).toBeGreaterThan(8);
  const paginatedFeedHrefs = await feedCards.evaluateAll((cards) =>
    cards.map((card) =>
      card
        .querySelector<HTMLAnchorElement>(
          'a[href^="/characters/"], a[href^="/community?collection="]',
        )
        ?.getAttribute("href"),
    ),
  );
  expect(new Set(paginatedFeedHrefs).size).toBe(paginatedFeedHrefs.length);

  await sharedFeedCard.getByRole("button", { name: "Report" }).click();
  await submitReportDialog(page, "Spam, scam, or advertising", "E2E: shared feed card report note.");
  await expect(page.getByText("Report submitted.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("feed-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("feed-status")).toHaveAttribute("aria-live", "polite");
  await expectContentReport("feed_item", `character:${characterId}`, {
    category: "spam",
    description: "E2E: shared feed card report note.",
  });

  await sharedFeedCard.getByRole("button", { name: "Remix" }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/generate");
  await expect.poll(() => new URL(page.url()).searchParams.get("characterId")).toBe(characterId);
  await expect.poll(() => new URL(page.url()).searchParams.get("remixFeedItemId")).toBe(`character:${characterId}`);
  await expect(page.locator('select[aria-label="Character"]')).toHaveValue(characterId, {
    timeout: 10_000,
  });
  await expect(page.getByText("Remix ready from Feed. Adjust details and generate.")).toBeVisible({
    timeout: 10_000,
  });
  const generate = page.getByRole("button", { name: "Generate" });
  await expect(generate).toBeEnabled({ timeout: 45_000 });
  await generate.click();
  await expectGenerationAccepted(page);
  const job = await latestImageJob(page.request);
  const storedRemixJob = await prisma.generationJob.findUniqueOrThrow({
    where: { id: job.id },
    select: {
      sourceMeta: true,
      sourceType: true,
    },
  });
  expect(storedRemixJob.sourceType).toBe("feed_remix");
  expect(storedRemixJob.sourceMeta).toMatchObject({
    feedItemId: `character:${characterId}`,
    sourceCharacterId: characterId,
  });
  await drainWorker(page.request, job.id);
  const generatedMedia = await prisma.mediaAsset.findFirstOrThrow({
    where: { sourceJobId: job.id },
    select: { id: true },
  });
  await expect(page.getByText("Generation complete.")).toBeVisible({ timeout: 10_000 });
  const startNewMoment = page
    .getByRole("button", { name: "Create a new moment" })
    .first();
  await expect(startNewMoment).toBeVisible();
  await startNewMoment.click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("remixFeedItemId"))
    .toBeNull();
  await expect(
    page.getByText("Describe the next moment. The character identity stays locked."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Images" }).click();
  const generatedMediaCard = page.locator(
    `[data-testid="gallery-media-card"][data-media-id="${generatedMedia.id}"]`,
  );
  const galleryImage = generatedMediaCard.getByTestId("gallery-media-image");
  await expect(galleryImage).toHaveAttribute("loading", "eager", { timeout: 10_000 });
  const provenance = generatedMediaCard.getByTestId("gallery-provenance-link");
  await expect(provenance).toBeVisible({ timeout: 10_000 });
  await expect(provenance).toContainText("Remixed from Feed");
  await expect(provenance).toHaveAttribute(
    "href",
    `/feed?item=${encodeURIComponent(`character:${characterId}`)}`,
  );
  await provenance.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/feed");
  await expect(page.getByText("Showing shared dream.")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("article").first().locator(`a[href^="/characters/${characterId}"]`)).toBeVisible();
  expect(optimizedStaticMediaRequests).toEqual([]);
});

test("profile UI handles redeem, referral, billing, and media actions", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  const { email } = await startSignedInAdultSession(page, "profile");
  const code = `PROFILE${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  await seedRedeemCode(code, 300);
  const mutedTagSlug = await seedProfileMutedTagFixture(email);
  const mediaId = await seedDownloadableMedia(email);
  const blankMediaId = await seedBlankProfileMedia(email);
  const videoMediaId = await seedDownloadableVideoMedia(email);
  const nextName = uniqueName("profile renamed");
  const collectionName = uniqueName("profile collection");

  await page.goto("/profile");
  await expect(page.getByText("250 dreamcoins")).toBeVisible({ timeout: 10_000 });

  await page.getByLabel("Display name").fill(nextName);
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Profile updated.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("main").getByText(nextName, { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("banner").getByText(nextName, { exact: true })).toBeVisible();

  await page.getByRole("checkbox", { name: "Mute Slow Burn" }).check({ timeout: 10_000 });
  await page.getByRole("button", { name: "Save hidden tags" }).click();
  await expect(page.getByText("Preferences updated.")).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(async () => {
      const user = await prisma.user.findUniqueOrThrow({
        where: { email },
        select: { id: true },
      });
      const preferences = await prisma.userPreferences.findUnique({
        where: { userId: user.id },
        select: { mutedTags: true },
      });
      return Array.isArray(preferences?.mutedTags) ? preferences.mutedTags : [];
    })
    .toContain(mutedTagSlug);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Mute Slow Burn" })).toBeChecked({
    timeout: 10_000,
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Slow Burn" })).toHaveCount(0);
  await page.goto("/profile");

  await page.getByRole("button", { name: "Redeem code" }).click();
  await expect(page.getByText("Enter a code.")).toBeVisible({ timeout: 10_000 });

  await page.getByRole("textbox", { name: "Redeem code input" }).fill(code);
  await page.getByRole("button", { name: "Redeem code" }).click();
  await expect(page.getByText("Code redeemed.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("550 dreamcoins")).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: "Invite" }).click();
  await expect(page.getByText("Referral invite ready.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("profile-status")).toHaveAttribute("role", "status");
  await expect(page.getByTestId("profile-status")).toHaveAttribute("aria-live", "polite");
  await expect(page.getByLabel("Referral link")).toHaveValue(/ref=DREAM-/, { timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Copy invite link" })).toBeVisible({
    timeout: 10_000,
  });

  const billingCard = page.getByTestId("profile-billing-card");
  await expect(billingCard.getByText("No active paid access")).toBeVisible({ timeout: 10_000 });
  await expect(billingCard.getByRole("link", { name: "Compare plans" })).toHaveAttribute(
    "href",
    "/upgrade",
  );
  await billingCard.getByRole("link", { name: "Compare plans" }).click();
  await expect(page).toHaveURL(/\/upgrade$/);

  await page.goto("/profile");
  await page.getByRole("button", { name: "Media", exact: true }).click();
  const mediaCard = page.locator(`[data-media-id="${mediaId}"]`);
  await expect(mediaCard).toBeVisible({ timeout: 10_000 });
  const blankMediaCard = page.locator(`[data-media-id="${blankMediaId}"]`);
  await expect(blankMediaCard).toBeVisible({ timeout: 10_000 });
  await expect(blankMediaCard.getByTestId("profile-media-preview-fallback")).toContainText(
    "Preview unavailable",
  );
  await expect(blankMediaCard.getByTestId("profile-media-image")).toHaveCount(0);
  const videoCard = page.locator(`[data-media-id="${videoMediaId}"]`);
  await expect(videoCard.getByTestId("profile-media-video")).toBeVisible({ timeout: 10_000 });
  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((message) => !message.includes("favicon"))).toEqual([]);

  await page.getByRole("textbox", { name: "Search your library" }).fill("profile downloadable media");
  await expect(mediaCard).toBeVisible({ timeout: 10_000 });
  await expect(videoCard).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search your library" }).fill("no library match");
  await expect(page.getByRole("heading", { name: "No matches" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(mediaCard).toBeVisible({ timeout: 10_000 });
  await expect(blankMediaCard.getByTestId("profile-media-preview-fallback")).toContainText(
    "Preview unavailable",
  );
  await expect(videoCard.getByTestId("profile-media-video")).toBeVisible({ timeout: 10_000 });

  await mediaCard.getByRole("button", { name: "Add to collection" }).click();
  await mediaCard.getByLabel("Collection name").fill(collectionName);
  await mediaCard.getByRole("checkbox", { name: "Publish collection to Community" }).check();
  await mediaCard.getByRole("button", { name: "Create collection from media" }).click();
  await expect(page.getByText("Collection published to Community.")).toBeVisible({
    timeout: 10_000,
  });
  const viewCommunityLink = page.getByRole("link", { name: "View in Community" });
  await expect(viewCommunityLink).toHaveAttribute("href", /\/community\?collection=/, {
    timeout: 10_000,
  });

  await viewCommunityLink.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/community");
  const collectionCard = page
    .getByTestId("community-collection-card")
    .filter({ hasText: collectionName });
  await expect(collectionCard).toBeVisible({ timeout: 10_000 });
  await expect(collectionCard).toHaveAttribute("data-focused", "true", { timeout: 10_000 });
  await expect(collectionCard.getByText("1 item")).toBeVisible();

  await page.goto("/profile");
  await page.getByRole("button", { name: "Media", exact: true }).click();
  await expect(mediaCard).toBeVisible({ timeout: 10_000 });

  await mediaCard.getByRole("button", { name: "Report media" }).click();
  await submitReportDialog(page, "A real person, used without consent", "E2E: profile media report note.");
  await expect(page.getByText("Report submitted.")).toBeVisible({ timeout: 10_000 });
  await expectContentReport("media", mediaId, {
    category: "nonconsensual_real_person",
    description: "E2E: profile media report note.",
  });

  await mediaCard.getByRole("button", { name: "Download media" }).click();
  await expect(page.getByText("Download started.")).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => new URL(page.url()).pathname).toBe("/profile");
  expect(new URL(page.url()).searchParams.get("tab")).toBe("media");

  await mediaCard.getByRole("button", { name: "Delete media" }).click();
  await expect(page.getByText("Press Confirm delete to remove this media.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(mediaCard).toBeVisible();
  await mediaCard.getByRole("button", { name: "Confirm delete media" }).click();
  await expect(page.getByText("Media deleted.")).toBeVisible({ timeout: 10_000 });
  await expect(mediaCard).toHaveCount(0, { timeout: 10_000 });
  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((message) => !message.includes("favicon"))).toEqual([]);
});

test("mobile profile media publish links directly to the focused Community collection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { email } = await startSignedInAdultSession(page, "profile-collection-mobile");
  const mediaId = await seedDownloadableMedia(email);
  const collectionName = uniqueName("mobile profile collection");

  await page.goto("/profile");
  await page.getByRole("button", { name: "Media", exact: true }).click();
  const mediaCard = page.locator(`[data-media-id="${mediaId}"]`);
  await expect(mediaCard).toBeVisible({ timeout: 10_000 });

  await mediaCard.getByRole("button", { name: "Add to collection" }).click();
  await mediaCard.getByLabel("Collection name").fill(collectionName);
  // Collections start private; publishing is an explicit opt-in.
  const publishToggle = mediaCard.getByLabel("Publish collection to Community");
  await expect(publishToggle).not.toBeChecked();
  await publishToggle.check();
  await mediaCard.getByRole("button", { name: "Create collection from media" }).click();
  await expect(page.getByText("Collection published to Community.")).toBeVisible({
    timeout: 10_000,
  });
  const viewCommunityLink = page.getByRole("link", { name: "View in Community" });
  await expect(viewCommunityLink).toBeVisible({ timeout: 10_000 });
  await expect(viewCommunityLink).toHaveAttribute("href", /\/community\?collection=/);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
    )
    .toBe(true);

  await viewCommunityLink.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/community");
  await expect(page.getByText(`Showing collection: ${collectionName}.`)).toBeVisible({
    timeout: 10_000,
  });
  const collectionCard = page
    .getByTestId("community-collection-card")
    .filter({ hasText: collectionName });
  await expect(collectionCard).toHaveAttribute("data-focused", "true", { timeout: 10_000 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
    )
    .toBe(true);
});

test("profile prompts anonymous visitors to sign in before showing private controls", async ({
  page,
}) => {
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/profile" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("profile-signup-redirect");

  await page.goto("/profile#billing");

  const authPanel = page.getByTestId("profile-auth-required");
  await expect(authPanel).toBeVisible({ timeout: 10_000 });
  await expect(authPanel.getByRole("heading", { name: "Sign in to open Profile" })).toBeVisible();
  await expect(authPanel.getByRole("link", { name: "Log in" })).toHaveAttribute(
    "href",
    "/login?next=%2Fprofile%23billing",
  );
  await expect(authPanel.getByRole("link", { name: "Join Free" })).toHaveAttribute(
    "href",
    "/signup?next=%2Fprofile%23billing",
  );
  await expect(page.getByText("Couldn't load your balance and plan.")).toHaveCount(0);
  await expect(page.getByText("Couldn't load this tab")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out all sessions" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Delete confirmation" })).toHaveCount(0);

  await authPanel.getByRole("link", { name: "Join Free" }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/profile#billing");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Profile Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/profile");
  expect(new URL(page.url()).hash).toBe("#billing");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByTestId("profile-billing-card")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible({
    timeout: 10_000,
  });
});

test("profile subroutes preserve anonymous auth return targets", async ({ page }) => {
  const ageGate = await page.request.post("/api/v1/age-gate/accept", {
    data: { sourcePath: "/profile/redeem-code" },
  });
  expect(ageGate.ok(), await ageGate.text()).toBeTruthy();
  const email = uniqueEmail("profile-subroute-signup-redirect");
  const cases = [
    "/profile/redeem-code",
    "/profile/notifications",
    "/profile/account-management",
  ] as const;

  for (const path of cases) {
    await page.goto(path);
    const authPanel = page.getByTestId("profile-auth-required");
    await expect(authPanel).toBeVisible({ timeout: 10_000 });
    await expect(authPanel.getByRole("link", { name: "Log in" })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(path)}`,
    );
    await expect(authPanel.getByRole("link", { name: "Join Free" })).toHaveAttribute(
      "href",
      `/signup?next=${encodeURIComponent(path)}`,
    );
  }

  await page.goto("/profile/redeem-code");
  await page.getByTestId("profile-auth-required").getByRole("link", { name: "Join Free" }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/signup");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/profile/redeem-code");

  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Display name").fill("E2E Profile Subroute Signup Redirect");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Join Free" }).click();
  await completeSignupRecoveryCode(page);

  await expect.poll(() => new URL(page.url()).pathname).toBe("/profile/redeem-code");
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByTestId("profile-redeem-panel")).toBeVisible();
  await expect.poll(() =>
    page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
  ).toBe("Redeem code input");
});

test("my ai exposes group chat and Pack empty states with working creation links", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await startSignedInAdultSession(page, "my-ai-tabs");
  await page.goto("/custom");

  await expect(page.getByRole("heading", { name: "My AI" })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "recent" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "group chats" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.getByRole("button", { name: "packs" })).toHaveAttribute("aria-pressed", "false");

  await page.getByRole("button", { name: "group chats" }).click();
  await expect(page.getByRole("button", { name: "group chats" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("heading", { name: "No group chats yet" }),
  ).toBeVisible();
  await expect(
    page.getByTestId("library-empty-state").getByRole("link", { name: "Create a group chat" }),
  ).toHaveAttribute("href", "/chat/groups");
  await page.getByRole("button", { name: "packs" }).click();
  await expect(page.getByRole("button", { name: "packs" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "group chats" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("heading", { name: "No Packs yet" })).toBeVisible();
  await expect(page.getByTestId("library-empty-state").getByRole("link", { name: "Create a Pack" })).toHaveAttribute("href", "/packs/new");
  await expect(page.getByRole("link", { name: "Manage your Packs" })).toHaveAttribute("href", "/packs?scope=mine");
  await expect(page.getByRole("link", { name: "Browse free Packs" })).toHaveAttribute("href", "/packs");
  expect(consoleErrors.filter((message) => !message.includes("favicon"))).toEqual([]);
});

test("profile subroutes deep-link to the matching account panels", async ({ page }) => {
  await startSignedInAdultSession(page, "profile-subroutes");
  const cases = [
    {
      path: "/profile/redeem-code",
      testId: "profile-redeem-panel",
      activeLabel: "Redeem code input",
    },
    {
      path: "/profile/notifications",
      testId: "profile-notifications-panel",
      activeLabel: "Save hidden tags",
    },
    {
      path: "/profile/account-management",
      testId: "profile-account-management-panel",
      activeLabel: "Sign out all sessions",
    },
  ] as const;

  for (const profileRoute of cases) {
    let releasePreferences: (() => void) | undefined;
    if (profileRoute.path === "/profile/notifications") {
      const ready = new Promise<void>((resolve) => { releasePreferences = resolve; });
      await page.route("**/api/v1/profile/preferences", async (route) => {
        await ready;
        await route.continue();
      });
    }
    await page.goto(profileRoute.path);
    await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId(profileRoute.testId)).toBeVisible();
    const target = page.getByLabel(profileRoute.activeLabel, { exact: true });
    if (releasePreferences) {
      await expect(target).toBeDisabled();
      // Reproduce preferences arriving after the original 50 ms focus timer.
      await page.waitForTimeout(150);
      releasePreferences();
    }
    await expect(target).toBeEnabled();
    await expect(target).toBeFocused();
    if (releasePreferences) await page.unroute("**/api/v1/profile/preferences");
  }
});

test("profile account management signs out sessions and deletes the account", async ({
  page,
}) => {
  await startSignedInAdultSession(page, "profile-signout");
  await page.goto("/profile");
  await page.getByRole("button", { name: "Sign out all sessions" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // API fixture account changes must not race the old login document's redirect.
  await page.goto("about:blank");

  const { email } = await startSignedInAdultSession(page, "profile-delete");
  const user = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  const mediaId = await seedDownloadableMedia(email);
  const media = await prisma.mediaAsset.findUniqueOrThrow({
    where: { id: mediaId },
    select: { storageKey: true },
  });
  expect(media.storageKey).not.toBeNull();
  const blobPath = resolveLocalBlobPath(media.storageKey!);
  const chatSessionId = `e2e-ui-account-delete-session-${Date.now()}`;
  await prisma.recentChat.create({
    data: {
      sessionId: chatSessionId,
      userId: user.id,
      characterId: "melissa-burke",
      title: "Account deletion terminal canary",
      activeKey: `${user.id}:melissa-burke`,
    },
  });
  const chatTurnId = `${chatSessionId}-turn`;
  const chatAssistantMessageId = `${chatSessionId}-assistant`;
  await prisma.chatTurn.create({
    data: {
      id: chatTurnId,
      sessionId: chatSessionId,
      idempotencyKey: `${chatSessionId}-idempotency`,
      requestHash: `${chatSessionId}-hash`,
      userMessageId: `${chatSessionId}-user`,
      assistantMessageId: chatAssistantMessageId,
      userContent: "account deletion terminal canary",
      userStatus: "sent",
      assistantContent: "terminal canary reply",
      assistantStatus: "sent",
      memoryEnabled: true,
      terminalAt: new Date(),
    },
  });
  const chatLogPath = path.join(
    chatFsRoot(),
    "runs",
    chatTurnId,
    "1",
    "input.json",
  );
  await mkdir(path.dirname(chatLogPath), { recursive: true });
  await writeFile(chatLogPath, `${JSON.stringify({
    schemaVersion: 1,
    admittedAt: new Date().toISOString(),
    snapshot: {
      turnId: chatTurnId,
      attempt: 1,
      assistantMessageId: chatAssistantMessageId,
      userId: user.id,
    },
  })}\n`);
  const chatRelationshipPath = await seedCanonicalRelationshipFile(user.id, "account-delete-canary");

  await page.goto("/profile");
  const deleteButton = page.getByRole("button", { name: "Delete", exact: true });
  await expect(deleteButton).toBeDisabled();
  await page.getByLabel("Delete confirmation").fill("NOPE");
  await expect(deleteButton).toBeDisabled();
  await page.getByLabel("Delete confirmation").fill("DELETE");
  await expect(deleteButton).toBeDisabled();
  await page.getByLabel("Current account password").fill("Fixture-pass-1004");
  await expect(deleteButton).toBeEnabled();
  const deletionResponses: Array<{ status: number; payload: { data: { receipt: string } } }> = [];
  await page.route("**/api/v1/account/delete-request", async (route) => {
    // The successful response triggers a full navigation. Capture the real
    // server body before delivery so Chromium cannot evict it during redirect.
    const response = await route.fetch();
    deletionResponses.push({ status: response.status(), payload: await response.json() });
    await route.fulfill({ response });
  });
  await deleteButton.click();
  await expect.poll(() => deletionResponses.length).toBe(1);
  const deletionResponse = deletionResponses[0]!;
  expect(deletionResponse.status).toBe(200);
  expect(deletionResponse.payload.data.receipt).toEqual(expect.any(String));
  const statusPath = `/login#deletion=${encodeURIComponent(deletionResponse.payload.data.receipt)}`;
  await expect(page).toHaveURL(new URL(statusPath, page.url()).href);
  await expect(page.getByRole("heading", { name: "Account deletion scheduled" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Private status link — bookmark this page" })).toHaveAttribute("href", statusPath);

  const deletion = await prisma.accountDeletion.findUniqueOrThrow({
    where: { userId: user.id },
  });
  const statusResponse = await page.request.get("/api/v1/account/deletion-status", {
    headers: { authorization: `Bearer ${deletionResponse.payload.data.receipt}` },
  });
  expect(statusResponse.ok()).toBe(true);
  expect((await statusResponse.json()).data.deletion).toMatchObject({
    id: deletion.id, graceEndsAt: deletion.graceEndsAt.toISOString(), status: "awaiting_chat",
  });
  const requestEventId = `user_deleted_${user.id}`;
  const requestOutbox = await prisma.mainOutboxEvent.findUniqueOrThrow({
    where: { id: requestEventId },
  });
  expect(deletion).toMatchObject({
    status: "awaiting_chat",
    chatRequestEventId: requestEventId,
    chatCompletedAt: null,
    completedAt: null,
  });
  expect(
    deletion.graceEndsAt.getTime() - deletion.requestedAt.getTime(),
  ).toBe(ACCOUNT_DELETION_GRACE_PERIOD_MS);
  expect(requestOutbox).toMatchObject({
    status: "pending",
    attempts: 0,
    nextRunAt: deletion.graceEndsAt,
  });
  await expect(
    prisma.user.findUnique({ where: { id: user.id } }),
  ).resolves.toMatchObject({ status: "deleted" });
  await expect(
    prisma.session.count({ where: { userId: user.id } }),
  ).resolves.toBe(0);
  await expect(
    prisma.recentChat.findUnique({ where: { sessionId: chatSessionId } }),
  ).resolves.not.toBeNull();
  expect(await fileExists(chatLogPath)).toBe(true);
  expect(await fileExists(chatRelationshipPath)).toBe(true);
  expect(await fileExists(blobPath)).toBe(true);
  await expect(
    prisma.mediaAsset.findUnique({ where: { id: mediaId } }),
  ).resolves.not.toBeNull();

  await page.getByRole("link", { name: "Back to login", exact: true }).click();
  await waitForAuthWorkspaceReady(page);
  await page.getByLabel("Email").filter({ visible: true }).fill(email);
  await page.getByLabel("Password").filter({ visible: true }).fill("Fixture-pass-1004");
  await page.getByRole("button", { name: "Login" }).click();
  await expect(page.getByTestId("auth-status")).toHaveText(
    `This account was deleted at your request. Erasure completes by ${deletion.graceEndsAt.toISOString().slice(0, 10)}; it can no longer be signed in to.`,
  );

  // INTENT: the browser proves the real 30-day contract above. This run owns
  // its disposable Main DB, Redis namespace, Chat FS, and Blob root, so
  // advancing only this exact workflow is the safe clock seam for exercising
  // the destructive terminal chain without waiting 30 wall-clock days.
  const dueAt = new Date(deletion.requestedAt.getTime() + 1);
  expect(dueAt.getTime()).toBeLessThanOrEqual(Date.now());
  await prisma.$transaction(async (tx) => {
    const advancedDeletion = await tx.accountDeletion.updateMany({
      where: {
        id: deletion.id,
        userId: user.id,
        status: "awaiting_chat",
        chatRequestEventId: requestEventId,
        requestedAt: deletion.requestedAt,
        graceEndsAt: deletion.graceEndsAt,
      },
      data: { graceEndsAt: dueAt, version: { increment: 1 } },
    });
    if (advancedDeletion.count !== 1) {
      throw new Error("Account deletion clock authority changed before E2E advance");
    }
    const advancedOutbox = await tx.mainOutboxEvent.updateMany({
      where: {
        id: requestEventId,
        eventType: MAIN_TO_CHAT_EVENTS.accountDeletionRequestedV2,
        aggregateId: user.id,
        status: "pending",
        nextRunAt: deletion.graceEndsAt,
      },
      data: { nextRunAt: dueAt },
    });
    if (advancedOutbox.count !== 1) {
      throw new Error("Account deletion outbox authority changed before E2E advance");
    }
  });

  // The managed event consumer owns all three deletion stages. Observe its
  // durable completion instead of racing intermediate receipts with a second dispatcher.
  await expect.poll(async () => {
    return (await prisma.accountDeletion.findUnique({
      where: { id: deletion.id },
      select: { status: true },
    }))?.status;
  }, { timeout: 45_000 }).toBe("completed");
  expect(await fileExists(chatLogPath)).toBe(false);
  expect(await fileExists(chatRelationshipPath)).toBe(false);

  const advancedDeletion = await prisma.accountDeletion.findUniqueOrThrow({
    where: { id: deletion.id },
    select: { chatCompletionEventId: true },
  });
  expect(advancedDeletion.chatCompletionEventId).toMatch(/^chat_account_erasure_v2_/);
  await expect(
    prisma.inboundEventReceipt.findUniqueOrThrow({
      where: {
        sourceService_sourceEventId: {
          sourceService: accountErasureCompletionReceiptSource,
          sourceEventId: advancedDeletion.chatCompletionEventId!,
        },
      },
    }),
  ).resolves.toMatchObject({
    processingState: "processed",
    processedAt: expect.any(Date),
  });
  expect(await fileExists(blobPath)).toBe(false);
  await expect(
    prisma.user.findUnique({ where: { id: user.id } }),
  ).resolves.toBeNull();
  await expect(
    prisma.recentChat.findUnique({ where: { sessionId: chatSessionId } }),
  ).resolves.toBeNull();
  await expect(
    prisma.mediaAsset.findUnique({ where: { id: mediaId } }),
  ).resolves.toBeNull();
  await expect(
    prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletion.id } }),
  ).resolves.toMatchObject({
    userId: null,
    status: "completed",
    chatRequestEventId: null,
    chatCompletionEventId: advancedDeletion.chatCompletionEventId,
    chatCompletedAt: expect.any(Date),
    blobExpectedCount: 1,
    blobDeletedCount: 1,
    mainPurgedAt: expect.any(Date),
    completedAt: expect.any(Date),
    lastError: null,
  });
  await expect(
    prisma.mainOutboxEvent.findUnique({ where: { id: requestEventId } }),
  ).resolves.toBeNull();
  await expect(
    prisma.accountDeletionBlobReceipt.findMany({
      where: { deletionId: deletion.id },
    }),
  ).resolves.toEqual([
    expect.objectContaining({
      storageKey: null,
      status: "deleted",
      deletedAt: expect.any(Date),
      attempts: expect.any(Number),
      leaseOwner: null,
      leaseExpiresAt: null,
      storageKeyHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
  ]);
  const terminalBlobReceipt = await prisma.accountDeletionBlobReceipt.findFirstOrThrow({
    where: { deletionId: deletion.id },
    select: { attempts: true },
  });
  expect(terminalBlobReceipt.attempts).toBeGreaterThanOrEqual(1);
  await page.goto(statusPath);
  await expect(page.getByRole("heading", { name: "Account deletion completed" })).toBeVisible();
});
