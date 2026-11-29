import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/lib/db";
import {
  PRODUCTION_H3_VIDEO_PROFILE,
  productionVideoRecipeForProfile,
} from "@/server/modules/generation/production-video-profile";

const key = "profile_video_h3_v1";
const redgraftKey = "profile_video_redgraft_ltx25_v1";
const prefix = "test-ltx-default-";
const sql = await readFile(new URL("../../../db/sql/2026-11-29-ltx-default-video.sql", import.meta.url), "utf8");
const profiles = () => prisma.generationModelProfile.findMany({ where: { profileKey: key }, orderBy: { version: "asc" } });
let originals: Awaited<ReturnType<typeof profiles>>;
let redgraftOriginals: Awaited<ReturnType<typeof profiles>>;

// The v6 default publication this cutover retires (H3 before 2026-11-29).
const { publicSelection: _explicitOnly, ...v6RunnerConfig } = PRODUCTION_H3_VIDEO_PROFILE.runnerConfig as
  typeof PRODUCTION_H3_VIDEO_PROFILE.runnerConfig & { publicSelection?: unknown };

beforeEach(async () => {
  originals = await profiles();
  redgraftOriginals = await prisma.generationModelProfile.findMany({ where: { profileKey: redgraftKey } });
  const seeded = originals.find(profile => profile.status === "active");
  if (!seeded) throw new Error("Expected seeded H3 profile");
  await prisma.generationModelProfile.deleteMany({ where: { profileKey: key } });
  await prisma.generationModelProfile.create({ data: JSON.parse(JSON.stringify({ ...seeded,
    id: `${prefix}v6`, version: 6, enabled: true, costMultiplier: 1.75,
    runnerConfig: v6RunnerConfig,
    dryRunSummary: { status: "passed", selectionPolicy: "default_video" },
  })) });
});

afterEach(async () => {
  await prisma.generationAttempt.deleteMany({ where: { id: { startsWith: prefix } } });
  await prisma.generationJob.deleteMany({ where: { id: { startsWith: prefix } } });
  await prisma.generationModelProfile.deleteMany({ where: { profileKey: { in: [key, redgraftKey] } } });
  await prisma.generationModelProfile.createMany({ data: JSON.parse(JSON.stringify([...originals, ...redgraftOriginals])) });
});

async function publish() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try { await client.query(sql); }
  finally { await client.query("ROLLBACK"); await client.end(); }
}

describe("LTX default video cutover", () => {
  it("archives H3 v6 and publishes a disabled explicit-only v7; replay is inert", async () => {
    const [old] = await profiles();
    await publish();
    const [archived, current] = await profiles();
    expect(archived).toEqual({ ...old, status: "archived", archivedAt: expect.any(Date), updatedAt: expect.any(Date) });
    expect(current).toMatchObject({ ...PRODUCTION_H3_VIDEO_PROFILE, id: "profile_video_h3_v1-mystic-explicit-v7",
      status: "active", enabled: false, costMultiplier: 1.75,
      dryRunSummary: { status: "passed", selectionPolicy: "explicit_only", previousProfileId: old.id } });
    // Disabled now, but byte-for-byte the v7 authority, so re-enabling needs no new publication.
    expect(productionVideoRecipeForProfile(current)).toBeNull();
    expect(productionVideoRecipeForProfile({ ...current, enabled: true })?.profileKey).toBe(key);
    await publish();
    expect(await profiles()).toEqual([archived, current]);
  });

  it.each([{ model: "minimax-h3-mystic-i2v" }, { profileId: key }])("refuses pending H3 jobs (%j)", async pin => {
    await prisma.generationJob.create({ data: { id: `${prefix}pending`, userId: "seed-dev-user",
      mode: "video", status: "queued", ...pin, controls: {}, presetIds: [] } });
    const before = await profiles();
    await expect(publish()).rejects.toThrow("Pending H3 work must finish");
    expect(await profiles()).toEqual(before);
  });

  it("refuses a running H3 attempt even when its job is terminal", async () => {
    const job = await prisma.generationJob.create({ data: { id: `${prefix}terminal`, userId: "seed-dev-user",
      mode: "video", status: "completed", controls: {}, presetIds: [] } });
    await prisma.generationAttempt.create({ data: { id: `${prefix}running`, requestId: job.id,
      attemptNo: 1, status: "running", startedAt: new Date(), profileKey: key, profileVersion: 6,
      workflowKey: "minimax-h3-mystic-i2v", workflowVersion: 5 } });
    await expect(publish()).rejects.toThrow("Pending H3 work must finish");
  });

  it("refuses to retire the H3 default while no enabled RedGraft publication is active", async () => {
    await prisma.generationModelProfile.updateMany({ where: { profileKey: redgraftKey }, data: { enabled: false } });
    const before = await profiles();
    await expect(publish()).rejects.toThrow("An enabled RedGraft LTX 2.5 v8/v9 publication must be active first");
    expect(await profiles()).toEqual(before);
  });
});
