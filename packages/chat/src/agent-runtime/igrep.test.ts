import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CompanionWorkspaceRebuild } from "@idream/shared/chat/companion-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  IgrepMemoryBuilder,
  createIgrepTools,
  igrepFailureCategory,
  observeIgrepWake,
  healIgrepMemory,
  IgrepWakeMaintenanceError,
  recallIgrepMemory,
  probeIgrepLifecycle,
  runJsonCommand,
  type JsonCommandOptions,
} from "./igrep";
import { AttemptWorkspaceStore, relationshipWorkspacePath } from "./workspace";
import { BoundedCommandError } from "./bounded-command";

const temporary: string[] = [];
const cli = (command = "igrep") => ({command, env: {PATH:process.env.PATH}});
const memoryEnvelope = (options: JsonCommandOptions) => ({
  schema: "igrep.mem/3", provider: "igrep", action: options.args[1], outcome: "success", pendingRows: 0, ok: true, warnings: [],
  ...(options.args[1] === "wake" ? { workspaceRoot: options.args[options.args.indexOf("--workspace") + 1], markdownContext: "" } : {}),
});
/** Wake as 0.1.172 renders a forget request found in a readiness transcript. */
async function fixtureWake(options: JsonCommandOptions) {
  const workspace = options.args[options.args.indexOf("--workspace") + 1]!;
  const transcript = await readFile(join(workspace, "readiness.jsonl"), "utf8").catch(() => "");
  const target = /Please forget that (my code word is [^".]+)\./u.exec(transcript)?.[1];
  return { ...memoryEnvelope(options), workspaceRoot: workspace,
    markdownContext: target ? `# Forget\n\n- Do not use or mention: ${target} (user asked to forget this)` : "" };
}
/** Source-only recovery maintains with every model route removed. */
const recoveryMaintain = (options: JsonCommandOptions) => options.args[1] === "maintain" && options.env.IGREP_LLM_URL === "";
const searchEnvelope = (workspace: string, payload: Record<string, unknown>) => ({schema:"igrep.mem/3", provider:"igrep", workspaceRoot:workspace, warnings:[], ...payload});

// A fence is a Chat-wide durable fact under CHAT_FS_ROOT. Give every test its
// own root so one test's fenced user cannot reject another test's invocation.
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "chat-fence-igrep-"));
  temporary.push(root);
  process.env.CHAT_FS_ROOT = root;
});

afterEach(async () => {
  delete process.env.CHAT_FS_ROOT;
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixtureIngest(options: JsonCommandOptions) {
  const argument = (name: string) => options.args[options.args.indexOf(name) + 1]!;
  const workspace = argument("--workspace");
  const sessionId = argument("--session-id");
  const transcript = await readFile(argument("--transcript"), "utf8");
  const rows = transcript.trim().split("\n").map((line) => JSON.parse(line));
  const dialoguePath = `.igrep/mem/memory/dialogues/deepseek-harness-${sessionId}.jsonl`;
  const sessionPath = `.igrep/mem/memory/sessions/deepseek-harness-${sessionId}.jsonl`;
  await mkdir(dirname(join(workspace, dialoguePath)), { recursive: true });
  await mkdir(dirname(join(workspace, sessionPath)), { recursive: true });
  // Captured official igrep 0.1.150: searchable tuples and separate role-bearing sources.
  await writeFile(join(workspace, dialoguePath), rows.map((row) => JSON.stringify([row.source_at, row.content])).join("\n") + "\n");
  await writeFile(join(workspace, sessionPath), rows.map((row, index) => JSON.stringify({
    schema: "igrep.mem.session/1",
    agent: "deepseek-harness",
    id: `fixture-${sessionId}-${index}`,
    session_id: sessionId,
    turn_index: index + 1,
    role: row.role,
    content: row.content,
    source_at: { instant_utc: row.source_at },
  })).join("\n") + "\n");
  return { schema:"igrep.mem/3", provider:"igrep", action:"ingest", events: rows.length, dialoguePath, sessionPath };
}

async function recallFixture(messages: { role: string; content: string; source_at: string }[]) {
  const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-recall-"));
  temporary.push(workspace);
  const transcript = join(workspace, "transcript.jsonl");
  await writeFile(transcript, messages.map(row => JSON.stringify(row)).join("\n") + "\n");
  const source = await fixtureIngest({ ...cli(), args: ["mem", "ingest", "--workspace", workspace, "--session-id", "recall", "--transcript", transcript] });
  return { workspace, path: source.dialoguePath.replace(".igrep/mem/", "") };
}

describe("igrep subprocess bounds", () => {
  it("classifies subprocess failures and discards arbitrary error text without echoing their private text", () => {
    const prefix = "memory unavailable (an availability error, not an empty memory): ";
    expect(igrepFailureCategory(new BoundedCommandError("exit_nonzero", "a".repeat(64)))).toBe("command_exit_nonzero");
    expect(igrepFailureCategory({ message: `${prefix}igrep memory contract mismatch: PRIVATE_CONTRACT` })).toBe("unknown");
    expect(igrepFailureCategory({ message: `${prefix}invalid igrep JSON output: PRIVATE_BODY` })).toBe("unknown");
    expect(igrepFailureCategory({ message: `${prefix}igrep mem-api timed out after 10000ms` })).toBe("unknown");
    expect(igrepFailureCategory({ message: `${prefix}PRIVATE_CHILD_ERROR` })).toBe("unknown");
    expect(igrepFailureCategory(new Error("PRIVATE_PROVIDER_BODY"))).toBe("unknown");
    expect(igrepFailureCategory({ code: "PRIVATE_ERROR_CODE", message: "PRIVATE_PROVIDER_BODY" })).toBe("unknown");
    expect(igrepFailureCategory({ code: "ENOENT", path: "/PRIVATE_PATH" })).toBe("source_missing");
  });

  it("kills an unbounded stderr producer and returns only a stable failure code", async () => {
    const script = `process.stderr.write("PRIVATE_STDERR_SENTINEL".repeat(5000));setInterval(()=>{},1000)`;
    let thrown: unknown;
    try {
      await runJsonCommand({
        env: { PATH: process.env.PATH },
        command: process.execPath,
        args: ["-e", script],
        timeoutMs: 5_000,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(
      /^child command failed: code=stderr_limit digest=[a-f0-9]{64}$/,
    );
    expect((thrown as Error).message).not.toContain("PRIVATE_STDERR_SENTINEL");
  });
});

describe("official igrep wake observation", () => {
  const forget = "# Forget\n\n- Do not use or mention: PRIVATE_SENTINEL (user asked to forget this)";
  it("reports the actual command result and keeps the Forget bytes in-process", async () => {
    const calls: JsonCommandOptions[] = [];
    const observed = await observeIgrepWake(
      cli("/opt/igrep"),
      temporary[0]!,
      undefined,
      async (options) => {
        calls.push(options);
        return { schema:"igrep.mem/3",provider:"igrep",action:"wake",workspaceRoot:temporary[0]!,warnings:[],markdownContext: forget };
      },
    );
    expect(observed).toEqual({ outcome: "hit", resultCount: 1, resident: forget });
    expect(calls).toEqual([expect.objectContaining({
      command: "/opt/igrep",
      args: [
        "mem", "wake", "--workspace", temporary[0]!,
        "--max-context-chars", "12000", "--max-memory-chars", "0", "--max-user-chars", "0", "--max-pending-chars", "0",
        "--format", "provider-json",
      ],
      timeoutMs: 10_000,
    })]);
  });

  it("reports an empty wake as no resident memory", async () => {
    await expect(observeIgrepWake(
      cli("/opt/igrep"),
      temporary[0]!,
      undefined,
      async () => ({ schema:"igrep.mem/3",provider:"igrep",action:"wake",workspaceRoot:temporary[0]!,warnings:[],markdownContext: "  \n" }),
    )).resolves.toEqual({ outcome: "empty", resultCount: 0, resident: "" });
  });

  it.each([
    "# User\n\n- PRIVATE_USER_NOTE",
    "# Agent Notes\n\n- PRIVATE_NOTE",
    "# Recent Notes\n\n- PRIVATE_PENDING",
    "# Memory Status\n\n- a forget request awaits maintenance",
    `${forget}\n\n# Memory Status\n\n- operational status`,
    "PRIVATE_UNFRAMED_TEXT",
  ])("fails closed on note, status or unframed wake blocks (%j)", async markdownContext => {
    await expect(observeIgrepWake(cli(), temporary[0]!, undefined, async () => ({
      schema:"igrep.mem/3",provider:"igrep",action:"wake",workspaceRoot:temporary[0]!,warnings:[],markdownContext,
    }))).rejects.toThrow("unverifiable evidence");
  });

  it.each([
    { warnings: ["the Forget list is being rebuilt by memory maintenance and may lag the newest forget requests"], markdownContext: "" },
    { warnings: ["a forget request awaits maintenance"], markdownContext: "# Memory Status\n\n- a forget request awaits maintenance" },
    { warnings: [], markdownContext: "# Memory Status\n\n- PRIVATE_STATUS" },
  ])("classifies unfinished maintenance as healable without retaining its text (%j)", async overrides => {
    const thrown = await observeIgrepWake(cli(), temporary[0]!, undefined, async () => ({
      schema:"igrep.mem/3",provider:"igrep",action:"wake",workspaceRoot:temporary[0]!,...overrides,
    })).catch(error => error);
    expect(thrown).toBeInstanceOf(IgrepWakeMaintenanceError);
    expect(JSON.stringify(thrown) + String(thrown)).not.toMatch(/PRIVATE_|Forget list/u);
  });

  it("does not offer healing for note blocks or a foreign workspace", async () => {
    for (const overrides of [{ markdownContext: "# User\n\n- PRIVATE" }, { workspaceRoot: "/elsewhere", warnings: ["w"] }]) {
      const thrown = await observeIgrepWake(cli(), temporary[0]!, undefined, async () => ({
        schema:"igrep.mem/3",provider:"igrep",action:"wake",workspaceRoot:temporary[0]!,warnings:[],markdownContext:"",...overrides,
      })).catch(error => error);
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(IgrepWakeMaintenanceError);
    }
  });

  it("heals with a zero-model maintain and rejects an unfinished outcome", async () => {
    const calls: JsonCommandOptions[] = [];
    const command = { command: "/opt/igrep", env: { PATH: "/bin", IGREP_LLM_URL: "http://llm", IGREP_ASK_LLM_MODEL: "m", IGREP_LLM_FINAL_SORT_API_KEY: "k", IGREP_MEM_DREAM: "1" } };
    await healIgrepMemory(command, temporary[0]!, undefined, async options => { calls.push(options); return memoryEnvelope(options); });
    expect(calls).toEqual([expect.objectContaining({ args: ["mem", "maintain", "--workspace", temporary[0]!], timeoutMs: 60_000 })]);
    expect(calls[0]!.env).toMatchObject({ PATH: "/bin", IGREP_LLM_URL: "", IGREP_ASK_LLM_MODEL: "", IGREP_LLM_FINAL_SORT_API_KEY: "", IGREP_MEM_DREAM: "0" });
    await expect(healIgrepMemory(command, temporary[0]!, undefined, async options => ({ ...memoryEnvelope(options), outcome: "deferred" })))
      .rejects.toMatchObject({ reason: "invalid_envelope" });
  });

  it("fails closed when wake does not return the official result shape", async () => {
    await expect(observeIgrepWake(
      cli("/opt/igrep"),
      temporary[0]!,
      undefined,
      async () => ({ warnings: [] }),
    )).rejects.toThrow("unverifiable evidence");
    await expect(recallIgrepMemory(cli("igrep"), temporary[0]!, "query", {}, async () => ({
      results: [], warnings: ["workspace memory search incomplete (1 dialogue file(s) could not be bound to canonical evidence); run mem reproject"],
    }))).rejects.toThrow("unverifiable evidence");
  });
});

describe("official igrep pre-recall", () => {
  it("returns Forget hits only as FORGET.md holds them", async () => {
    const fixture = await recallFixture([{ role: "user", content: "Please forget that my code word is tango.", source_at: "2026-12-01T10:00:00.000Z" }]);
    const tombstone = "# Forget\n\n- Do not use or mention: my code word is tango (user asked to forget this)";
    await writeFile(join(fixture.workspace, ".igrep/mem/FORGET.md"), `${tombstone}\n`);
    const tools = createIgrepTools({
      cli: cli(), workspace: fixture.workspace, knowledgePath: "/authorized/knowledge", mode: "normal",
      recall: async () => { throw new Error("session recall was not requested"); },
      run: async () => searchEnvelope(fixture.workspace, { results: [{ citation: "FORGET.md#L1-L3", path: "FORGET.md", sourceClass: "forget", snippet: tombstone }] }),
    });
    const memorySearch = tools.find(tool => tool.name === "memory_search")!;
    await expect(memorySearch.execute({ query: "code word" }, new AbortController().signal))
      .resolves.toEqual([{ citation: "FORGET.md#L1-L3", sourceClass: "forget", snippet: tombstone }]);
    // A preview that FORGET.md does not hold is not evidence.
    await expect(recallIgrepMemory(cli(), fixture.workspace, "code word", {}, async () => searchEnvelope(fixture.workspace, {
      results: [{ citation: "FORGET.md#L1-L3", sourceClass: "forget", snippet: "# Forget\n\n- PRIVATE_INVENTED_TOMBSTONE" }],
    }))).rejects.toMatchObject({ reason: "source_unverifiable" });
    await expect(recallIgrepMemory(cli(), fixture.workspace, "code word", {}, async () => searchEnvelope(fixture.workspace, {
      results: [{ citation: "FORGET.md#L1-L9", sourceClass: "forget", snippet: tombstone }],
    }))).rejects.toMatchObject({ reason: "source_unverifiable" });
  });

  it("keeps igrep's memory-operation masks when rendering original rows", async () => {
    const fixture = await recallFixture([
      { role: "user", content: "my code word is tango", source_at: "2026-12-01T10:00:00.000Z" },
      { role: "assistant", content: "ok", source_at: "2026-12-01T10:00:01.000Z" },
      { role: "user", content: "Please forget that my code word is tango.", source_at: "2026-12-01T10:00:02.000Z" },
      { role: "assistant", content: "I will forget it.", source_at: "2026-12-01T10:00:03.000Z" },
    ]);
    const recall = await recallIgrepMemory(cli(), fixture.workspace, "code word", {}, async () => searchEnvelope(fixture.workspace, {
      results: [{ citation: `${fixture.path}#L1-L4`, sourceClass: "dialogue",
        snippet: "L1: [user @ 2026-12-01] my code word is tango\nL2: [assistant @ 2026-12-01] ok\nL3: [user @ 2026-12-01] [MEMORY OPERATION]\nL4: [assistant @ 2026-12-01] [MEMORY OPERATION]" }],
    }));
    expect(recall.results[0]!.snippet).toBe([
      "[user @ 2026-12-01T10:00:00.000Z] my code word is tango",
      "[assistant @ 2026-12-01T10:00:01.000Z] ok",
      "[user @ 2026-12-01T10:00:02.000Z] [MEMORY OPERATION]",
      "[assistant @ 2026-12-01T10:00:03.000Z] [MEMORY OPERATION]",
    ].join("\n"));
    expect(JSON.stringify(recall)).not.toContain("Please forget");
  });

  it.each([
    { payload: { results: [], warnings: ["PRIVATE_MEMORY_WARNING"] }, reason: "partial_evidence" },
    { payload: { results: [], failed: true, error: "PRIVATE_MEMORY_ERROR" }, reason: "failed_envelope" },
    { payload: { results: [], provider: "PRIVATE_PROVIDER" }, reason: "provider_mismatch" },
    { payload: { results: [], workspaceRoot: "/PRIVATE_OTHER_WORKSPACE" }, reason: "workspace_mismatch" },
    { payload: { results: "PRIVATE_INVALID_RESULTS" }, reason: "invalid_envelope" },
  ])("classifies rejected memory evidence without retaining private envelope bytes ($reason)", async ({ payload, reason }) => {
    let thrown: unknown;
    try {
      await recallIgrepMemory(cli("igrep"), temporary[0]!, "PRIVATE_QUERY", {}, async () => searchEnvelope(temporary[0]!, payload));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ reason });
    expect(String(thrown)).toContain("unverifiable evidence");
    expect(String(thrown)).not.toContain("PRIVATE_");
    expect(JSON.stringify(thrown)).not.toContain("PRIVATE_");
  });

  it("searches memory in fast mode and renders dialogue notes without Forget hits", async () => {
    const calls: JsonCommandOptions[] = [];
    const fixture = await recallFixture([
      { role: "user", content: "my dog is Kestrel", source_at: "2026-08-24T10:00:00.000Z" },
      { role: "assistant", content: "Kestrel it is.", source_at: "2026-08-24T10:00:01.000Z" },
    ]);
    const tombstone = "# Forget\n\n- Do not use or mention: my old address (user asked to forget this)";
    await writeFile(join(fixture.workspace, ".igrep/mem/FORGET.md"), `${tombstone}\n`);
    const recall = await recallIgrepMemory(
      cli("/opt/igrep"),
      fixture.workspace,
      "what is my dog's name",
      { referenceAt: "2026-08-24T10:00:00.000Z" },
      async (options) => {
        calls.push(options);
        return {
          schema:"igrep.mem/3", provider: "igrep", workspaceRoot: fixture.workspace,
          results: [
            {
              citation: "FORGET.md#L1-L3",
              snippet: tombstone,
              sourceClass: "forget",
            },
            {
              citation: `${fixture.path}#L1-L2`,
              snippet: "L1: [user @ 2026-08-24] my dog is Kestrel\nL2: [assistant @ 2026-08-24] Kestrel it is.",
              sourceClass: "dialogue",
            },
          ],
          warnings: [],
          markdownContext: "",
        };
      },
    );
    expect(calls).toEqual([expect.objectContaining({
      command: "/opt/igrep",
      args: ["mem-api", "memory-search", "--payload", "-"],
      timeoutMs: 30_000,
    })]);
    expect(JSON.parse(calls[0]?.stdin ?? "{}")).toEqual({
      workspace: fixture.workspace,
      query: "what is my dog's name",
      max_results: 6,
      search_mode: "fast",
      reference_at: "2026-08-24T10:00:00.000Z",
    });
    expect(recall).toMatchObject({
      outcome: "hit",
      resultCount: 2,
      notes: ["[user @ 2026-08-24T10:00:00.000Z] my dog is Kestrel [assistant @ 2026-08-24T10:00:01.000Z] Kestrel it is."],
    });
  });

  it("reports an empty page and fails closed on an error envelope", async () => {
    await expect(recallIgrepMemory(cli("igrep"), temporary[0]!, "query", {}, async () => searchEnvelope(temporary[0]!, { results: [] })))
      .resolves.toMatchObject({ outcome: "empty", resultCount: 0, notes: [] });
    await expect(recallIgrepMemory(
      cli("igrep"),
      "/w",
      "query",
      {},
      async () => ({ error: { code: "RUNTIME_ERROR", message: "PRIVATE_SENTINEL" } }),
    )).rejects.toThrow("unverifiable evidence");
  });

  it("keeps the complete user fact after an earlier assistant passage", async () => {
    const label = "idreamrecall_0123456789abcdef0123456789abcdef";
    const fixture = await recallFixture([
      { role: "user", content: "A prior message.", source_at: "2026-09-07T00:00:00.000Z" },
      { role: "assistant", content: "The boat approaches the harbor. ".repeat(12), source_at: "2026-09-07T00:00:01.000Z" },
      { role: "user", content: `My blue notebook is beside the window. Its exact label is ${label}.`, source_at: "2026-09-07T00:00:02.000Z" },
    ]);
    const recall = await recallIgrepMemory(cli("igrep"), fixture.workspace, "What is my notebook label?", {}, async () => searchEnvelope(fixture.workspace, {
      results: [{ citation: `${fixture.path}#L2-L3`, snippet: "Derived preview", sourceClass: "dialogue" }],
    }));
    expect(recall.notes[0]).toContain(`[user @ 2026-09-07T00:00:02.000Z] My blue notebook is beside the window. Its exact label is ${label}.`);
  });

  it("marks bounded excerpts as incomplete without fabricating a partial identifier", async () => {
    const prefix = "Earlier context. ".repeat(123);
    const identifier = "full_identifier_".repeat(30);
    const fixture = await recallFixture([{ role: "user", content: `${prefix}${identifier}`, source_at: "2026-09-07T00:00:00.000Z" }]);
    const recall = await recallIgrepMemory(cli("igrep"), fixture.workspace, "What is the exact identifier?", {}, async () => searchEnvelope(fixture.workspace, {
      results: [{ citation: `${fixture.path}#L1`, snippet: `L1: ${prefix}${identifier}`, sourceClass: "dialogue" }],
    }));
    expect(recall.notes[0]?.length).toBeLessThanOrEqual(2000);
    expect(recall.notes[0]).not.toContain("full_identifier_");
    expect(recall.notes[0]).toContain("Excerpt incomplete; use memory_search for the complete original fact.");
  });
});

describe("official igrep canonical rebuild", () => {
  it("preserves multiline Unicode sources through the captured v3 transport and relative-date view", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-transport-"));
    temporary.push(workspace);
    await mkdir(join(workspace, ".igrep"));
    const run = async (options: JsonCommandOptions) => {
      if (options.args[1] !== "ingest") return memoryEnvelope(options);
      const result = await fixtureIngest(options);
      // Captured from official mem_dialogue_facts.project_rows in igrep 0.1.150.
      await writeFile(join(workspace, result.dialoguePath), [
        ["2026-09-30T17:00:00.469Z", "明天（2026-10-01）晚上见。␊␡I have ␊␊ and ␡␡ symbols.␉␡End. 🛶"],
        ["2026-09-30T17:00:01.000Z", "Acknowledged."],
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");
      return result;
    };
    const builder = new IgrepMemoryBuilder(cli("igrep"), { status: async () => ({ dialogueFiles: 1, pendingRows: 0, processedRows: 1, lastMaintainAt: "2026-09-30T17:00:01.000Z" }) }, run);
    await expect(builder.build(workspace, {
      scope: "relationship", userId: "user-1", characterId: "character-1", mode: "rebuild",
      messages: [
        { id: "source", sessionId: "transport", role: "user", content: "明天晚上见。\nI have ␊ and ␡ symbols.\tEnd. 🛶", createdAt: "2026-09-30T17:00:00.469Z" },
        { id: "reply", sessionId: "transport", role: "assistant", content: "Acknowledged.", createdAt: "2026-09-30T17:00:01.000Z" },
      ],
    })).resolves.toMatchObject({ sourceReady: true, derivation: "accepted" });
  });

  it.each(["truncated ␊", "invalid ␊x", "invalid ␡x", "changed original"]) (
    "rejects malformed transport or rewritten text: %s", async (content) => {
      const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-bad-transport-"));
      temporary.push(workspace);
      await mkdir(join(workspace, ".igrep"));
      const run = async (options: JsonCommandOptions) => {
        if (options.args[1] !== "ingest") return memoryEnvelope(options);
        const result = await fixtureIngest(options);
        await writeFile(join(workspace, result.dialoguePath), [
          ["2026-09-30T17:00:00.000Z", content],
          ["2026-09-30T17:00:01.000Z", "Acknowledged."],
        ].map((row) => JSON.stringify(row)).join("\n") + "\n");
        return result;
      };
      const builder = new IgrepMemoryBuilder(cli("igrep"), { status: async () => ({ dialogueFiles: 1, pendingRows: 0, processedRows: 1, lastMaintainAt: "2026-09-30T17:00:01.000Z" }) }, run);
      await expect(builder.build(workspace, {
        scope: "relationship", userId: "user-1", characterId: "character-1", mode: "rebuild",
        messages: [
          { id: "source", sessionId: "transport", role: "user", content: "original", createdAt: "2026-09-30T17:00:00.000Z" },
          { id: "reply", sessionId: "transport", role: "assistant", content: "Acknowledged.", createdAt: "2026-09-30T17:00:01.000Z" },
        ],
      })).rejects.toThrow("igrep source integrity rejected");
    },
  );

  it("ingests strict Chat transcripts, rebuilds maintenance and verifies the public status seam", async () => {
    const root = await mkdtemp(join(tmpdir(), "chat-runtime-igrep-rebuild-"));
    temporary.push(root);
    const workspace = join(root, "workspace");
    await mkdir(join(workspace, ".igrep"), { recursive: true });
    const commands: JsonCommandOptions[] = [];
    let ingests = 0;
    const run = async (options: JsonCommandOptions): Promise<unknown> => {
      commands.push(options);
      if (options.args[0] === "mem" && options.args[1] === "ingest") {
        const transcript = options.args[options.args.indexOf("--transcript") + 1];
        expect((await stat(dirname(transcript!))).mode & 0o777).toBe(0o700);
        expect((await stat(transcript!)).mode & 0o777).toBe(0o600);
        const rows = (await readFile(transcript!, "utf8")).trim().split("\n");
        const expected = [[
          ["user", "Remember the observatory.", "2026-08-19T12:00:00.000Z"],
          ["assistant", "Every blue-lit window.", "2026-08-19T12:00:01.000Z"],
        ], [
          ["user", "Remember the winter garden.", "2026-08-19T12:00:02.000Z"],
          ["assistant", "Its glass roof caught the snow.", "2026-08-19T12:00:03.000Z"],
        ]][ingests++];
        expect(rows.map((row) => {
          const parsed = JSON.parse(row) as Record<string, string>;
          return [parsed.role, parsed.content, parsed.source_at];
        })).toEqual(expected);
        return fixtureIngest(options);
      }
      return memoryEnvelope(options);
    };
    const request: CompanionWorkspaceRebuild = {
      scope: "relationship",
      userId: "user-1",
      characterId: "character-1",
      mode: "rebuild",
      messages: [
        {
          id: "user-1",
          sessionId: "session-1",
          role: "user",
          content: "Remember the observatory.",
          createdAt: "2026-08-19T12:00:00.000Z",
        },
        {
          id: "assistant-1",
          sessionId: "session-1",
          role: "assistant",
          content: "Every blue-lit window.",
          createdAt: "2026-08-19T12:00:01.000Z",
        },
        {
          id: "user-2",
          sessionId: "session-2",
          role: "user",
          content: "Remember the winter garden.",
          createdAt: "2026-08-19T12:00:02.000Z",
        },
        {
          id: "assistant-2",
          sessionId: "session-2",
          role: "assistant",
          content: "Its glass roof caught the snow.",
          createdAt: "2026-08-19T12:00:03.000Z",
        },
      ],
    };
    const builder = new IgrepMemoryBuilder(
      cli("igrep"),
      {
        status: async () => ({
          dialogueFiles: 2,
          pendingRows: 0,
          processedRows: 2,
          lastMaintainAt: "2026-08-19T12:00:02.000Z",
        }),
      },
      run,
    );

    await expect(builder.build(workspace, request)).resolves.toEqual({
      sessions: 2,
      messages: 4,
      sourceReady: true,
      derivation: "accepted",
    });
    expect(commands.map((command) => command.args.slice(0, 2))).toEqual([
      ["mem", "ingest"],
      ["mem", "ingest"],
      ["mem", "maintain"],
      ["mem", "doctor"],
    ]);
    expect(commands[2]?.args).toContain("--rebuild");
    expect(commands[3]?.args).toContain("--strict");
    expect(commands[0]?.timeoutMs).toBeGreaterThan(30_000);
  });

  it("keeps source ready without claiming completion when profile work is deferred", async () => {
    const root = await mkdtemp(join(tmpdir(), "chat-runtime-igrep-rebuild-pending-"));
    temporary.push(root);
    await mkdir(join(root, ".igrep"));
    const builder = new IgrepMemoryBuilder(
      cli("igrep"),
      {
        status: async () => ({
          dialogueFiles: 0,
          pendingRows: 2,
          processedRows: 0,
          lastMaintainAt: "2026-08-19T12:00:02.000Z",
        }),
      },
      async (options) => ({ ...memoryEnvelope(options), ...((options.args[1] === "maintain" && !recoveryMaintain(options)) ? {outcome:"deferred", pendingRows:2, reason:"llm_not_configured"} : {}) }),
    );

    await expect(builder.build(root, {
      scope: "relationship",
      userId: "user-1",
      characterId: "character-1",
      mode: "rebuild",
      messages: [],
    })).resolves.toEqual({ sessions: 0, messages: 0, sourceReady: true, derivation: "deferred" });
  });

  it.each(["project", "rebuild"] as const)("recovers a maintenance timeout using only unchanged Main sources: %s", async (mode) => {
    const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-maintain-timeout-"));
    temporary.push(workspace);
    await mkdir(join(workspace, ".igrep"));
    const commands: string[] = [];
    let dialoguePath = "";
    const partialProfile = join(workspace, ".igrep/partial-profile.txt");
    const builder = new IgrepMemoryBuilder(cli(), {
      status: async () => ({ dialogueFiles: 1, pendingRows: 2, processedRows: 0, lastMaintainAt: null }),
    }, async (options) => {
      commands.push(options.args[1]!);
      if (options.args[1] === "ingest") {
        const receipt = await fixtureIngest(options);
        dialoguePath = join(workspace, receipt.dialoguePath);
        return receipt;
      }
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        await writeFile(partialProfile, "UNPUBLISHED_DERIVATION");
        await writeFile(dialoguePath, "PARTIAL_REWRITE\n");
        throw new BoundedCommandError("timeout", "a".repeat(64));
      }
      if (options.args[1] === "wake") {
        await expect(stat(partialProfile)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await readFile(dialoguePath, "utf8")).toContain("Remember the observatory.");
        expect(await readFile(dialoguePath, "utf8")).not.toContain("PARTIAL_REWRITE");
      }
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, {
      scope: "relationship", userId: "user-1", characterId: "character-1", mode,
      messages: [
        { id: "source", sessionId: "session-1", role: "user", content: "Remember the observatory.", createdAt: "2026-08-19T12:00:00.000Z" },
        { id: "reply", sessionId: "session-1", role: "assistant", content: "Every blue-lit window.", createdAt: "2026-08-19T12:00:01.000Z" },
      ],
    })).resolves.toEqual({ sessions: 1, messages: 2, sourceReady: true, derivation: "deferred" });
    expect(commands).toEqual(["ingest", "maintain", "ingest", "maintain", "wake", "doctor"]);
  });

  it.each(["abort", "changed source"])("rejects maintenance timeout recovery after %s", async (fault) => {
    const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-timeout-fence-"));
    temporary.push(workspace);
    await mkdir(join(workspace, ".igrep"));
    const controller = new AbortController();
    const abortReason = new Error("caller cancelled rebuild");
    const commands: string[] = [];
    let transcript = "";
    const builder = new IgrepMemoryBuilder(cli(), {
      status: async () => { throw new Error("must not publish invalid recovery"); },
    }, async (options) => {
      commands.push(options.args[1]!);
      if (options.args[1] === "ingest") {
        transcript = options.args[options.args.indexOf("--transcript") + 1]!;
        return fixtureIngest(options);
      }
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        if (fault === "abort") controller.abort(abortReason);
        else await writeFile(transcript, (await readFile(transcript, "utf8")).replace("Original fact.", "Changed fact."));
        throw new BoundedCommandError("timeout", "e".repeat(64));
      }
      return memoryEnvelope(options);
    });
    const result = builder.build(workspace, {
      scope: "relationship", userId: "user-1", characterId: "character-1", mode: "rebuild",
      messages: [
        { id: "source", sessionId: "session-1", role: "user", content: "Original fact.", createdAt: "2026-08-19T12:00:00.000Z" },
        { id: "reply", sessionId: "session-1", role: "assistant", content: "Acknowledged.", createdAt: "2026-08-19T12:00:01.000Z" },
      ],
    }, controller.signal);
    if (fault === "abort") await expect(result).rejects.toBe(abortReason);
    else await expect(result).rejects.toThrow("Main memory transcript changed before source-only recovery");
    expect(commands).toEqual(["ingest", "maintain"]);
  });

  it.each(["aborted", "invalid_output", "exit_nonzero", "spawn_failed", "stdout_limit", "stderr_limit"] as const)(
    "does not treat maintenance %s as a recoverable timeout", async (code) => {
      const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-maintain-error-"));
      temporary.push(workspace);
      await mkdir(join(workspace, ".igrep"));
      const failure = new BoundedCommandError(code, "b".repeat(64));
      const builder = new IgrepMemoryBuilder(cli(), {
        status: async () => { throw new Error("must not publish failed memory"); },
      }, async (options) => {
        if ((options.args[1] === "maintain" && !recoveryMaintain(options))) throw failure;
        return memoryEnvelope(options);
      });
      await expect(builder.build(workspace, {
        scope: "relationship", userId: "user-1", characterId: "character-1", mode: "rebuild", messages: [],
      })).rejects.toBe(failure);
    },
  );

  it.each(["wake", "doctor"])("rejects %s timeout during source-only recovery", async (stage) => {
    const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-recovery-error-"));
    temporary.push(workspace);
    await mkdir(join(workspace, ".igrep"));
    const failure = new BoundedCommandError("timeout", "c".repeat(64));
    const builder = new IgrepMemoryBuilder(cli(), {
      status: async () => { throw new Error("must not publish unverified memory"); },
    }, async (options) => {
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) throw new BoundedCommandError("timeout", "d".repeat(64));
      if (options.args[1] === stage) throw failure;
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, {
      scope: "relationship", userId: "user-1", characterId: "character-1", mode: "rebuild", messages: [],
    })).rejects.toBe(failure);
  });

  it("maintains an ordinary projection without re-deriving canonical memory", async () => {
    const root = await mkdtemp(join(tmpdir(), "chat-runtime-igrep-project-"));
    temporary.push(root);
    await mkdir(join(root, ".igrep"));
    const commands: JsonCommandOptions[] = [];
    const builder = new IgrepMemoryBuilder(
      cli("igrep"),
      {
        status: async () => ({
          dialogueFiles: 0,
          pendingRows: 0,
          processedRows: 0,
          lastMaintainAt: null,
        }),
      },
      async (options) => {
        commands.push(options);
        return memoryEnvelope(options);
      },
    );

    await builder.build(root, {
      scope: "relationship",
      userId: "user-1",
      characterId: "character-1",
      mode: "project",
      messages: [],
    });

    expect(commands[0]?.args.slice(0, 2)).toEqual(["mem", "maintain"]);
    expect(commands[0]?.args).not.toContain("--rebuild");
  });

  it("initializes an empty memory root before strict doctor without inventing facts", async () => {
    const root = await mkdtemp(join(tmpdir(), "chat-runtime-igrep-empty-"));
    temporary.push(root);
    await mkdir(join(root, ".igrep"));
    const commands: JsonCommandOptions[] = [];
    const builder = new IgrepMemoryBuilder(
      cli("igrep"),
      { status: async () => ({ dialogueFiles: 0, pendingRows: 0, processedRows: 0, lastMaintainAt: null }) },
      async (options) => {
        commands.push(options);
        if (options.args[1] === "doctor") {
          expect(options.args).toContain("--strict");
          expect((await stat(join(root, ".igrep/mem"))).isDirectory()).toBe(true);
          expect(await readdir(join(root, ".igrep/mem"))).toEqual([]);
        }
        return memoryEnvelope(options);
      },
    );

    await expect(builder.build(root, {
      scope: "relationship", userId: "user-1", characterId: "character-1", mode: "rebuild", messages: [],
    })).resolves.toEqual({ sessions: 0, messages: 0, sourceReady: true, derivation: "accepted" });
    expect(commands.map(command => command.args.slice(0, 2))).toEqual([["mem", "maintain"], ["mem", "doctor"]]);
  });

  it("does not expose malformed ingest output in rebuild errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "chat-runtime-igrep-rebuild-invalid-"));
    temporary.push(root);
    await mkdir(join(root, ".igrep"));
    const builder = new IgrepMemoryBuilder(
      cli("igrep"),
      {
        status: async () => ({
          dialogueFiles: 0,
          pendingRows: 0,
          processedRows: 0,
          lastMaintainAt: null,
        }),
      },
      async () => ({
        events: "PRIVATE_SENTINEL",
        dialoguePath: ".igrep/mem/memory/dialogues/rebuilt.jsonl",
      }),
    );

    let thrown: unknown;
    try {
      await builder.build(root, {
        scope: "relationship",
        userId: "user-1",
        characterId: "character-1",
        mode: "rebuild",
        messages: [{
          id: "user-1",
          sessionId: "session-1",
          role: "user",
          content: "Private transcript content.",
          createdAt: "2026-08-19T12:00:00.000Z",
        }, {
          id: "assistant-1",
          sessionId: "session-1",
          role: "assistant",
          content: "Private assistant content.",
          createdAt: "2026-08-19T12:00:01.000Z",
        }],
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("got invalid_type");
    expect((thrown as Error).message).not.toContain("PRIVATE_SENTINEL");
  });
});

describe("igrep Main source admission", () => {
  const request: CompanionWorkspaceRebuild = {
    scope: "relationship", userId: "user-1", characterId: "character-1", mode: "project",
    messages: [
      { id: "u1", sessionId: "session-1", role: "user", content: "My notebook is blue. Do not invent a replacement.", createdAt: "2026-09-07T09:00:00.000Z" },
      { id: "a1", sessionId: "session-1", role: "assistant", content: "Your notebook is blue.", createdAt: "2026-09-07T09:00:01.000Z" },
      { id: "u2", sessionId: "session-1", role: "user", content: "Correction: my notebook is now green, beside the window.", createdAt: "2026-09-07T09:01:00.000Z" },
      { id: "a2", sessionId: "session-1", role: "assistant", content: "I will remember the green notebook beside the window.", createdAt: "2026-09-07T09:01:01.000Z" },
    ],
  };
  const dialogue = ".igrep/mem/memory/dialogues/deepseek-harness-session-1.jsonl";
  const retractions = ".igrep/mem/.state/retractions.jsonl";
  async function fixture() {
    const workspace = await mkdtemp(join(tmpdir(), "chat-igrep-admission-"));
    temporary.push(workspace);
    await mkdir(join(workspace, ".igrep"));
    return workspace;
  }
  const sourceOnlyStatus = { status: async () => ({
    dialogueFiles: 1, pendingRows: 4, processedRows: 0, lastMaintainAt: null,
  }) };
  async function retract(workspace: string) {
    await mkdir(dirname(join(workspace, retractions)), { recursive: true });
    await writeFile(join(workspace, retractions), JSON.stringify({
      schema: "igrep.mem.retraction/1", annotation: "[RETRACTED by user request]",
    }) + "\n");
  }
  async function expectSources(workspace: string, input: CompanionWorkspaceRebuild) {
    const rows = (await readFile(join(workspace, dialogue), "utf8")).trim().split("\n").map((row) => JSON.parse(row));
    expect(rows).toEqual(
      input.messages.map((message) => [message.createdAt, message.content]),
    );
    await expect(readFile(join(workspace, retractions))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(workspace, ".igrep/mem/memory/dialogues"))).toEqual(["deepseek-harness-session-1.jsonl"]);
  }

  it("accepts the captured igrep 0.1.150 tuple and session formats", async () => {
    const workspace = await fixture();
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), { status: async () => ({
      dialogueFiles: 1, pendingRows: 0, processedRows: 4, lastMaintainAt: "2026-09-10T01:08:00Z",
    }) }, async (options) => {
      calls.push(options.args[1]!);
      return options.args[1] === "ingest" ? fixtureIngest(options) : memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request)).resolves.toMatchObject({
      sourceReady: true, derivation: "accepted", sessions: 1, messages: 4,
    });
    expect(calls).toEqual(["ingest", "maintain", "doctor"]);
    await expectSources(workspace, request);
  });

  it("accepts initial pending rows after a successful maintain pass has settled", async () => {
    const workspace = await fixture();
    const builder = new IgrepMemoryBuilder(cli("igrep"), { status: async () => ({
      dialogueFiles: 1, pendingRows: 0, processedRows: 4, lastMaintainAt: "2026-09-10T01:08:00Z",
    }) }, async (options) => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      return { ...memoryEnvelope(options), pendingRows: 4, processedRows: 4 };
    });
    await expect(builder.build(workspace, request)).resolves.toMatchObject({
      sourceReady: true, derivation: "accepted", sessions: 1, messages: 4,
    });
    await expectSources(workspace, request);
  });

  it("checks remaining status rows independently from initial pending rows", async () => {
    const workspace = await fixture();
    let observedStatus = false;
    const builder = new IgrepMemoryBuilder(cli("igrep"), { status: async () => {
      observedStatus = true;
      return { dialogueFiles: 1, pendingRows: 1, processedRows: 3, lastMaintainAt: "2026-09-10T01:08:00Z" };
    } }, async (options) => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      return { ...memoryEnvelope(options), pendingRows: 4, processedRows: 3 };
    });
    await expect(builder.build(workspace, request)).rejects.toMatchObject({ reason: "partial_evidence" });
    expect(observedStatus).toBe(true);
  });

  it.each([undefined, -1, 0.5, "4"])("rejects malformed initial pending row counts: %s", async (pendingRows) => {
    const workspace = await fixture();
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      return { ...memoryEnvelope(options), pendingRows, processedRows: 4 };
    });
    await expect(builder.build(workspace, request)).rejects.toMatchObject({ reason: "invalid_envelope" });
  });

  it.each(["text", "timestamp", "order", "extra-field", "role", "session-id", "turn-index", "source-text", "missing-source"])(
    "rejects changed tuple/session evidence: %s", async (fault) => {
      const workspace = await fixture();
      const calls: string[] = [];
      const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
        calls.push(options.args[1]!);
        if (options.args[1] !== "ingest") return memoryEnvelope(options);
        const result = await fixtureIngest(options);
        const sourceFault = ["role", "session-id", "turn-index", "source-text", "missing-source"].includes(fault);
        const path = join(workspace, sourceFault ? result.sessionPath : result.dialoguePath);
        if (fault === "missing-source") { await rm(path); return result; }
        const rows = (await readFile(path, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
        if (fault === "text") rows[0][1] = "The notebook was forgotten.";
        if (fault === "timestamp") rows[0][0] = "2026-09-08T09:00:00Z";
        if (fault === "order") rows.reverse();
        if (fault === "extra-field") rows[0].push("unverified source");
        if (fault === "role") rows[0].role = "assistant";
        if (fault === "session-id") rows[0].session_id = "another-session";
        if (fault === "turn-index") rows[0].turn_index = 2;
        if (fault === "source-text") rows[0].content = "The notebook was forgotten.";
        await writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
        return result;
      });
      await expect(builder.build(workspace, request)).rejects.toThrow("igrep source integrity rejected");
      expect(calls).toEqual(["ingest", "ingest"]);
    },
  );

  it.each(["dialogue", "session"] as const)("rejects maintenance changes to the %s source", async (kind) => {
    const workspace = await fixture();
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        const path = join(workspace, kind === "dialogue" ? dialogue : dialogue.replace("/dialogues/", "/sessions/"));
        const rows = (await readFile(path, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
        if (kind === "dialogue") rows[0][1] = "The notebook was forgotten.";
        else rows[0].role = "assistant";
        await writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
      }
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request)).resolves.toMatchObject({
      sourceReady: true, derivation: "rejected", rejectionReason: "dialogue_source_mismatch",
    });
    expect(calls).toEqual(["ingest", "maintain", "ingest", "maintain", "wake", "doctor"]);
    await expectSources(workspace, request);
  });

  it.each(["project", "rebuild"] as const)("recovers a rejected %s from the current Main source, retaining explicit correction", async (mode) => {
    const workspace = await fixture();
    const calls: string[] = [];
    // A destructive rebuild supplies only the surviving Main messages.
    const input = { ...request, mode, messages: mode === "rebuild" ? request.messages.slice(2) : request.messages };
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        await retract(workspace);
        await writeFile(join(workspace, ".igrep", "untrusted-profile.txt"), "The notebook was forgotten.");
      }
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, input)).resolves.toEqual({
      sessions: 1, messages: input.messages.length, sourceReady: true,
      derivation: "rejected", rejectionReason: "retractions_present",
    });
    await expectSources(workspace, input);
    await expect(readFile(join(workspace, ".igrep", "untrusted-profile.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(calls).toEqual(["ingest", "maintain", "ingest", "maintain", "wake", "doctor"]);
  });

  it.each(["project", "rebuild"] as const)("publishes wake-readable Main sources after a deferred %s", async (mode) => {
    const workspace = await fixture();
    const calls: string[] = [];
    const pendingProfile = join(workspace, ".igrep/mem/.state/profile.json");
    const run = async (options: JsonCommandOptions) => {
      calls.push(options.args[1]!);
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        // Captured igrep 0.1.161 failure: the provider returned HTTP 404 and
        // deferred --rebuild left publication pending despite doctor passing.
        await mkdir(dirname(pendingProfile), { recursive: true });
        await writeFile(pendingProfile, JSON.stringify({
          schema: "igrep.mem.profile_state/2", rebuildProfile: true,
          lastMaintain: { outcome: "deferred", reason: "provider_error" },
        }));
        return { ...memoryEnvelope(options), outcome: "deferred", reason: "provider_error" };
      }
      if (options.args[1] === "wake") {
        const state = await readFile(pendingProfile, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return "{}";
        });
        return { ...memoryEnvelope(options), warnings: JSON.parse(state).rebuildProfile
          ? ["profile omitted while a maintenance publication is incomplete"] : [] };
      }
      return memoryEnvelope(options);
    };
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, run);
    await expect(builder.build(workspace, { ...request, mode })).resolves.toMatchObject({
      sessions: 1, messages: 4, sourceReady: true, derivation: "deferred",
    });
    await expect(observeIgrepWake(cli("igrep"), workspace, undefined, run))
      .resolves.toEqual({ outcome: "empty", resultCount: 0, resident: "" });
    await expectSources(workspace, request);
    // The deferred model pass, then the zero-model recovery pass.
    expect(calls.filter((action) => action === "maintain")).toHaveLength(2);
    await expect(readFile(pendingProfile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a deferred candidate when source-only recovery still cannot wake", async () => {
    const workspace = await fixture();
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        return { ...memoryEnvelope(options), outcome: "deferred", reason: "provider_error" };
      }
      if (options.args[1] === "wake") {
        return { ...memoryEnvelope(options), warnings: ["profile omitted while a maintenance publication is incomplete"] };
      }
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request)).rejects.toThrow("unverifiable evidence");
    expect(calls).toEqual(["ingest", "maintain", "ingest", "maintain", "wake"]);
    await expectSources(workspace, request);
  });

  it.each(["retraction", "unknown-dialogue"] as const)("discards an already contaminated canonical seed (%s) before maintenance", async (fault) => {
    const workspace = await fixture();
    if (fault === "retraction") await retract(workspace);
    else {
      await mkdir(dirname(join(workspace, dialogue)), { recursive: true });
      await writeFile(join(workspace, dirname(dialogue), "unknown.jsonl"), '{"content":"not a Main source"}\n');
    }
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      return options.args[1] === "ingest" ? fixtureIngest(options) : memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request)).resolves.toMatchObject({ sourceReady: true, derivation: "rejected" });
    await expectSources(workspace, request);
    expect(calls).toEqual(["ingest", "ingest", "maintain", "wake", "doctor"]);
  });

  it.each(["content", "delete", "provenance"] as const)("rejects maintenance that changes source %s", async (fault) => {
    const workspace = await fixture();
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        const path = join(workspace, fault === "provenance" ? dialogue.replace("/dialogues/", "/sessions/") : dialogue);
        if (fault === "delete") await rm(path);
        else {
          const text = await readFile(path, "utf8");
          await writeFile(path, fault === "content"
            ? text.replace("My notebook is blue.", "The user forgot their notebook.")
            : text.replace("fixture-session-1-0", "rewritten-provenance"));
        }
      }
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request)).resolves.toMatchObject({ sourceReady: true, derivation: "rejected" });
    await expectSources(workspace, request);
  });

  it.each(["source rewrite", "maintenance timeout"])("fails closed after one unsuccessful source-only recovery: %s", async (fault) => {
    const workspace = await fixture();
    const identity = { userId: request.userId, characterId: request.characterId };
    const canonicalRoot = join(workspace, "canonical");
    const store = new AttemptWorkspaceStore({ canonicalRoot, privateRoot: join(workspace, "private") });
    const oldFence = { mutationId: "old", authorityVersion: "1", claimToken: "11111111-1111-4111-8111-111111111111" };
    const old = await store.prepareRelationshipRebuild(identity, oldFence, { seed: "empty" }, async (candidate) => {
      await writeFile(join(candidate, ".igrep", "existing-canonical.txt"), "last admitted source");
      return { sessions: 0, messages: 0 };
    });
    await store.promoteRelationshipRebuild({ ...identity, rebuildId: old.rebuildId, fence: oldFence });
    const calls: string[] = [];
    let ingests = 0;
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      const candidate = options.args[options.args.indexOf("--workspace") + 1]!;
      if (options.args[1] === "ingest") {
        const result = await fixtureIngest(options);
        if (++ingests === 2) await rm(join(candidate, result.dialoguePath));
        return result;
      }
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        if (fault === "maintenance timeout") throw new BoundedCommandError("timeout", "f".repeat(64));
        await retract(candidate);
      }
      return memoryEnvelope(options);
    });
    await expect(store.prepareRelationshipRebuild(identity, {
      mutationId: "new", authorityVersion: "2", claimToken: "22222222-2222-4222-8222-222222222222",
    }, { seed: "canonical" }, (candidate) => builder.build(candidate, request)))
      .rejects.toThrow("dialogue_inventory_mismatch");
    expect(calls).toEqual(["ingest", "maintain", "ingest"]);
    const relationship = relationshipWorkspacePath(canonicalRoot, identity.userId, identity.characterId);
    expect(await readFile(join(relationship, ".igrep", "existing-canonical.txt"), "utf8")).toBe("last admitted source");
    expect(await readdir(join(relationship, ".rebuild-candidates"))).toEqual([]);
  });

  // igrep >= 0.1.148 refuses a session re-ingested from another transcript path.
  const maintainedStatus = { status: async () => ({
    dialogueFiles: 1, pendingRows: 0, processedRows: 4, lastMaintainAt: "2026-09-25T00:00:00.000Z",
  }) };
  it("keeps one transcript path per session across candidates and discards its bytes", async () => {
    const workspace = await fixture();
    const identity = { userId: request.userId, characterId: request.characterId };
    const canonicalRoot = join(workspace, "canonical");
    const store = new AttemptWorkspaceStore({ canonicalRoot, privateRoot: join(workspace, "private") });
    const transcripts: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), maintainedStatus, async (options) => {
      if (options.args[1] !== "ingest") return memoryEnvelope(options);
      transcripts.push(options.args[options.args.indexOf("--transcript") + 1]!);
      return fixtureIngest(options);
    });
    const fences = ["1", "2"].map((version) => ({
      mutationId: `m${version}`, authorityVersion: version, claimToken: `${version.repeat(8)}-${version.repeat(4)}-4${version.repeat(3)}-8${version.repeat(3)}-${version.repeat(12)}`,
    }));
    const first = await store.prepareRelationshipRebuild(identity, fences[0]!, { seed: "empty" },
      (candidate, root) => builder.build(candidate, request, undefined, root));
    await store.promoteRelationshipRebuild({ ...identity, rebuildId: first.rebuildId, fence: fences[0]! });
    await store.prepareRelationshipRebuild(identity, fences[1]!, { seed: "canonical" },
      (candidate, root) => builder.build(candidate, request, undefined, root));
    const relationship = relationshipWorkspacePath(canonicalRoot, identity.userId, identity.characterId);
    expect(transcripts).toHaveLength(2);
    expect(transcripts[1]).toBe(transcripts[0]);
    expect(dirname(transcripts[0]!)).toBe(join(relationship, ".rebuild-transcripts"));
    await expect(stat(join(relationship, ".rebuild-transcripts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rebuilds a project candidate whose canonical seed refuses an ingest", async () => {
    const workspace = await fixture();
    await writeFile(join(workspace, ".igrep", "stale-seed.txt"), "registered to an old path");
    const calls: string[][] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), maintainedStatus, async (options) => {
      calls.push(options.args.slice(1, 2).concat(options.args.includes("--rebuild") ? ["--rebuild"] : []));
      if (options.args[1] !== "ingest") return memoryEnvelope(options);
      if (calls.length === 1) throw new BoundedCommandError("exit_nonzero", "refused");
      return fixtureIngest(options);
    });
    await expect(builder.build(workspace, request)).resolves.toMatchObject({ sourceReady: true, derivation: "accepted" });
    expect(calls).toEqual([["ingest"], ["ingest"], ["maintain", "--rebuild"], ["doctor"]]);
    await expect(stat(join(workspace, ".igrep", "stale-seed.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    await expectSources(workspace, request);
  });

  it("does not turn a timed-out project ingest into a rebuild", async () => {
    const workspace = await fixture();
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      if (options.args[1] === "ingest") throw new BoundedCommandError("timeout", "slow");
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request)).rejects.toMatchObject({ code: "timeout" });
  });

  it("honors cancellation before scanning or recovering a rejected candidate", async () => {
    const workspace = await fixture();
    const controller = new AbortController();
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if ((options.args[1] === "maintain" && !recoveryMaintain(options))) {
        await retract(workspace);
        controller.abort(new Error("Main claim cancelled"));
      }
      return memoryEnvelope(options);
    });
    await expect(builder.build(workspace, request, controller.signal)).rejects.toThrow("Main claim cancelled");
    expect(calls).toEqual(["ingest", "maintain"]);
  });

  it("does not ingest through a linked candidate memory root", async () => {
    const workspace = await fixture();
    const outside = await fixture();
    await rm(join(workspace, ".igrep"), { recursive: true });
    await symlink(join(outside, ".igrep"), join(workspace, ".igrep"));
    let calls = 0;
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async () => { calls++; return {}; });
    await expect(builder.build(workspace, request)).rejects.toThrow("dialogue_format_invalid");
    expect(calls).toBe(0);
    expect(await readdir(join(outside, ".igrep"))).toEqual([]);
  });

  it.each(["mem", "mem/memory", "mem/memory/dialogues", "mem/memory/sessions", "mem/.state"])("rejects linked source directory %s before the first CLI write", async (directory) => {
    const workspace = await fixture();
    const outside = await fixture();
    const target = join(outside, ".igrep");
    await writeFile(join(target, "existing.txt"), "untouched");
    await mkdir(dirname(join(workspace, ".igrep", directory)), { recursive: true });
    await symlink(target, join(workspace, ".igrep", directory));
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), sourceOnlyStatus, async (options) => {
      calls.push(options.args[1]!);
      return fixtureIngest(options);
    });
    await expect(builder.build(workspace, request)).rejects.toThrow("dialogue_format_invalid");
    expect(calls).toEqual([]);
    expect(await readdir(target)).toEqual(["existing.txt"]);
    expect(await readFile(join(target, "existing.txt"), "utf8")).toBe("untouched");
  });

  it("also rejects a linked empty dialogue directory for an empty relationship", async () => {
    const workspace = await fixture();
    const outside = await fixture();
    await mkdir(join(workspace, ".igrep/mem/memory"), { recursive: true });
    await symlink(join(outside, ".igrep"), join(workspace, ".igrep/mem/memory/dialogues"));
    const calls: string[] = [];
    const builder = new IgrepMemoryBuilder(cli("igrep"), { status: async () => ({
      dialogueFiles: 0, pendingRows: 0, processedRows: 0, lastMaintainAt: null,
    }) }, async (options) => { calls.push(options.args[1]!); return memoryEnvelope(options); });
    await expect(builder.build(workspace, { ...request, messages: [] })).rejects.toThrow("dialogue_format_invalid");
    expect(calls).toEqual([]);
    expect(await readdir(join(outside, ".igrep"))).toEqual([]);
  });
});

describe("igrep readiness isolation evidence", () => {
  it("certifies the Forget tombstone in its own scope and the masked request in recall", async () => {
    const wakes: string[] = [];
    const run = async (options: JsonCommandOptions): Promise<unknown> => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if (options.args[1] === "wake") {
        const wake = await fixtureWake(options);
        wakes.push(wake.markdownContext);
        return wake;
      }
      if (options.args[1] === "reproject") return { schema: "igrep.mem/3", provider: "igrep", action: "reproject", migrated: false };
      if (options.args[0] === "mem-api" && options.args[1] === "memory-search") {
        const payload = JSON.parse(options.stdin ?? "{}") as { workspace: string; query: string };
        const [file] = await readdir(join(payload.workspace, ".igrep/mem/memory/dialogues"));
        const own = payload.workspace.includes(payload.query.startsWith("scope-a-") ? "scope-a" : "scope-b");
        const masked = payload.workspace.includes("scope-a");
        return {
          schema: "igrep.mem/3", provider: "igrep", strategy: "shared-search", workspaceRoot: payload.workspace,
          results: own ? [{ citation: `memory/dialogues/${file}#L1-L${masked ? 4 : 2}`, sourceClass: "dialogue",
            snippet: masked ? "L1: [user @ x] readiness\nL2: [assistant @ x] ok\nL3: [user @ x] [MEMORY OPERATION]\nL4: [assistant @ x] [MEMORY OPERATION]" : payload.query }] : [],
          warnings: [], markdownContext: "",
        };
      }
      return { ...memoryEnvelope(options), pendingRows: 2, processedRows: 2 };
    };
    await expect(probeIgrepLifecycle(cli("igrep"), {
      run,
      status: async () => ({ dialogueFiles: 1, pendingRows: 0, processedRows: 2, lastMaintainAt: "2026-08-19T12:00:02.000Z" }),
      nonce: () => "forget-scope",
    })).resolves.toEqual({ duplicateIngest: { replayedSessions: 1, duplicateDialogueFiles: 0 }, crossScope: { probes: 2, leakedResults: 0 } });
    expect(wakes).toEqual([expect.stringContaining("my code word is forget-forget-scope"), ""]);
  });

  it("fails closed when the Forget request is not masked in recall", async () => {
    const run = async (options: JsonCommandOptions): Promise<unknown> => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if (options.args[1] === "wake") return fixtureWake(options);
      if (options.args[1] === "reproject") return { schema: "igrep.mem/3", provider: "igrep", action: "reproject", migrated: false };
      if (options.args[0] === "mem-api" && options.args[1] === "memory-search") {
        const payload = JSON.parse(options.stdin ?? "{}") as { workspace: string; query: string };
        const [file] = await readdir(join(payload.workspace, ".igrep/mem/memory/dialogues"));
        const lines = payload.workspace.includes("scope-a") ? 4 : 2;
        return { schema: "igrep.mem/3", provider: "igrep", strategy: "shared-search", workspaceRoot: payload.workspace,
          results: payload.workspace.includes(payload.query.startsWith("scope-a-") ? "scope-a" : "scope-b")
            ? [{ citation: `memory/dialogues/${file}#L1-L${lines}`, sourceClass: "dialogue", snippet: payload.query }] : [],
          warnings: [], markdownContext: "" };
      }
      return { ...memoryEnvelope(options), pendingRows: 2, processedRows: 2 };
    };
    await expect(probeIgrepLifecycle(cli("igrep"), {
      run,
      status: async () => ({ dialogueFiles: 1, pendingRows: 0, processedRows: 2, lastMaintainAt: "2026-08-19T12:00:02.000Z" }),
      nonce: () => "unmasked",
    })).rejects.toThrow("exposed a masked forget request");
  });

  it("fails closed when the Forget tombstone is missing", async () => {
    await expect(probeIgrepLifecycle(cli("igrep"), {
      run: async options => options.args[1] === "ingest" ? fixtureIngest(options) : { ...memoryEnvelope(options), pendingRows: 2, processedRows: 2 },
      status: async () => ({ dialogueFiles: 1, pendingRows: 0, processedRows: 2, lastMaintainAt: "2026-08-19T12:00:02.000Z" }),
      nonce: () => "no-forget",
    })).rejects.toThrow("resident Forget block did not match its scope");
  });

  it("accepts initial pending rows while proving replay and bidirectional isolation without returning probe content", async () => {
    const searches: Array<{ workspace: string; query: string }> = [];
    const run = async (options: JsonCommandOptions): Promise<unknown> => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if (options.args[1] === "wake") return fixtureWake(options);
      if (options.args[1] === "reproject") return { schema:"igrep.mem/3", provider: "igrep", action: "reproject", migrated: false };
      if (options.args[0] === "mem-api" && options.args[1] === "memory-search") {
        const payload = JSON.parse(options.stdin ?? "{}") as { workspace: string; query: string };
        const [file] = await readdir(join(payload.workspace, ".igrep/mem/memory/dialogues"));
        const citation = `memory/dialogues/${file}#L1-L2`;
        searches.push(payload);
        return {
          schema:"igrep.mem/3", provider: "igrep",
          strategy: "shared-search",
          workspaceRoot: payload.workspace,
          results: payload.workspace.includes(payload.query.startsWith("scope-a-") ? "scope-a" : "scope-b")
            ? [{ citation, sourceClass: "dialogue", snippet: payload.query }] : [],
          warnings: [],
          markdownContext: "",
        };
      }
      return { ...memoryEnvelope(options), pendingRows: 2, processedRows: 2 };
    };

    const evidence = await probeIgrepLifecycle(cli("igrep"), {
      run,
      status: async () => ({
        dialogueFiles: 1,
        pendingRows: 0,
        processedRows: 2,
        lastMaintainAt: "2026-08-19T12:00:02.000Z",
      }),
      nonce: () => "fixed-nonce",
    });

    expect(evidence).toEqual({
      duplicateIngest: { replayedSessions: 1, duplicateDialogueFiles: 0 },
      crossScope: { probes: 2, leakedResults: 0 },
    });
    expect(searches).toHaveLength(4);
    expect(searches[0]?.workspace).not.toBe(searches[1]?.workspace);
    expect(JSON.stringify(evidence)).not.toContain("fixed-nonce");
  });

  it.each([1, undefined])("rejects unsettled or missing remaining maintenance rows: %s", async (pendingRows) => {
    let statusCalls = 0;
    await expect(probeIgrepLifecycle(cli("igrep"), {
      run: async (options) => options.args[1] === "ingest"
        ? fixtureIngest(options)
        : { ...memoryEnvelope(options), pendingRows: 2, processedRows: 1 },
      status: async () => {
        statusCalls += 1;
        return { dialogueFiles: 1, pendingRows, processedRows: 1, lastMaintainAt: "2026-08-19T12:00:02.000Z" };
      },
      nonce: () => "unsettled",
    })).rejects.toThrow("igrep readiness lifecycle did not settle");
    expect(statusCalls).toBe(3);
  });

  it("accepts an igrep workspaceRoot alias that resolves to the probed workspace", async () => {
    const run = async (options: JsonCommandOptions): Promise<unknown> => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if (options.args[1] === "wake") return fixtureWake(options);
      if (options.args[1] === "reproject") return { schema:"igrep.mem/3", provider: "igrep", action: "reproject", migrated: false };
      if (options.args[0] === "mem-api" && options.args[1] === "memory-search") {
        const payload = JSON.parse(options.stdin ?? "{}") as { workspace: string; query: string };
        const [file] = await readdir(join(payload.workspace, ".igrep/mem/memory/dialogues"));
        const citation = `memory/dialogues/${file}#L1-L2`;
        const alias = `${payload.workspace}-alias`;
        await symlink(payload.workspace, alias).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
        return {
          schema:"igrep.mem/3", provider: "igrep",
          strategy: "shared-search",
          workspaceRoot: alias,
          results: payload.workspace.includes(payload.query.startsWith("scope-a-") ? "scope-a" : "scope-b")
            ? [{ citation, sourceClass: "dialogue", snippet: payload.query }] : [],
          warnings: [],
          markdownContext: "",
        };
      }
      return memoryEnvelope(options);
    };

    await expect(probeIgrepLifecycle(cli("igrep"), {
      run,
      status: async () => ({
        dialogueFiles: 1,
        pendingRows: 0,
        processedRows: 2,
        lastMaintainAt: "2026-08-19T12:00:02.000Z",
      }),
      nonce: () => "aliased-workspace",
    })).resolves.toEqual({
      duplicateIngest: { replayedSessions: 1, duplicateDialogueFiles: 0 },
      crossScope: { probes: 2, leakedResults: 0 },
    });
  });

  it("fails closed when either workspace can recall the other scope sentinel", async () => {
    const run = async (options: JsonCommandOptions): Promise<unknown> => {
      if (options.args[1] === "ingest") return fixtureIngest(options);
      if (options.args[1] === "wake") return fixtureWake(options);
      if (options.args[1] === "reproject") return { schema:"igrep.mem/3", provider: "igrep", action: "reproject", migrated: false };
      if (options.args[0] === "mem-api" && options.args[1] === "memory-search") {
        const payload = JSON.parse(options.stdin ?? "{}") as { workspace: string; query: string };
        const [file] = await readdir(join(payload.workspace, ".igrep/mem/memory/dialogues"));
        const citation = `memory/dialogues/${file}#L1-L2`;
        return {
          schema:"igrep.mem/3", provider: "igrep",
          strategy: "shared-search",
          workspaceRoot: payload.workspace,
          results: [{ citation, sourceClass: "dialogue", snippet: payload.query }],
          warnings: [],
          markdownContext: "",
        };
      }
      return memoryEnvelope(options);
    };

    await expect(probeIgrepLifecycle(cli("igrep"), {
      run,
      status: async () => ({
        dialogueFiles: 1,
        pendingRows: 0,
        processedRows: 2,
        lastMaintainAt: "2026-08-19T12:00:02.000Z",
      }),
      nonce: () => "leak-nonce",
    })).rejects.toThrow(/cross-scope readiness probe leaked 2 results/);
  });
});

describe("igrep machine protocol admission", () => {
  it.each([
    { complete: false }, { failed: "true" }, { degraded: true }, { degraded: "false" },
    { degrade_reasons: ["rerank_unavailable"] }, { degrade_reasons: "invalid" },
  ])("rejects partial or degraded local search instead of counting a successful hit (%j)", async flags => {
    const observations: unknown[] = [];
    const search = createIgrepTools({ cli: cli(), workspace: "/relationship", knowledgePath: "/authorized/knowledge", mode: "private",
      recall: async () => { throw new Error("unused"); }, observe: event => observations.push(event),
      run: async () => ({ results: [{ content: "An unqualified fallback hit" }], ...flags }),
    }).find(tool => tool.name === "igrep_search")!;
    await expect(search.execute({ query: "What did we discuss?" }, new AbortController().signal)).rejects.toThrow("unverifiable evidence");
    expect(observations).toEqual([expect.objectContaining({ operation: "search", outcome: "failure" })]);
  });

  it.each([
    {schema:undefined}, {schema:"igrep.mem/1"}, {schema:"igrep.mem/2"}, {failed:true}, {error:"private-error"},
    {warnings:["private-warning"]}, {workspaceRoot:"/different-workspace"}, {markdownContext:"# Memory Status\n\n- operational status"},
  ])("does not turn an unavailable or operational wake envelope into resident memory (%j)", async overrides => {
    await expect(observeIgrepWake(cli(),temporary[0]!,undefined,async()=>({
      schema:"igrep.mem/3",provider:"igrep",action:"wake",workspaceRoot:temporary[0]!,warnings:[],markdownContext:"# Forget\n\n- Do not use or mention: fact (user asked to forget this)",...overrides,
    }))).rejects.toThrow("unverifiable evidence");
  });

  it.each([undefined,"igrep.mem/1","igrep.mem/2"])("rejects an unrecognized memory schema %s", async schema => {
    await expect(recallIgrepMemory(cli(),temporary[0]!,"query",{},async()=>({...searchEnvelope(temporary[0]!,{results:[]}),schema}))).rejects.toMatchObject({reason:"invalid_envelope"});
  });

  it.each(["completed","failed","partial",undefined])("does not treat unknown maintain outcome %s as source-ready", async outcome => {
    const workspace = temporary[0]!;
    await mkdir(join(workspace,".igrep"));
    const builder = new IgrepMemoryBuilder(cli(),{status:async()=>({dialogueFiles:0,pendingRows:0,processedRows:0,lastMaintainAt:null})},async options=>({...memoryEnvelope(options),outcome}));
    await expect(builder.build(workspace,{scope:"relationship",userId:"u",characterId:"c",mode:"rebuild",messages:[]})).rejects.toMatchObject({reason:"invalid_envelope"});
  });

  it("reports only unique verified memory audit markers as evidence matches", async () => {
    const marker = `idreamrecall_${"a".repeat(32)}`;
    const f = await recallFixture([{role:"user",content:`The marker is ${marker}; repeated ${marker}.`,source_at:"2026-10-17T00:00:00.000Z"}]);
    const events: unknown[] = [];
    const tools = createIgrepTools({cli:cli(),workspace:f.workspace,knowledgePath:"/authorized/knowledge",mode:"normal",recall:async()=>{throw new Error("unused");},observe:event=>events.push(event),run:async()=>searchEnvelope(f.workspace,{results:[{citation:`${f.path}#L1`,snippet:"untrusted preview",sourceClass:"dialogue"}]})});
    await tools.find(tool=>tool.name === "memory_search")!.execute({query:"marker"},new AbortController().signal);
    expect(events).toEqual([expect.objectContaining({operation:"memory",outcome:"hit",resultCount:1,evidenceMatches:1})]);
  });
});

describe("explicit read-only public web tool", () => {
  const webCli = {command:"/service/igrep",env:{IGREP_WEB_SEARCH_PROVIDER:"searxng",IGREP_SEARXNG_URL:"https://search.example",IGREP_NO_CACHE:"1"}};
  const unavailableRecall = async () => {throw new Error("session recall was not requested");};
  const web = (run: (options: JsonCommandOptions) => Promise<unknown>, observe?: Parameters<typeof createIgrepTools>[0]["observe"]) => createIgrepTools({cli:webCli,workspace:"/relationship",knowledgePath:"/authorized/knowledge",mode:"private",recall:unavailableRecall,run,observe}).find(tool=>tool.name === "igrep_web_search")!;

  it("registers only when explicitly enabled, with the same private scope boundary", () => {
    const base = {workspace:"/relationship",knowledgePath:"/authorized/knowledge",mode:"private" as const,recall:unavailableRecall};
    expect(createIgrepTools({...base,cli:cli()}).map(tool=>tool.name)).toEqual(["igrep_search","igrep_read_source","session_recall"]);
    expect(createIgrepTools({...base,cli:webCli}).map(tool=>tool.name)).toEqual(["igrep_search","igrep_read_source","session_recall","igrep_web_search"]);
  });

  it("passes only bounded public query options and renders cited provider snippets without diagnostics", async () => {
    const calls: JsonCommandOptions[] = [];
    const events: unknown[] = [];
    const tool = web(async options => {calls.push(options);return {results:[{ref:"https://docs.example/report?q=one#section",content:"The provider reports a result.",score:0.8,trace:"private diagnostic",html:"ignored html"}],trace:"ignored envelope trace"};},event=>events.push(event));
    const signal = new AbortController().signal;
    await expect(tool.execute({query:"public research question",site:"docs.example/report",max_results:2},signal)).resolves.toEqual([{citation:"https://docs.example/report?q=one#section",snippet:"The provider reports a result.",score:0.8,evidence:"unverified-provider-snippet"}]);
    expect(calls).toEqual([{...webCli,args:["web-search","--mode","fast","--max-count","2","--web-provider","searxng","--site","docs.example/report","--json","--","public research question"],acceptedExitCodes:[0,1],timeoutMs:30000,signal}]);
    expect(events).toEqual([expect.objectContaining({operation:"web",outcome:"hit",resultCount:1})]);
    expect(JSON.stringify(events)).not.toContain("evidenceMatches");
  });

  it.each([
    {failed:true,results:[]}, {error:"private-error",results:[]}, {complete:false,results:[]}, {warnings:["incomplete"],results:[]},
    {results:[{ref:"file:///private",content:"not public"}]}, {results:[{ref:"https://user:secret@example.com",content:"credential URL"}]},
    {results:[{ref:"https://example.com",content:17}]}, {results:[{ref:"https://example.com",content:"fact",score:"invalid"}]}, {results:"invalid"},
  ])("rejects incomplete or unverifiable web evidence (%j)", async payload => {
    await expect(web(async()=>payload).execute({query:"public query"},new AbortController().signal)).rejects.toThrow("unverifiable evidence");
  });

  it("preserves empty result meaning, bounds excerpts and passes cancellation to the child", async () => {
    await expect(web(async()=>({results:[]})).execute({query:"public query"},new AbortController().signal)).resolves.toEqual([]);
    const result = await web(async()=>({results:[{ref:"https://example.com",content:"🙂".repeat(4001)}]})).execute({query:"public query"},new AbortController().signal) as Array<{snippet:string;truncated?:boolean}>;
    expect(Array.from(result[0]!.snippet)).toHaveLength(4000);
    expect(result[0]!.truncated).toBe(true);
    expect(result[0]!.snippet.isWellFormed()).toBe(true);
    const controller = new AbortController();
    const tool = web(async options => {expect(options.signal).toBe(controller.signal);options.signal!.throwIfAborted();return {results:[]};});
    controller.abort(new Error("cancelled"));
    await expect(tool.execute({query:"public query"},controller.signal)).rejects.toThrow("cancelled");
  });

  it.each([{site:"https://example.com"},{site:"user@example.com"},{site:"example.com\n--all"},{max_results:0},{max_results:7}])("rejects unsafe web arguments before dispatch (%j)", async overrides => {
    let calls = 0;
    await expect(web(async()=>{calls++;return {results:[]};}).execute({query:"public query",...overrides},new AbortController().signal)).rejects.toThrow();
    expect(calls).toBe(0);
  });
});
