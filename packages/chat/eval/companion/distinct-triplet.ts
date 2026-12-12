// SPEC: anchor-free re-judge of distinct.ts replies. Each triplet holds two
// replies by Character A to two different probes and one reply by Character B
// to a third probe, names redacted and order shuffled. The judge names the odd
// one out (chance 1/3). Topics never repeat inside a triplet, so only a stable,
// recognisable voice and consistent personal material can identify the pair.
// INTENT: distinct.ts attribution compares replies with fixed role anchors;
// those anchors were the old seed's `setup` text, which the old Souls carried
// verbatim, so the attribution score favoured them. This check has no anchor.
// Every set gets the same triplet plan, interleaved, for a paired comparison.
//
// Usage (cwd packages/chat):
//   bun eval/companion/distinct-triplet.ts --runs dirA,dirB,... [--triplets 90]
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const runs = (args.get("runs") ?? "").split(",").filter(Boolean);
const count = Number(args.get("triplets") ?? 90);
const judge = { url: process.env.CHAT_MODEL_BASE_URL, key: process.env.CHAT_MODEL_API_KEY ?? "none", model: process.env.CHAT_MODEL_NAME };
type Reply = { probe: string; sample: number; key: string; text: string };
const load = (dir: string) => readFileSync(join(dir, "results.jsonl"), "utf8").trim().split("\n")
  .map(line => JSON.parse(line) as Reply & { type: string }).filter(row => row.type === "reply");
const sets = runs.map(dir => ({ dir, replies: load(dir) }));
const names: Record<string, string> = { "melissa-burke": "Melissa Burke", "sarah-mercer": "Sarah Mercer", "kennedy-graham": "Kennedy Graham", sophie: "Sophie", "emily-coming-home": "Emily", "diana-weird-girl": "Diana" };
const redact = (text: string, key: string) => (names[key] ?? key).split(/\s+/).reduce((value, part) => value.replace(new RegExp(`\\b${part}\\b`, "gu"), "[NAME]"), text);
const keys = [...new Set(sets[0]!.replies.map(row => row.key))].sort();
const probes = [...new Set(sets[0]!.replies.map(row => row.probe))].sort();
const rand = (seed: string, n: number) => parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16) % n;

const plan = Array.from({ length: count }, (_, index) => {
  const a = keys[rand(`a${index}`, keys.length)]!;
  const others = keys.filter(key => key !== a);
  const b = others[rand(`b${index}`, others.length)]!;
  const pool = [...probes];
  const take = (salt: string) => pool.splice(rand(`${salt}${index}`, pool.length), 1)[0]!;
  const [p1, p2, p3] = [take("p1"), take("p2"), take("p3")];
  const sample = rand(`s${index}`, 2);
  const odd = rand(`o${index}`, 3);
  const items = [{ key: a, probe: p1 }, { key: a, probe: p2 }];
  items.splice(odd, 0, { key: b, probe: p3 });
  return { items, odd, sample };
});

const PROMPT = `Three replies from an adult companion roleplay product follow, each answering a different user message. Two were written by the same Character; one was written by a different Character. Names are redacted. Judge by voice, personality, speech habits and personal details. Return ONLY JSON: {"odd": 1|2|3, "reason": "one short sentence"}`;
async function ask(texts: string[]): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${judge.url}/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${judge.key}` },
      body: JSON.stringify({ model: judge.model, temperature: 0, max_tokens: 1024, chat_template_kwargs: { enable_thinking: false, reasoning_effort: "none" }, thinking_budget: 0,
        messages: [{ role: "system", content: PROMPT }, { role: "user", content: texts.map((text, i) => `${i + 1}. <<<${text}>>>`).join("\n\n") }] }),
      signal: AbortSignal.timeout(180_000),
    }).catch(() => null);
    if (!response?.ok) continue;
    const body = await response.json().catch(() => null) as { choices?: Array<{ message?: { content: string | null } }> } | null;
    const raw = (body?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
    const odd = Number(raw.match(/"odd"\s*:\s*"?(\d)/)?.[1]);
    if (odd >= 1 && odd <= 3) return odd - 1;
  }
  return null;
}

const score = sets.map(() => ({ correct: 0, judged: 0, failed: 0, perKey: {} as Record<string, [number, number]> }));
const start = Number(args.get("start") ?? 0);
const end = Number(args.get("end") ?? count);
for (const [index, triplet] of plan.entries()) {
  if (index < start || index >= end) continue;
  for (const [s, set] of sets.entries()) {
    const texts = triplet.items.map(item => {
      const row = set.replies.find(reply => reply.key === item.key && reply.probe === item.probe && reply.sample === triplet.sample);
      return row ? redact(row.text, row.key) : null;
    });
    if (texts.some(text => !text)) { score[s]!.failed++; continue; }
    const answer = await ask(texts as string[]);
    appendFileSync(join(set.dir, "triplets.jsonl"), `${JSON.stringify({ index, odd: triplet.odd, answer, items: triplet.items, sample: triplet.sample })}\n`);
    if (answer === null) { score[s]!.failed++; continue; }
    const pairKey = triplet.items.find((_, i) => i !== triplet.odd)!.key;
    const entry = score[s]!.perKey[pairKey] ??= [0, 0];
    score[s]!.judged++; entry[1]++;
    if (answer === triplet.odd) { score[s]!.correct++; entry[0]++; }
  }
  process.stdout.write(index % 10 === 9 ? `${index + 1}` : ".");
}
const summary = sets.map((set, s) => ({ run: set.dir, chance: 1 / 3, accuracy: score[s]!.correct / Math.max(1, score[s]!.judged), ...score[s]! }));
writeFileSync(join(sets.at(-1)!.dir, "..", `triplet-${Date.now()}.json`), JSON.stringify({ judgeModel: judge.model, triplets: count, summary }, null, 2));
console.log(`\n${JSON.stringify(summary.map(row => ({ run: row.run.split("/").at(-1), accuracy: row.accuracy.toFixed(3), judged: row.judged, failed: row.failed })), null, 2)}`);
