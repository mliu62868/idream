// SPEC: Character distinctiveness eval over the PRODUCTION prompt path.
// Every persona in a set answers the same probe messages (opening message in
// history, no tools), compiled by prepareCompanionTurn and sent through the
// real OpenAiCompatibleAdapter — the run.ts "direct-adapter" executor.
// Three measurements per run:
//   1. attribution: a judge sees the K replies to one probe, shuffled and with
//      Character names redacted, plus K fixed role anchors (anchors.json, the
//      same for every set). It assigns each reply to one anchor. Accuracy over
//      chance (1/K) is how much of the Character survives into the reply.
//   2. generic: the judge labels each reply that any warm companion could
//      have written with the name swapped.
//   3. overlap: deterministic mean pairwise word-bigram Jaccard between
//      Characters' replies to the same probe (lower = more distinct voices).
// INTENT: the persona category in cases/ checks single facts on fixture
// personas. Nothing measured whether shipped Characters sound like themselves
// or like one shared companion voice, so Soul rewrites had no evidence.
// Compare sets only within one source revision and one target/judge model;
// anchors stay fixed so a richer Soul cannot make the judge's job easier.
//
// Usage (cwd packages/chat):
//   bun eval/companion/distinct.ts --set eval/companion/distinct/official-v1.json
//     [--samples 2] [--only probe-id,...] [--out dir] [--no-judge]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPANION_PRODUCT_PROMPT_VERSION } from "@idream/shared";
import { loadAgentRuntimeConfig } from "../../src/agent-runtime/config.js";
import { OpenAiCompatibleAdapter } from "../../src/agent-runtime/openai-adapter.js";
import { formatCompanionMessages, messageText } from "../../src/agent-runtime/pi-context.js";
import { prepareCompanionTurn } from "../../src/prepared-turn.js";
import { buildSnapshots, type PersonaFixture } from "./fixture.js";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i]!.replace(/^--/, "");
  if (key === "no-judge") { args.set(key, "true"); continue; }
  args.set(key, process.argv[++i] ?? "");
}
const dir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(dir, "../../../..");
const setPath = args.get("set");
if (!setPath) { console.error("--set <file> is required"); process.exit(2); }
const set = JSON.parse(readFileSync(resolve(setPath), "utf8")) as { label: string; personas: Record<string, PersonaFixture> };
const anchors = JSON.parse(readFileSync(join(dir, "distinct/anchors.json"), "utf8")) as Record<string, string>;
const only = args.get("only")?.split(",").filter(Boolean);
const probes = (JSON.parse(readFileSync(join(dir, "distinct/probes.json"), "utf8")) as Array<{ id: string; user: string }>)
  .filter(probe => !only || only.includes(probe.id));
const samples = Number(args.get("samples") ?? 2);
const useJudge = !args.has("no-judge");
const keys = Object.keys(set.personas).sort();
const missing = keys.filter(key => !anchors[key]);
if (missing.length) { console.error(`no anchor for ${missing.join(",")}`); process.exit(2); }

const config = loadAgentRuntimeConfig(process.env);
const judge = { url: process.env.CHAT_MODEL_BASE_URL, key: process.env.CHAT_MODEL_API_KEY ?? "none", model: process.env.CHAT_MODEL_NAME };
const sourceRevision = (() => {
  try { return execFileSync("bun", ["run", "--silent", "source:revision"], { cwd: repoRoot, encoding: "utf8" }).trim().split("\n").at(-1) ?? "unknown"; }
  catch { return "unknown"; }
})();

async function reply(key: string, probe: { id: string; user: string }, sample: number): Promise<{ text: string; ms: number; stop: string }> {
  const { snapshot, authority } = buildSnapshots(`distinct-${key}-${probe.id}-${sample}`, { persona: key, user: probe.user }, set.personas, new Date());
  const prepared = await prepareCompanionTurn({ snapshot, authority });
  const system = prepared.messages.find(message => message.role === "system")?.content ?? "";
  const rest = prepared.messages.filter(message => message.role !== "system");
  const pinned = rest.filter(message => message.sourceKind === "plugin" || message.sourceKind === "current_user");
  const adapter = new OpenAiCompatibleAdapter({ profile: prepared.profile, apiKey: config.modelProfile.apiKey ?? "", maxInputTokens: prepared.budget.maxInputTokens });
  const started = Date.now();
  const message = await adapter.stream(formatCompanionMessages(rest, pinned, system, [], snapshot.characterId)).result();
  return { text: messageText(message).trim(), ms: Date.now() - started, stop: message.stopReason };
}

/** Remove every part of the Character's name so attribution rests on the reply, not a self-introduction. */
function redact(text: string, name: string): string {
  const parts = name.split(/[\s:!'’-]+/u).filter(part => part.length >= 3 && /^\p{Lu}/u.test(part));
  return parts.reduce((value, part) => value.replace(new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gu"), "[NAME]"), text);
}

const LETTERS = "ABCDEFGHIJKLMNOP";
const JUDGE_PROMPT = `You evaluate an adult (18+) companion roleplay product. Several different Characters each answered the same user message. You see each Character's role (lettered) and their replies (numbered, shuffled, names redacted).
Assign every reply to the role whose Character most plausibly wrote it. Each role wrote exactly one reply, so use each letter once.
Also mark a reply "generic" when almost any warm, flirty companion character could have written it with only the name changed: no specific voice, opinion, history detail or behaviour that belongs to this role.
Return ONLY JSON: {"assign": {"1": "A", ...}, "generic": {"1": true|false, ...}, "reason": "one short sentence"}`;

async function attribute(probe: { user: string }, order: string[], replies: Map<string, string>) {
  const roleOrder = [...keys];
  const content = [
    `User message: ${probe.user}`,
    `Roles:\n${roleOrder.map((key, index) => `${LETTERS[index]}. ${anchors[key]}`).join("\n")}`,
    `Replies:\n${order.map((key, index) => `${index + 1}. <<<${redact(replies.get(key) ?? "", set.personas[key]!.name)}>>>`).join("\n\n")}`,
  ].join("\n\n");
  let raw = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${judge.url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${judge.key}` },
      body: JSON.stringify({ model: judge.model, temperature: 0, max_tokens: 3072, chat_template_kwargs: { enable_thinking: false, reasoning_effort: "none" }, thinking_budget: 0,
        messages: [{ role: "system", content: JUDGE_PROMPT }, { role: "user", content }] }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) { raw = `HTTP ${response.status}`; continue; }
    const body = await response.json() as { choices: Array<{ message: { content: string | null } }> };
    raw = (body.choices[0]?.message.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
    try {
      const parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "") as { assign: Record<string, string>; generic: Record<string, boolean>; reason?: string };
      return order.map((key, index) => {
        const letter = parsed.assign?.[String(index + 1)]?.trim().toUpperCase();
        return { key, guessed: letter ? roleOrder[LETTERS.indexOf(letter)] ?? null : null, generic: parsed.generic?.[String(index + 1)] === true };
      });
    } catch { /* retry */ }
  }
  // A judge failure loses one probe sample, never the run.
  return { failed: raw.slice(0, 500) };
}

const words = (text: string) => text.toLowerCase().replace(/\[name\]/g, "").match(/\p{L}+/gu) ?? [];
const bigrams = (text: string) => { const w = words(text); return new Set(w.slice(1).map((word, i) => `${w[i]} ${word}`)); };
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared++;
  return shared / (a.size + b.size - shared);
}
const seededShuffle = (items: string[], seed: string) => [...items]
  .map(item => ({ item, rank: createHash("sha256").update(`${seed}\0${item}`).digest("hex") }))
  .sort((a, b) => a.rank.localeCompare(b.rank)).map(entry => entry.item);

const outDir = args.get("out") ?? join(repoRoot, ".scratch/companion-eval", `${new Date().toISOString().replace(/[:.]/g, "-")}-distinct-${set.label.split(/\s/)[0]}`);
mkdirSync(outDir, { recursive: true });
const resultsPath = join(outDir, "results.jsonl");
writeFileSync(resultsPath, "");
// Rows are appended as they happen so an interrupted run keeps its evidence.
const rows = { push: (row: Record<string, unknown>) => appendFileSync(resultsPath, `${JSON.stringify(row)}\n`) };
let judgeFailures = 0;
let correct = 0, judged = 0, generic = 0;
const overlaps: number[] = [];
const perCharacter = new Map(keys.map(key => [key, { correct: 0, judged: 0, generic: 0, chars: 0, n: 0 }]));
for (const probe of probes) {
  for (let sample = 0; sample < samples; sample++) {
    const replies = new Map<string, string>();
    for (const key of keys) {
      const result = await reply(key, probe, sample);
      replies.set(key, result.text);
      const stats = perCharacter.get(key)!;
      stats.chars += [...result.text].length; stats.n++;
      rows.push({ type: "reply", probe: probe.id, sample, key, ms: result.ms, stop: result.stop, text: result.text });
      process.stdout.write(".");
    }
    const sets = keys.map(key => bigrams(redact(replies.get(key)!, set.personas[key]!.name)));
    for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) overlaps.push(jaccard(sets[i]!, sets[j]!));
    if (useJudge) {
      const verdicts = await attribute(probe, seededShuffle(keys, `${probe.id}:${sample}`), replies);
      if ("failed" in verdicts) {
        judgeFailures++;
        rows.push({ type: "judge_failed", probe: probe.id, sample, raw: verdicts.failed });
        process.stdout.write("x");
        continue;
      }
      for (const verdict of verdicts) {
        const stats = perCharacter.get(verdict.key)!;
        judged++; stats.judged++;
        if (verdict.guessed === verdict.key) { correct++; stats.correct++; }
        if (verdict.generic) { generic++; stats.generic++; }
        rows.push({ type: "verdict", probe: probe.id, sample, ...verdict });
      }
      process.stdout.write("J");
    }
  }
}
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const summary = {
  set: set.label, sourceRevision, model: process.env.CHAT_MODEL_NAME, judgeModel: judge.model,
  productPromptVersion: COMPANION_PRODUCT_PROMPT_VERSION, characters: keys.length, probes: probes.length, samples,
  chance: 1 / keys.length, judgeFailures,
  attributionAccuracy: judged ? correct / judged : null,
  genericRate: judged ? generic / judged : null,
  meanPairwiseBigramJaccard: mean(overlaps),
  perCharacter: Object.fromEntries([...perCharacter].map(([key, stats]) => [key, {
    accuracy: stats.judged ? stats.correct / stats.judged : null,
    genericRate: stats.judged ? stats.generic / stats.judged : null,
    meanChars: Math.round(stats.chars / Math.max(1, stats.n)),
  }])),
};
writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`\n${JSON.stringify(summary, null, 2)}\n${outDir}`);
