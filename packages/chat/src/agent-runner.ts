import { createHash } from "node:crypto";
import { chatTerminalAckSchema, type ChatStreamEvent, type ChatTerminalCommit, type ChatToolEffect } from "@idream/shared/contracts";
import { COMPANION_PRODUCT_PROMPT_VERSION } from "@idream/shared";
import {
  REQUEST_CHARACTER_MEDIA_TOOL,
  RESEND_SESSION_MEDIA_TOOL,
  requestCharacterMediaResultSchema,
  resendSessionMediaResultSchema,
} from "@idream/shared/chat/media-library";
import { ZodError } from "zod";
import type {
  CompanionCommitAck,
  CompanionEvent,
  CompanionInvocation,
  CompanionModelRequestEvidence,
  CompanionTerminalCandidate,
  CompanionToolCall,
  CompanionToolResult,
} from "./agent-runtime/contracts.js";
import { aggregateModelRequestUsage } from "./agent-runtime/model-request-evidence.js";
import { CompanionCapacityError, type CompanionRuntimePort } from "./agent-runtime/engine.js";
import {
  agentRuntimeProfileDigest,
  agentRuntimeVersions,
  runCompanion,
} from "./agent-runtime/runtime.js";
import {
  agentRunDeadlineAt,
  admitAgentRun,
  appendAgentRunEvent,
  appendAgentRunModelRequest,
  recordAgentRunCancellation,
  completeAgentRun,
  listIncompleteAgentRuns,
  readAgentRunInput,
  readAgentRunCompletion,
  readAgentRunProposal,
  readAgentRunRecoveryEvidence,
  writeAgentRunProposal,
  type AgentRunInput,
  type AgentRunProposal,
  type AgentRunRecoveryCandidate,
} from "./agent-run-store.js";
import { env } from "./env.js";
import { assertNotFenced, ChatFenceError, isFenced } from "./fence.js";
import { logger } from "./logger.js";
import {
  prepareCompanionTurn,
} from "./prepared-turn.js";
import type { SceneState } from "./scene.js";
import { appendStreamEvent, streamKey } from "./stream.js";
import { stableJson } from "./stable-json.js";

interface ActiveAgentRun {
  controller: AbortController;
  userId: string;
  done: Promise<void>;
}

type TerminalPromptAttribution = ChatTerminalCommit["terminalEvidence"]["prompt"];
type PublishStreamEvent = (event: ChatStreamEvent) => Promise<void>;

const activeRuns = new Map<string, ActiveAgentRun>();

/** The HTTP adapter hands over one signed input; this module owns admission and execution order. */
export async function acceptAgentRun(
  input: AgentRunInput,
) {
  const admitted = await admitAgentRun(input);
  if (!admitted.terminal && !admitted.tombstoned) {
    startAgentRun({
      turnId: input.snapshot.turnId,
      attempt: input.snapshot.attempt,
      userId: input.snapshot.userId,
    });
  }
  return admitted;
}

/** Startup recovery is an AgentRun lifecycle operation, not worker orchestration. */
export async function recoverIncompleteAgentRuns(signal?: AbortSignal): Promise<{
  recovered: number;
  failed: number;
}> {
  if (signal?.aborted) return { recovered: 0, failed: 0 };
  const scan = await listIncompleteAgentRuns();
  for (const failure of scan.failures) {
    logger.warn(failure, "skipping invalid AgentRun recovery evidence");
  }
  let recovered = 0;
  for (const run of scan.runs) {
    // A scan can finish after worker shutdown began. Keep those immutable
    // inputs for the next process instead of starting against a closing engine.
    if (signal?.aborted) break;
    if (startAgentRun(run)) recovered += 1;
  }
  return { recovered, failed: scan.failures.length };
}

function startAgentRun(run: AgentRunRecoveryCandidate): boolean {
  const { turnId, attempt, userId } = run;
  const key = runKey(turnId, attempt);
  if (activeRuns.has(key)) return false;
  const controller = new AbortController();
  const active: ActiveAgentRun = {
    controller,
    userId,
    done: Promise.resolve(),
  };
  activeRuns.set(key, active);
  active.done = executeAgentRun(turnId, attempt, controller.signal)
    .catch((error) => {
      // Cancellation may win between the last read and any fenced write,
      // including terminal recovery. Main already owns that terminal result.
      if (error instanceof ChatFenceError) {
        logger.debug({ turnId, attempt }, "AgentRun writer fenced");
        return;
      }
      logger.error({ err: error, turnId, attempt }, "AgentRun failed");
    })
    .finally(() => {
      if (activeRuns.get(key) === active) activeRuns.delete(key);
    });
  return true;
}

export async function cancelAgentRun(turnId: string, attempt: number): Promise<boolean> {
  const key = runKey(turnId, attempt);
  let active: ActiveAgentRun | undefined;
  try {
    await recordAgentRunCancellation(turnId, attempt);
  } finally {
    // Admission may register the run while cancellation waits for its Turn
    // lock. Look it up after the durable fence, never from an earlier snapshot.
    active = activeRuns.get(key);
    active?.controller.abort(new Error("cancelled by Main"));
  }
  return Boolean(active);
}

/** Account erasure waits until no in-process run can recreate purged files. */
export async function cancelAgentRunsForUser(userId: string): Promise<number> {
  const matching = [...activeRuns.values()].filter((run) => run.userId === userId);
  for (const run of matching) run.controller.abort(new Error("account erased by Main"));
  await Promise.all(matching.map((run) => run.done));
  return matching.length;
}

async function executeAgentRun(turnId: string, attempt: number, signal: AbortSignal): Promise<void> {
  if (await isFenced({ scope: "attempt", turnId, attempt })) return;
  const input = await readAgentRunInput(turnId, attempt);
  if (!input) throw new Error("AgentRun input is missing");
  if (await readAgentRunCompletion(turnId, attempt)) return;
  const snapshot = input.snapshot;
  const attemptId = `${snapshot.assistantMessageId}:${snapshot.attempt}`;
  const key = streamKey(snapshot.assistantMessageId);
  const append = createAgentRunStreamPublisher(turnId, attempt, key);
  let opening: Promise<void> | undefined;
  const publish: PublishStreamEvent = async event => {
    if (opening) await opening;
    await append(event);
  };
  const existingProposal = await readAgentRunProposal(turnId, attempt);
  if (existingProposal) {
    await appendAgentRunEvent(turnId, attempt, "recovery.terminal_proposal", {
      attemptId: existingProposal.attemptId,
      terminalDigest: sha256(JSON.stringify(existingProposal.terminal)),
    });
    const replay = await settleTerminalProposal(existingProposal, publish, true);
    if (!replay.accepted) throw new Error(replay.error.message);
    await finalizeAcceptedProposal(existingProposal, replay);
    return;
  }
  // SPEC: 「这一轮已经提交」只由证据本身表示 —— Main 接受的 ack 和它对应的
  // proposal。这里原先还并列一个 committed 布尔量，于是同一个事实存了两份，还得
  // 多一条「committed 了却没有证据」的分支去描述一个构造上不可能的状态。
  let committedProposal: AgentRunProposal | null = null;
  let committedAck: Extract<CompanionCommitAck, { accepted: true }> | null = null;
  let runtimeFailure: Extract<CompanionEvent, { type: "failed" }>["error"] | undefined;
  let runtimeCancellation: Extract<CompanionEvent, { type: "cancelled" }>["reason"] | undefined;
  const modelRequests: CompanionModelRequestEvidence[] = [];
  let completedReply: Pick<CompanionTerminalCandidate, "provider" | "model" | "usage" | "modelRequests"> | undefined;
  let promptAttribution: TerminalPromptAttribution = {
    productPromptVersion: COMPANION_PRODUCT_PROMPT_VERSION,
    preparedTurnVersion: null,
    systemPromptDigest: null,
    soulFingerprint: null,
  };
  try {
    const recovery = await readAgentRunRecoveryEvidence(turnId, attempt);
    if (recovery.started) {
      modelRequests.push(...recovery.modelRequests);
      runtimeFailure = { code: "agent_run_interrupted", message: "Agent runtime exited before a durable terminal proposal", retryable: false };
      // Main keeps the user message and releases an unconsumed allowance.
      // A new generation requires an explicit new product attempt; replaying
      // an unknown model request cannot recover the original reply safely.
      throw new Error(runtimeFailure.message);
    }
    // Redis orders the public events, but its acknowledgement is not an
    // admission condition for preparation or durable model dispatch.
    opening = append({ type: "start", attempt: snapshot.attempt });
    // Observe schema errors immediately; the join below still propagates them.
    void opening.catch(error => logger.error({ err: error, attempt }, "Invalid Chat stream start"));
    await appendAgentRunEvent(turnId, attempt, "admitted", {
      attemptId,
      sessionId: snapshot.sessionId,
      userMessageId: snapshot.userMessageId,
      assistantMessageId: snapshot.assistantMessageId,
    });
    const prepared = await prepareCompanionTurn({ snapshot, authority: input.authority });
    promptAttribution = {
      productPromptVersion: prepared.trace.productPromptVersion,
      preparedTurnVersion: prepared.version,
      systemPromptDigest: prepared.trace.systemPromptDigest,
      soulFingerprint: prepared.trace.soulFingerprint,
    };
    const memoryMode = snapshot.memoryEnabled ? "normal" : "private";
    const { context, ...executionTurn } = prepared;
    const wire = executionTurn;
    const profileDigest = await agentRuntimeProfileDigest(memoryMode);
    const runtimeVersions = await agentRuntimeVersions();
    let runtimeInstance: { id: string; startedAt: string } | undefined;
    const igrepObservations = emptyIgrepObservations();
    const invocation: CompanionInvocation = {
      invocationId: `inv:${attemptId}`,
      attemptId,
      sessionId: snapshot.sessionId,
      userId: snapshot.userId,
      characterId: snapshot.characterId,
      preparedTurn: wire,
      memoryMode,
      expectedProfileDigest: profileDigest,
      deadlineAt: agentRunDeadlineAt(input),
    };
    let sequence = 0;
    const nextSequence = () => {
      sequence += 1;
      return sequence;
    };
    const runFenceScopes = [
      { scope: "attempt" as const, turnId, attempt },
      { scope: "user" as const, userId: snapshot.userId },
      { scope: "relationship" as const, userId: snapshot.userId, characterId: snapshot.characterId },
    ];
    const coalescer = createDeltaCoalescer(async (delta) => {
      try {
        await opening;
        // Re-check durable Stop/erasure fences inside timer-driven flushes so
        // buffered tokens can never escape after cancellation.
        await assertNotFenced(runFenceScopes);
      } catch (error) {
        if (error instanceof ChatFenceError) return;
        throw error;
      }
      await append({ type: "delta", attempt: snapshot.attempt, seq: nextSequence(), delta });
    });
    const port: CompanionRuntimePort = {
      emit: async (event) => {
        const requiresWritableRun = event.type === "model_request_started"
          || event.type === "tool_started" || event.type === "terminal_candidate";
        if (event.type === "model_request") modelRequests.push(event.request);
        try {
          if (event.type === "model_request") {
            await appendAgentRunModelRequest(turnId, attempt, event.request);
            return;
          }
          await assertNotFenced(runFenceScopes);
          const trace = agentRunTraceEvent(event);
          if (trace) await appendAgentRunEvent(turnId, attempt, trace.kind, trace.payload);
          // Stopped projections can be skipped while already-started
          // requests still report usage. New dispatch and commit need a
          // successful write of the corresponding journal event.
          await projectStreamEvent(publish, coalescer, snapshot.attempt, nextSequence, event);
        } catch (error) {
          if (error instanceof ChatFenceError && !requiresWritableRun) {
            coalescer.discard();
            return;
          }
          throw error;
        }
        if (event.type === "started") runtimeInstance = event.instance;
        if (event.type === "failed") runtimeFailure = event.error;
        if (event.type === "cancelled") runtimeCancellation = event.reason;
        if (event.type === "igrep_observation") {
          const metric = igrepObservations[event.operation];
          metric.calls += 1;
          if (event.outcome === "hit") metric.hits += 1;
          if (event.outcome === "failure") metric.failures += 1;
          metric.evidenceMatches += event.evidenceMatches ?? 0;
        }
      },
      executeTool: call => executeMainTool(call, snapshot.turnId, snapshot.attempt),
      commit: async (candidate, commitSignal) => {
        await coalescer.flush();
        completedReply = { provider: candidate.provider, model: candidate.model, usage: candidate.usage, modelRequests: candidate.modelRequests };
        // SPEC: the Scene is carried forward unchanged, one version up, as
        // Main's terminal contract requires. No projection runs.
        // INTENT: decided 2026-10-04. Over 72 runs the two-to-four serial
        // extraction calls per reply applied a change 14 times, failed the
        // adversarial set 12/16, cost about 45% of the pre-done latency on the
        // shared model server, and once held a finished reply until the 180 s
        // deadline killed the Turn. `scene.ts` stays for the day a cheaper or
        // more accurate projector earns its place back.
        const scene: SceneState = {
          ...context.scene,
          version: context.scene.version + 1,
          participants: [...context.scene.participants],
          unresolvedThreads: [...context.scene.unresolvedThreads],
        };
        (commitSignal ?? signal).throwIfAborted();
        const replyUsage = candidate.usage;
        const completeUsage = replyUsage !== null;
        const terminal: ChatTerminalCommit = {
          version: 1,
          turnId: snapshot.turnId,
          sessionId: snapshot.sessionId,
          assistantMessageId: snapshot.assistantMessageId,
          attempt: snapshot.attempt,
          status: "sent",
          content: candidate.content,
          model: candidate.model,
          promptTokens: completeUsage ? replyUsage.promptTokens : null,
          completionTokens: completeUsage ? replyUsage.completionTokens : null,
          sceneVersion: scene.version,
          scene,
          terminalEvidence: { ...terminalEvidence(
            candidate,
            profileDigest,
            runtimeVersions,
            memoryMode,
            runtimeInstance,
            igrepObservations,
            promptAttribution,
          ), replyUsage: candidate.usage },
        };
        const proposal: AgentRunProposal = {
          schemaVersion: 1,
          attemptId,
          terminal,
          proposedAt: new Date().toISOString(),
        };
        await writeAgentRunProposal(turnId, attempt, proposal);
        const ack = await settleTerminalProposal(proposal, publish, false);
        if (ack.accepted) {
          committedProposal = proposal;
          committedAck = ack;
        }
        return ack;
      },
    };
    try {
      await runCompanion(invocation, port, signal);
    } finally {
      // Discard any un-flushed tail if runCompanion threw or exited without commit;
      // successful commits already flushed synchronously before terminal proposal.
      coalescer.discard();
    }
    if (!committedProposal || !committedAck) {
      throw new Error("Pi ended without a terminal commit");
    }
    // INVARIANT: local terminal is downstream of Main's durable ACK. A crash
    // before this write replays the exact immutable proposal without rerunning
    // the model or any tool effect.
    await finalizeAcceptedProposal(committedProposal, committedAck);
  } catch (error) {
    // A cancelled or purged writer cannot replace Main's result with a new
    // failure proposal. Other runtime/storage errors retain their normal path.
    if (error instanceof ChatFenceError) return;
    if (committedAck) throw error;
    if (error instanceof CompanionCapacityError && !signal.aborted) {
      // Capacity is temporary. Keep the exact admitted input for the existing
      // recovery scanner; Main's immutable deadline still bounds this attempt.
      await appendAgentRunEvent(turnId, attempt, "agent.deferred", {
        reason: "runtime_capacity", pool: error.pool,
      });
      return;
    }
    if (await readAgentRunCompletion(turnId, attempt)) return;
    // Once a candidate is durable, recovery may only replay it. Replacing it
    // with a generic failure would destroy exact Main CAS identity.
    if (await readAgentRunProposal(turnId, attempt)) throw error;
    const cancellation = classifyAgentRunCancellation(signal.aborted, runtimeCancellation);
    const cancelled = cancellation.cancelled;
    const reason = error instanceof Error ? error.message : "AgentRun failed";
    const replyUsage = modelRequests.length > 0 ? aggregateModelRequestUsage(modelRequests) : completedReply?.usage ?? null;
    const terminal: ChatTerminalCommit = {
      version: 1,
      turnId: snapshot.turnId,
      sessionId: snapshot.sessionId,
      assistantMessageId: snapshot.assistantMessageId,
      attempt: snapshot.attempt,
      status: cancelled ? "cancelled" : "failed",
      content: "",
      model: modelRequests.at(-1)?.model ?? completedReply?.model ?? null,
      promptTokens: replyUsage?.promptTokens ?? null,
      completionTokens: replyUsage?.completionTokens ?? null,
      sceneVersion: snapshot.sceneVersion,
      scene: snapshot.scene,
      terminalEvidence: { ...agentRunFailureEvidence({
        cancelled,
        prompt: promptAttribution,
        runtimeCancellation: cancellation.reason,
        runtimeFailure,
        reason,
      }), modelRequests, replyUsage,
        ...(completedReply ? { reply: completedReply } : {}) },
    };
    const proposal: AgentRunProposal = {
      schemaVersion: 1,
      attemptId,
      terminal,
      proposedAt: new Date().toISOString(),
    };
    await writeAgentRunProposal(turnId, attempt, proposal);
    await appendAgentRunEvent(turnId, attempt, "agent.failed", {
      cancelled,
      failureCode: cancellation.failureCode ?? runtimeFailure?.code ?? "agent_run_failed",
      reasonDigest: sha256(reason),
    });
    const ack = await settleTerminalProposal(proposal, publish, false);
    if (ack.accepted) await finalizeAcceptedProposal(proposal, ack);
    else return;
    if (!cancelled) throw error;
  } finally {
    // Drain even on early cancellation before erasure may remove the stream.
    await opening;
  }
}

async function settleTerminalProposal(
  proposal: AgentRunProposal,
  publish: PublishStreamEvent,
  recovery: boolean,
): Promise<CompanionCommitAck> {
  const terminal = proposal.terminal;
  const response = await postMain("/api/internal/chat/turns/terminal", terminal);
  if (!response.ok) {
    const reason = `Main terminal commit HTTP ${response.status}`;
    // Keep exact recovery bytes for transport/auth/rate-limit failures. Only
    // Main's permanent input/identity rejections can end proposal recovery.
    if (![400, 404, 409, 410, 422].includes(response.status)) throw new Error(reason);
    const rejected = rejectedCommit(proposal.attemptId, reason);
    await appendAgentRunEvent(terminal.turnId, terminal.attempt, "main.terminal_rejected", {
      status: response.status,
      recovery,
    });
    await publish({
      type: "error",
      attempt: terminal.attempt,
      code: "terminal_rejected",
    });
    await completeAgentRun(terminal.turnId, terminal.attempt, {
      attemptId: proposal.attemptId,
      outcome: terminal.status === "cancelled" ? "cancelled" : "failed",
      evidence: terminal.terminalEvidence,
      completedAt: new Date().toISOString(),
    });
    return rejected;
  }
  const parsed = chatTerminalAckSchema.safeParse(await response.json());
  if (!parsed.success || parsed.data.terminalMessageId !== terminal.assistantMessageId) {
    throw new Error("Main terminal commit returned an invalid acknowledgement");
  }
  const result = parsed.data;
  const ack: CompanionCommitAck = {
    attemptId: proposal.attemptId,
    accepted: true,
    status: result.duplicate ? "duplicate" : "committed",
    terminalMessageId: result.terminalMessageId,
    committedAt: result.committedAt,
  };
  await appendAgentRunEvent(terminal.turnId, terminal.attempt, "main.terminal_committed", {
    ...result,
    recovery,
  });
  if (terminal.status === "sent") {
    // INVARIANT: SSE done is downstream of Main's durable commit ACK. It is
    // at-least-once across the final local-file write crash window.
    await publish({
      type: "done",
      attempt: terminal.attempt,
      usage: {
        promptTokens: terminal.promptTokens,
        completionTokens: terminal.completionTokens,
      },
    });
  } else {
    await publish({
      type: "error",
      attempt: terminal.attempt,
      code: terminalFailureCode(terminal),
    });
  }
  return ack;
}

async function finalizeAcceptedProposal(
  proposal: AgentRunProposal,
  ack: Extract<CompanionCommitAck, { accepted: true }>,
): Promise<void> {
  const terminal = proposal.terminal;
  await completeAgentRun(terminal.turnId, terminal.attempt, {
    attemptId: proposal.attemptId,
    outcome: terminal.status === "sent"
      ? "committed"
      : terminal.status === "cancelled" ? "cancelled" : "failed",
    evidence: terminal.terminalEvidence,
    completedAt: ack.committedAt,
  });
}

async function executeMainTool(
  call: CompanionToolCall,
  turnId: string,
  attempt: number,
): Promise<CompanionToolResult> {
  const effect: ChatToolEffect = {
    version: 2,
    turnId,
    attempt,
    callId: call.callId,
    name: call.name,
    effectScope: call.effectScope,
    intent: call.intent,
    arguments: call.arguments,
  };
  await appendAgentRunEvent(turnId, attempt, "tool.requested", {
    attemptId: call.attemptId,
    callId: call.callId,
    name: call.name,
    argumentsDigest: sha256(stableJson(call.arguments)),
  });
  for (let ackAttempt = 1; ackAttempt <= 2; ackAttempt += 1) {
    try {
      const response = await postMain("/api/internal/chat/tool-effects", effect);
      const value = await response.json() as Record<string, unknown>;
      if (response.ok && value.accepted === true) {
        // A malformed Main receipt is ambiguous. Retry the same action identity.
        const output = call.name === RESEND_SESSION_MEDIA_TOOL ? resendSessionMediaResultSchema.parse(value)
          : call.name === REQUEST_CHARACTER_MEDIA_TOOL ? requestCharacterMediaResultSchema.parse(value)
          : value;
        return {
          attemptId: call.attemptId,
          callId: call.callId,
          name: call.name,
          outcome: "succeeded",
          output: output as never,
        };
      }
      if (response.status >= 500) {
        await appendAgentRunEvent(turnId, attempt, "tool.ack_unknown", {
          attemptId: call.attemptId,
          callId: call.callId,
          name: call.name,
          ackAttempt,
          status: response.status,
        });
        if (ackAttempt < 2) continue;
        return {
          attemptId: call.attemptId,
          callId: call.callId,
          name: call.name,
          outcome: "unknown",
          error: {
            code: "main_tool_ack_unknown",
            message: "Main tool effect outcome is unknown",
            retryable: true,
          },
        };
      }
      const error = record(value.error);
      const topLevelCode = typeof value.error === "string" ? value.error : undefined;
      const topLevelMessage = typeof value.message === "string" ? value.message : undefined;
      return {
        attemptId: call.attemptId,
        callId: call.callId,
        name: call.name,
        outcome: "failed",
        // Main returns its durable rejected-effect ACK as HTTP 409 without a
        // status field. A generic conflict proves no attachment.
        ...((response.ok || response.status === 409) && value.accepted === false && typeof value.attachmentId === "string" && value.attachmentId.trim()
          ? { attachmentId: value.attachmentId } : {}),
        error: {
          code: typeof error?.code === "string"
            ? error.code
            : topLevelCode ?? `main_http_${response.status}`,
          message: typeof error?.message === "string"
            ? error.message
            : topLevelMessage ?? "Main rejected the tool effect",
          retryable: error?.retryable === true || response.status >= 500,
        },
      };
    } catch (error) {
      await appendAgentRunEvent(turnId, attempt, "tool.ack_unknown", {
        attemptId: call.attemptId,
        callId: call.callId,
        name: call.name,
        ackAttempt,
        errorDigest: sha256(error instanceof Error ? error.message : String(error)),
      });
      if (ackAttempt < 2) continue;
      return {
        attemptId: call.attemptId,
        callId: call.callId,
        name: call.name,
        outcome: "unknown",
        error: {
          code: "main_tool_ack_unknown",
          message: "Main tool effect outcome is unknown",
          retryable: true,
        },
      };
    }
  }
  throw new Error("unreachable Main tool acknowledgement loop");
}

function createAgentRunStreamPublisher(turnId: string, attempt: number, key: string): PublishStreamEvent {
  let available = true;
  return async event => {
    if (!available) return;
    try {
      await appendStreamEvent(key, event);
    } catch (error) {
      if (error instanceof ZodError) throw error;
      // Main history polling delivers the durable reply. Stop publishing for
      // this attempt: retrying each delta would repeatedly spend the Redis
      // deadline, and resuming halfway would present incomplete live text.
      available = false;
      logger.warn({ turnId, attempt, reasonDigest: sha256(error instanceof Error ? error.message : String(error)) },
        "Chat stream unavailable; continuing the durable reply");
    }
  };
}

const DELTA_COALESCE_FLUSH_MS = 25;
const DELTA_COALESCE_MAX_CHARS = 48;

interface DeltaCoalescer {
  push(delta: string): Promise<void>;
  flush(): Promise<void>;
  discard(): void;
}

/**
 * Coalesce rapid single-token deltas within a 25ms / 48-char window before
 * calling Redis XADD, reducing write amplification by ~5-10x while keeping
 * ordering strict around text_reset, attachments_changed, and terminal events.
 */
export function createDeltaCoalescer(
  emit: (delta: string) => Promise<void>,
  options: { flushMs?: number; maxChars?: number } = {},
): DeltaCoalescer {
  const flushMs = options.flushMs ?? DELTA_COALESCE_FLUSH_MS;
  const maxChars = options.maxChars ?? DELTA_COALESCE_MAX_CHARS;
  let pending = "";
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();

  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!pending) return inFlight;
    const chunk = pending;
    pending = "";
    const next = inFlight.catch(() => undefined).then(() => emit(chunk));
    inFlight = next;
    return next;
  };

  return {
    async push(delta: string): Promise<void> {
      if (!delta) return;
      pending += delta;
      if (pending.length >= maxChars) {
        await flush();
        return;
      }
      if (!timer) {
        timer = setTimeout(() => {
          void flush().catch(() => undefined);
        }, flushMs);
        timer.unref?.();
      }
    },
    flush,
    discard(): void {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending = "";
    },
  };
}

async function projectStreamEvent(
  publish: PublishStreamEvent,
  coalescer: DeltaCoalescer,
  attempt: number,
  nextSequence: () => number,
  event: CompanionEvent,
): Promise<void> {
  if (event.type === "text_delta") {
    await coalescer.push(event.delta);
    return;
  }
  if (event.type === "text_reset") {
    // Never force a withdrawn draft onto the wire. Drain only prior writes.
    coalescer.discard();
    await coalescer.flush();
    await publish({ type: "replace", attempt, seq: nextSequence(), content: "" });
    return;
  }
  if (event.type === "tool_finished" && event.outcome !== "unknown" && event.attachmentId) {
    await coalescer.flush();
    // A delayed UI notification must not delay the next model dispatch.
    void publish({ type: "attachments_changed", attempt }).catch(error => {
      logger.error({ err: error, attempt }, "Failed to publish Chat attachment notification");
    });
    return;
  }
  if (event.type === "terminal_candidate") {
    await coalescer.flush();
    return;
  }
  if (event.type === "failed" || event.type === "cancelled") {
    coalescer.discard();
  }
}

/** Local AgentRun evidence is content-free; Redis alone carries live deltas. */
export function agentRunTraceEvent(
  event: CompanionEvent,
): { kind: string; payload: unknown } | null {
  switch (event.type) {
    case "started":
      return {
        kind: "pi.started",
        payload: { instance: event.instance, profileDigest: event.profileDigest, modelRequestJournalVersion: 1 },
      };
    case "tool_started":
      return {
        kind: "pi.tool_started",
        payload: { callId: event.callId, name: event.name },
      };
    case "tool_finished":
      return {
        kind: "pi.tool_finished",
        payload: {
          callId: event.callId,
          name: event.name,
          outcome: event.outcome,
          durationMs: event.durationMs,
        },
      };
    case "igrep_observation":
      return {
        kind: "pi.igrep_observation",
        payload: {
          operation: event.operation,
          outcome: event.outcome,
          resultCount: event.resultCount,
          evidenceMatches: event.evidenceMatches,
          durationMs: event.durationMs,
          ...(event.cache ? { cache: event.cache } : {}),
        },
      };
    case "runtime_observation":
      return {
        kind: "pi.runtime_observation",
        payload: { operation: event.operation, outcome: event.outcome, durationMs: event.durationMs },
      };
    case "model_request":
      return { kind: "pi.model_request", payload: { request: event.request } };
    case "model_request_started":
      return { kind: "pi.model_request_started", payload: { request: event.request } };
    case "usage":
      return { kind: "pi.usage", payload: { usage: event.usage } };
    case "failed":
      return { kind: "pi.failed", payload: { error: event.error } };
    case "cancelled":
      return { kind: "pi.cancelled", payload: { reason: event.reason } };
    case "text_delta":
    case "text_reset":
    case "reasoning_usage":
    case "heartbeat":
    case "terminal_candidate":
      return null;
  }
}

function terminalEvidence(
  candidate: CompanionTerminalCandidate,
  profileDigest: string,
  versions: { igrepVersion: string; piVersion: string },
  memoryMode: "normal" | "private",
  runtimeInstance: { id: string; startedAt: string } | undefined,
  igrepObservations: IgrepObservations,
  prompt: TerminalPromptAttribution,
) {
  return {
    authority: "pi_terminal_candidate",
    attemptId: candidate.attemptId,
    provider: candidate.provider,
    model: candidate.model,
    finishReason: candidate.finishReason,
    completedAt: candidate.completedAt,
    execution: candidate.execution,
    tools: candidate.tools,
    attribution: candidate.attribution ?? null,
    profileDigest,
    prompt: {
      ...prompt,
      systemPromptDigest: candidate.modelRequests?.findLast(request => request.purpose === undefined || request.purpose === "media_body")?.systemPromptDigest ?? prompt.systemPromptDigest,
    },
    preparedSystemPromptDigest: prompt.systemPromptDigest,
    ...(candidate.modelRequests ? { modelRequests: candidate.modelRequests } : {}),
    ...(candidate.mediaResponse ? { mediaResponse: candidate.mediaResponse } : {}),
    memoryMode,
    runtime: "embedded_pi",
    runtimeInstance: runtimeInstance ?? null,
    igrepObservations,
    igrepVersion: versions.igrepVersion,
    piVersion: versions.piVersion,
    contentDigest: sha256(candidate.content),
  };
}

export function agentRunFailureEvidence(input: {
  cancelled: boolean;
  prompt: TerminalPromptAttribution;
  runtimeCancellation?: Extract<CompanionEvent, { type: "cancelled" }>["reason"];
  runtimeFailure?: Extract<CompanionEvent, { type: "failed" }>["error"];
  reason: string;
}) {
  const failureCode = input.cancelled
    ? input.runtimeCancellation === "timeout" ? "agent_run_deadline_timeout" : "reply_cancelled"
    : input.runtimeFailure?.code ?? "agent_run_failed";
  return {
    authority: "chat_agent_run",
    prompt: input.prompt,
    failureCode,
    ...(input.runtimeCancellation ? { cancellationReason: input.runtimeCancellation } : {}),
    failureDigest: sha256(input.reason),
  };
}

export function classifyAgentRunCancellation(
  signalAborted: boolean,
  runtimeReason?: Extract<CompanionEvent, { type: "cancelled" }>["reason"],
): {
  cancelled: boolean;
  reason?: Extract<CompanionEvent, { type: "cancelled" }>["reason"];
  failureCode?: "agent_run_deadline_timeout" | "reply_cancelled";
} {
  const reason = runtimeReason ?? (signalAborted ? "transport" : undefined);
  if (!reason) return { cancelled: false };
  return {
    cancelled: true,
    reason,
    failureCode: reason === "timeout" ? "agent_run_deadline_timeout" : "reply_cancelled",
  };
}

function terminalFailureCode(terminal: ChatTerminalCommit): string {
  if (terminal.status === "cancelled") return "reply_cancelled";
  const failureCode = terminal.terminalEvidence.failureCode;
  return typeof failureCode === "string" && failureCode ? failureCode : "agent_run_failed";
}

type IgrepMetric = {
  calls: number;
  hits: number;
  failures: number;
  evidenceMatches: number;
};

type IgrepObservations = Record<"wake" | "search" | "memory" | "web" | "session" | "compaction", IgrepMetric>;

function emptyIgrepObservations(): IgrepObservations {
  const metric = (): IgrepMetric => ({
    calls: 0,
    hits: 0,
    failures: 0,
    evidenceMatches: 0,
  });
  return { wake: metric(), search: metric(), memory: metric(), web: metric(), session: metric(), compaction: metric() };
}

function rejectedCommit(attemptId: string, message: string): CompanionCommitAck {
  return {
    attemptId,
    accepted: false,
    status: "rejected",
    error: { code: "main_commit_rejected", message },
  };
}

const MAIN_ACK_TIMEOUT_MS = 30_000;

async function postMain(path: string, body: unknown, signal = AbortSignal.timeout(MAIN_ACK_TIMEOUT_MS)): Promise<Response> {
  return fetch(`${env.MAIN_INTERNAL_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-internal-token": env.INTERNAL_TOKEN,
    },
    body: JSON.stringify(body),
    signal,
  });
}

function runKey(turnId: string, attempt: number): string {
  return `${turnId}:${attempt}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
