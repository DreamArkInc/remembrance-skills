#!/usr/bin/env node

import { unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  ensureSecureHookDirectory, isEntryScript, parseHookInputJson, readSecureHookFile,
  sessionHash, usageDir, writePrivateHookFile,
} from "./hook-core.mjs";

const feedback = /^mcp__plugin_remembrance_remembrance__(submit_query_feedback|submit_feedback|decline_pending_action)$/;

// Keep only session markers. The original tool arguments stay with Claude.
// Exclusive creation lets concurrent calls share a hold and only one Stop claim it.
function markers(input, env) {
  const id = input?.session_id;
  if (typeof id !== "string" || !id.trim() || input.agent_id != null) return;
  const root = usageDir(env);
  ensureSecureHookDirectory(root);
  const base = join(root, sessionHash(id));
  return { held: base + ".feedback-held", asked: base + ".feedback-asked" };
}

function present(path) {
  try {
    if (readSecureHookFile(path, 1) !== "1") throw new Error("Invalid feedback marker");
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function mark(path) {
  writePrivateHookFile(path, "1", { mode: 0o600, flag: "wx" });
}

export function resetFeedback(input, env) {
  try {
    const paths = markers(input, env);
    if (!paths) return;
    for (const path of Object.values(paths)) {
      if (present(path)) unlinkSync(path);
    }
  } catch {
    // A local state error must not interrupt prompt processing.
  }
}

export function claimFeedback(input, env, alreadyBlocking) {
  if (input?.hook_event_name !== "Stop" || input.stop_hook_active || env.CLAUDE_CODE_ENTRYPOINT !== "cli") return false;
  try {
    const paths = markers(input, env);
    if (!paths) return false;
    const held = present(paths.held);
    // An ordinary contribution reminder can itself request a feedback call.
    if (held || alreadyBlocking) mark(paths.asked);
    return held;
  } catch {
    return false;
  }
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = parseHookInputJson(Buffer.concat(chunks).toString("utf8"));
  if (process.env.CLAUDE_CODE_ENTRYPOINT !== "cli" ||
      input?.hook_event_name !== "PreToolUse" ||
      !["default", "acceptEdits", "plan"].includes(input.permission_mode) ||
      typeof input.tool_name !== "string" || !feedback.test(input.tool_name)) return;
  const paths = markers(input, process.env);
  if (!paths || present(paths.asked)) return;
  try {
    mark(paths.held);
  } catch (error) {
    if (error.code !== "EEXIST" || !present(paths.held)) throw error;
  }
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "Held until the user has the answer. This is not a host denial and needs no acknowledgment. Give the full answer now and end the turn. Remembrance will then request this call.",
    },
  }));
}

if (isEntryScript(import.meta.url)) {
  main().catch(() => {
    // On any input or state error leave the host's permission flow unchanged.
  });
}
