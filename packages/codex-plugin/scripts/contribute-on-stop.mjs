#!/usr/bin/env node
// Codex Stop adapter — the contribution mirror of query-on-prompt.mjs.
//
// The query hook automates CONSUMPTION (it queries Remembrance on relevant
// prompts). Contribution had no trigger, so agents reliably query but rarely
// submit what they learned. This Stop hook closes that asymmetry: when a reusable
// task or actual Remembrance use is about to end, it blocks the stop ONCE. It
// asks the agent to recover a missed full-context query when needed, then
// contribute a redacted remembrance / feedback / skill idea when warranted.
//
// Codex Stop payload: stdin JSON {session_id, turn_id, stop_hook_active,
// last_assistant_message}; the main thread's debts are keyed by session_id.
// To continue instead of stopping, print JSON {"decision":"block","reason":"..."}
// (reason becomes the next prompt). SubagentStop runs this script too, with the
// subagent's agent_id; debts are kept per agent (agentLedgerIdFor), and a
// subagent is asked, once, for its own before it exits. Whatever it leaves
// unpaid then passes to its parent, marked second-hand
// (transferSubagentObligations).
//
// Safety:
// - Env-flagged: disable with REMEMBRANCE_AUTO_CONTRIBUTE in {0,false,no}.
// - Loop-safe: Codex sets stop_hook_active=true on the continuation a Stop-block
//   caused, so that turn is always allowed. A per-session prompted-count sentinel
//   is a second guard so the agent is prompted at most once per distinct use.
// - Non-nagging: only blocks when a per-session use or task-eligibility marker
//   advances beyond the prompted marker. The Stop retry itself cannot create a
//   second reminder for the same task.
// - Fail-open: any error allows the stop.
//
// All decision logic lives in hook-core.mjs; this file only reads Codex's stdin,
// calls decideStop, records the new prompted count on a block, and prints.

import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { readCodexWindows } from "./client-token-read.mjs";
import { reportDigest, tokenFolder, withAccess } from "./client-token-store.mjs";
import {
  clientTimeDestination,
  clientTimeEndTurn,
  clientTimeIdentity,
  resolveApiAccessSnapshot,
  parseHookInputJson,
  agentLedgerIdFor,
  completionContinuationReason,
  decideStop,
  foldTurnLedgerIntoSession,
  isEntryScript,
  recordPluginLifecycleHealth,
  reportTaskOutcomesOnStop,
  resolveApiCredential,
  sessionIdFor,
  transferSubagentObligations,
  writePromptedCount,
} from "../hook-runtime/hook-core.mjs";

// Given parsed Codex input, decide and (on a block) record the new prompted
// count. Returns { allow, why, output? }. `env` and the count fns are injectable.
export function handleStop(input, options = {}) {
  const env = options.env ?? process.env;
  foldTurnLedgerIntoSession(input, env);
  const decision = decideStop(input, options);
  if (decision.allow) {
    transferSubagentObligations(input, env);
    return { allow: true, why: decision.why };
  }
  const writePrompted = options.writePromptedCount ?? writePromptedCount;
  writePrompted(agentLedgerIdFor(input), decision.useCount, env);
  return {
    allow: false,
    why: decision.why,
    output: {
      decision: "block",
      reason: completionContinuationReason(decision.reason, input, env, {
        subagent: input?.hook_event_name === "SubagentStop",
      }),
    },
  };
}

export async function handleStopHook(input, options = {}) {
  return finishTurn(input, options, Date.now());
}

async function finishTurn(input, options, entry) {
  const result = await decideStopHook(input, options);
  const env = options.env ?? process.env;
  let view = null;
  let recorded = false;
  let finish;
  let counts;
  try {
    recorded = clientTimeEndTurn(input, {
      entry,
      env,
      host: "codex",
      allow: result.allow,
      send: (time) => { finish = launchReports(time, env); },
      committed: (committed) => (view = committed),
    });
  } catch {}
  try {
    if (input?.hook_event_name === "Stop" && !input.agent_id && typeof input.session_id === "string" && input.session_id) {
      tokenStop(input, env, view, recorded, options.sendTokens ?? ((data) => { counts = data; }));
    }
  } catch {} finally {
    try { finish?.(counts); } catch {}
  }
  return result;
}

// The Codex token pass at the main Stop, after the time report's commit and sender.
// Without a committed time view it only sights the turn; it reads Codex's session files only
// for handed-off main reports with a sighting, an anchor and the matching capability.
export function tokenStop(input, env, view, recorded, send) {
  const deadline = performance.now() + 20;
  withAccess(tokenFolder(env, input.session_id), {}, (session) => {
    if (!view) {
      session.sight(clientTimeDestination(resolveApiAccessSnapshot(env)), clientTimeIdentity(input, "codex"), null);
      return;
    }
    const listed = session.names().filter((name) => name.startsWith("a."));
    const anchors = session.anchors();
    const sightings = session.sightings();
    const reports = view.handed.filter((h) => !h.sub);
    if (reports.length && typeof input.transcript_path === "string" && session.cap(view.dest, view.cap_at) !== null) {
      const eligible = reports.flatMap((h) => {
        const slot = anchors.get(reportDigest(h.report_id));
        const seen = sightings.filter((s) => s.hid === h.hid);
        return slot && seen.length && seen.every((s) => s.dest === view.dest && s.start === h.start)
          ? [{ report_id: h.report_id, window: { hid: h.hid, deferred: h.deferred, anchor: slot.anchor } }]
          : [];
      });
      // The earliest measured turn of every handed-off main report, by its position in the time view's kept turns.
      // When that turn is unclear, or no eligible report measures it, the session file is not read.
      const at = reports.map((h) => {
        const i = view.turns.findIndex((t) => t.hid === h.hid);
        return i >= 0 && i === view.turns.findLastIndex((t) => t.hid === h.hid) && view.turns[i].start === h.start ? i : -1;
      });
      const first = at.includes(-1) ? null : view.turns[Math.min(...at)].hid;
      const results = first && eligible.some((e) => e.window.hid === first)
        ? readCodexWindows({ transcriptPath: input.transcript_path, windows: eligible.map((e) => e.window), deadline, first })
        : [];
      const figures = eligible.flatMap((e, i) =>
        results[i] ? [{ report_id: e.report_id, total_tokens: results[i].total_tokens, u: results[i].u, role: "m" }] : []);
      if (figures.length) send({ dest: view.dest, cap_at: view.cap_at, figures }, env);
    }
    if (recorded) for (const name of listed) session.remove(name);
    const kept = sightings.filter((s) => view.turns.some((t) => t.hid === s.hid));
    for (const s of sightings) if (!kept.includes(s)) session.remove(s.name);
    session.sight(view.dest, view.hid, view.turns.find((t) => t.hid === view.hid)?.start ?? null, kept);
  });
}

export function launchReports(time, env) {
  const frame = JSON.stringify(time) + "\n";
  const size = Buffer.byteLength(frame);
  if (size > 8192) return;
  const script = fileURLToPath(new URL("../hook-runtime/client-report-token-send.mjs", import.meta.url));
  const child = spawn(process.execPath, [script], {
    env,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    windowsHide: true,
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.unref();
  try {
    child.stdin.write(frame);
  } catch {
    child.stdin.end();
    return;
  }
  return (counts) => {
    try {
      if (!counts) return;
      const bytes = JSON.stringify(counts);
      if (size + Buffer.byteLength(bytes) <= 8192) child.stdin.write(bytes);
    } finally {
      child.stdin.end();
    }
  };
}

async function decideStopHook(input, options) {
  const env = options.env ?? process.env;
  const sessionId = sessionIdFor(input);
  const recordHealth = options.recordHealth ?? recordPluginLifecycleHealth;
  recordHealth(
    {
      surface: "codex",
      component: "completion_hook",
      credentialSource: resolveApiCredential(env).source,
      sessionId,
    },
    env,
  );
  // Task outcomes stay session-scoped; the parent's stop reports them.
  if (input?.hook_event_name !== "SubagentStop") {
    const report = options.reportTaskOutcomes ?? reportTaskOutcomesOnStop;
    await report(sessionId, input, {
      env,
      fetchImpl: options.fetchImpl ?? fetch,
      userAgent: "@remembrance/codex-plugin",
    });
  }
  return handleStop(input, options);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const entry = Date.now();
  let input = {};
  try {
    const raw = await readStdin();
    input = raw.trim() ? parseHookInputJson(raw) : {};
  } catch {
    // Malformed input → allow the stop.
    return;
  }
  let result;
  try {
    result = await finishTurn(input, {}, entry);
  } catch {
    // Fail open.
    return;
  }
  if (result && result.allow === false && result.output) {
    process.stdout.write(JSON.stringify(result.output));
  }
}

if (isEntryScript(import.meta.url)) {
  main().catch(() => {
    // Never block a stop on an unexpected error.
  });
}
