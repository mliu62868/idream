// SPEC: publish the official cold-start Souls from official-cold-start-content.ts
// through the governed Admin path: new Soul version → Release → publish command
// → release executor; a Character still on its cold-start editorial import goes
// through the editorial importer instead. Nothing is written around the
// validators; a Character whose Release fails stays on its current Release.
// INTENT: seed.ts only refreshes mutable compatibility columns of legacy
// official Characters; Chat reads the immutable ContentVersion pinned by the
// serving Release, so a Soul rewrite reaches conversations only through this.
//
// Usage (cwd packages/main): bun src/scripts/publish-official-souls.ts
//   [--actor seed-admin-user] [--only id,id] [--dry-run]
import { randomUUID } from "node:crypto";
import { loadCharacterSoulSnapshot } from "@idream/shared";
import { prisma } from "@/server/lib/db";
import { env } from "@/server/lib/env";
import { officialCharacterSeeds } from "@/lib/official-cold-start-content";
import { createCharacterSoulVersion } from "@/server/modules/admin-v2/characters/soul-version";
import { createCharacterRelease } from "@/server/modules/admin-v2/characters/release-lifecycle";
import { executeCharacterReleaseCommand } from "@/server/modules/admin-v2/characters/release-executor";
import { acceptControlPlaneCommand } from "@/server/modules/admin-v2/shared/control-plane-command";
import { ensureOfficialEditorialCatalogQualification } from "@/server/modules/ourdream/public-catalog-qualification";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i]!.replace(/^--/, "");
  if (key === "dry-run") { args.set(key, "true"); continue; }
  args.set(key, process.argv[++i] ?? "");
}
const dryRun = args.has("dry-run");
const only = args.get("only")?.split(",").filter(Boolean);
const actor = { id: args.get("actor") ?? "seed-admin-user", role: "admin" as const };
const runId = randomUUID().slice(0, 8);

async function publish(card: (typeof officialCharacterSeeds)[number]) {
  const characterId = card.id;
  const project = await prisma.characterProject.findFirst({ where: { characterId } });
  const content = await prisma.characterContentVersion.findFirst({
    where: { characterId }, orderBy: [{ version: "desc" }, { id: "desc" }],
  });
  if (!project || !content) return { characterId, outcome: "skipped: no project or content version" };
  const current = loadCharacterSoulSnapshot(content.personaSnapshot);
  if (!current.ok) return { characterId, outcome: `skipped: current Soul unreadable (${current.diagnostics.map(d => d.code).join(",")})` };
  const detailsMarkdown = card.detailsMarkdown.trim();
  // A rerun after a failed Release finds the new Soul already the latest
  // version: release it instead of reporting it unchanged.
  const soulIsCurrent = current.snapshot.soul.detailsMarkdown === detailsMarkdown;
  const serving = await prisma.characterServing.findUnique({
    where: { characterId }, select: { currentRelease: { select: { characterContentVersionId: true, legacy: true } } },
  });
  if (soulIsCurrent && serving?.currentRelease?.characterContentVersionId === content.id) {
    return { characterId, outcome: "unchanged" };
  }
  const persona = {
    name: current.snapshot.soul.name,
    age: current.snapshot.soul.age,
    gender: current.snapshot.soul.gender,
    characterPromise: current.snapshot.soul.characterPromise,
    detailsMarkdown,
    firstMessage: card.firstMessage,
  };
  if (dryRun) {
    return { characterId, outcome: soulIsCurrent ? "would release the existing latest Soul" : `would publish (${current.snapshot.soul.detailsMarkdown.length} → ${detailsMarkdown.length} chars)` };
  }

  const requestId = `official-soul-${runId}-${characterId}`;
  if (!soulIsCurrent) {
    await createCharacterSoulVersion({
      characterId, expectedProjectVersion: project.version, expectedContentVersionId: content.id,
      actor, requestId: `${requestId}-soul`, persona,
    });
  }
  // A cold-start Character still served by its editorial import has no
  // approved asset pack, so the operator Release gate rejects it. The editorial
  // importer (the path seed.ts uses) projects the latest Admin Soul version
  // into a new editorial Release instead.
  if (serving?.currentRelease?.legacy) {
    const imported = await ensureOfficialEditorialCatalogQualification(prisma, {
      characterId, expectedAssetId: `seed-image-${characterId}`,
      expectedSeedSource: "src/lib/official-cold-start-content.ts",
    });
    return { characterId, outcome: `editorial release ${imported.releaseId}${imported.replayed ? " (replayed)" : ""}` };
  }
  const projectVersion = (await prisma.characterProject.findUniqueOrThrow({ where: { id: project.id } })).version;
  const release = await createCharacterRelease({
    request: new Request("http://localhost/internal/publish-official-souls"), characterId,
    expectedProjectVersion: projectVersion, reason: "Official Soul rewrite (ADR-18 §8)", actor, requestId: `${requestId}-release`,
  });
  const accepted = await acceptControlPlaneCommand(prisma, {
    environment: env.APP_ENV, actor, idempotencyKey: `${requestId}-publish`,
    commandType: "character.release.publish", target: { type: "character_release", id: release.id },
    expectedVersion: release.version, payload: {}, retryMode: "idempotent",
    reason: "Official Soul rewrite (ADR-18 §8)", requestId: `${requestId}-publish`,
  });
  const executed = await executeCharacterReleaseCommand(prisma, { commandId: accepted.commandId, workerId: actor.id });
  return { characterId, outcome: `release ${release.id}: ${JSON.stringify(executed).slice(0, 300)}` };
}

for (const card of officialCharacterSeeds.filter(item => !only || only.includes(item.id))) {
  try {
    console.log(JSON.stringify(await publish(card)));
  } catch (error) {
    console.log(JSON.stringify({ characterId: card.id, outcome: `error: ${error instanceof Error ? error.message : String(error)}`, details: (error as { details?: unknown }).details }));
  }
}
await prisma.$disconnect();
