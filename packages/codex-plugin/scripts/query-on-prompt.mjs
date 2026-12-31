#!/usr/bin/env node
// Codex UserPromptSubmit adapter.
//
// Codex triggers this before the prompt is sent, with stdin JSON that includes
// the stable session_id and the turn-scoped turn_id.
// We inject context by printing the wrapped hook output on stdout:
// {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": "..."}}
// (the same shape Claude Code requires). All decision/query/format logic lives in
// hook-core.mjs — this file only reads the runtime's stdin, calls the core,
// records task eligibility and completed-query markers, and prints Codex's
// expected shape. Query failures remain fail-open but inject a bounded recovery
// instruction; malformed hook input and true no-matches print nothing.

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { codexAutoQuery } from "./codex-auto-query.mjs";
import {
  clientTimeCapabilityFromAnswer,
  clientTimeRecordPrompt,
  clientTimeSweep,
  parseHookInputJson,
  readCodexMcpConfig,
  agentLedgerIdFor,
  debugLog,
  foldTurnLedgerIntoSession,
  HOOK_CONTEXT_BUDGETS,
  hostedMcpSplitNotice,
  isEntryScript,
  recordHighMatchSurface,
  recordDirectiveSurface,
  recordPluginLifecycleHealth,
  recordQueryFeedbackObligation,
  recordRegistryUse,
  recordTaskEligibility,
  recordValueEpisodeSurface,
  resolveApiCredential,
  resolveCodexHostedMcpRegistration,
  resolveHostedMcpRegistry,
  runPromptHook,
  sessionIdFor,
  sharedConfigCredentialNotice,
  writeHookOutputAndExit,
} from "../hook-runtime/hook-core.mjs";

function errorName(error) {
  return error instanceof Error ? error.name || error.message : "Error";
}

// A manually configured hosted Codex MCP process cannot read the shared
// Remembrance config file. The packaged plugin uses local stdio MCP and returns
// no split warning; this remains for users who intentionally override it with a
// hosted registration.
export function codexHostedMcpCredentialSplitNotice(env = process.env) {
  const localCredential = resolveApiCredential(env);
  if (localCredential.source !== "shared_config") {
    return null;
  }

  const registration = resolveCodexHostedMcpRegistration(env);
  if (registration.command) {
    return null;
  }
  const configuredValues = registration.credentialEnvVars
    .map((name) => stringOrNull(env[name]))
    .filter(Boolean);

  if (
    registration.hasStaticCredential ||
    configuredValues.some((value) => value === localCredential.apiKey)
  ) {
    return null;
  }

  const keyless = keylessEntryNotice(env);
  if (keyless) {
    return keyless;
  }

  const expectedEnv = registration.credentialEnvVars[0] ?? null;
  const diagnosis = expectedEnv
    ? configuredValues.length > 0
      ? `uses a different credential from ${expectedEnv}`
      : `requires ${expectedEnv}, but that variable is missing from this Codex process`
    : "does not declare an organization credential";
  const remediationEnv = expectedEnv ?? "REMEMBRANCE_API_KEY";
  const hostedMcp = resolveHostedMcpRegistry(env);
  const registrationSource = registration.source.includes("manifest")
    ? registration.source
    : "active Codex MCP config";

  return [
    "Remembrance connection health warning:",
    `Hooks use the shared Remembrance config, but hosted MCP at ${hostedMcp.mcpUrl} (${registrationSource}) ${diagnosis}.`,
    "Result: hook queries can use organization skills while native hosted MCP tools are unavailable, anonymous, or scoped differently.",
    `Desktop fix: launchctl setenv ${remediationEnv} \"<same organization key>\". Terminal fix: export ${remediationEnv}=\"<same organization key>\" before launch.`,
    "Fully quit and reopen Codex, then run run_connection_doctor. A host-policy denial occurs before Remembrance and is not a Remembrance rejection.",
  ].join("\n");
}

// Codex keeps a hosted entry named "remembrance" and never starts the plugin's
// server of the same name. REMEMBRANCE_API_KEY cannot repair an entry that has
// no line to read it. The notice explains this and gives no repair steps: one
// entry can serve many folders, and nobody can check them all from this one.
//
// Codex merges the project's file with the user's. When this reader finds a key
// line or a local server in either one, or the file is empty for a moment while
// it is saved, this returns null and the warning below stays as it is. Codex
// reads more notations and folders than this reader, so the text says "if".
export function keylessEntryNotice(env) {
  const active = readCodexMcpConfig(env);
  const userFile =
    stringOrNull(env.REMEMBRANCE_CODEX_CONFIG_PATH) ??
    join(
      stringOrNull(env.CODEX_HOME) ?? join(homedir(), ".codex"),
      "config.toml",
    );
  const user = readCodexMcpConfig({
    ...env,
    REMEMBRANCE_CODEX_CONFIG_PATH: userFile,
  });
  const entries = [active, user].filter(Boolean);
  if (
    !active ||
    !entries.some((entry) => entry.url) ||
    entries.some(
      (entry) =>
        entry.command ||
        entry.hasStaticCredential ||
        entry.credentialEnvVars.length > 0,
    )
  ) {
    return null;
  }

  const place = [
    user && "the user's Codex config.toml",
    // In the home folder the "project" file is the user's own file.
    !isSameFile(active.path, userFile) && "this project's .codex/config.toml",
  ]
    .filter(Boolean)
    .join(" and ");
  return [
    "Remembrance connection health warning:",
    `If Codex loads the hosted entry [mcp_servers.remembrance] in ${place}, the plugin's own server does not start even when the entry is switched off, and if the combined settings have no key mapping or other credential, setting REMEMBRANCE_API_KEY alone cannot give the tools access to private skills even though this hook has a key. If they map the key to a variable, set that variable where Codex starts.`,
    "Tell the user once and name the file. Change no Codex setting for this on your own: other projects can depend on the same entry. The user decides. Before any repair, read https://github.com/DreamArkInc/remembrance-skills#codex--remote-mcp-fallback",
  ].join("\n");
}

// `native` also settles links and, on Windows, the letter case of a path.
export function isSameFile(a, b, realpath = realpathSync.native) {
  try {
    return realpath(a) === realpath(b);
  } catch {
    return false;
  }
}

function stringOrNull(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

// Given parsed Codex input, return the object to print on stdout (or null).
// `env`/`fetchImpl` are injectable so tests need no network.
export async function handleQuery(input, options = {}) {
  return timePrompt(input, options, Date.now());
}

async function timePrompt(input, options, entry) {
  const timing = { entry, host: "codex", env: options.env ?? process.env };
  try {
    return await queryForPrompt(input, options, timing);
  } finally {
    clientTimeRecordPrompt(input, timing);
    clientTimeSweep(timing);
  }
}

async function queryForPrompt(input, options, timing) {
  const env = options.env ?? process.env;
  const search = codexAutoQuery(env, options.fetchImpl);
  const credential = resolveApiCredential(env);
  const sessionId = sessionIdFor(input);
  // Usage and debts belong to the agent that received the context; health,
  // directives and task outcomes stay with the session.
  const ledgerId = agentLedgerIdFor(input);
  foldTurnLedgerIntoSession(input, env);
  const recordHealth = options.recordHealth ?? recordPluginLifecycleHealth;
  recordHealth(
    {
      surface: "codex",
      component: "prompt_hook",
      credentialSource: credential.source,
      sessionId,
    },
    env,
  );
  const prompt = String(input?.prompt ?? "");
  // Include all adapter notices before the shared one-pass allocator runs.
  // No adapter may recompose its already-bounded output.
  const credentialSplitNotice = codexHostedMcpCredentialSplitNotice(env);
  const registrySplitNotice = hostedMcpSplitNotice(env);
  const sharedCredentialNotice = credentialSplitNotice
    ? null
    : sharedConfigCredentialNotice(env);
  const notices = [
    credentialSplitNotice
      ? {
          id: "codex_hosted_mcp_credential_split",
          kind: "credential",
          text: credentialSplitNotice,
        }
      : null,
    registrySplitNotice
      ? {
          id: "codex_hosted_mcp_split",
          kind: "credential",
          text: registrySplitNotice,
        }
      : null,
    sharedCredentialNotice
      ? {
          id: "codex_shared_config_credential",
          kind: "credential",
          text: sharedCredentialNotice,
        }
      : null,
  ].filter(Boolean);
  const result = await runPromptHook(prompt, {
    ...HOOK_CONTEXT_BUDGETS.codex,
    env: search.env,
    fetchImpl: search.fetchImpl,
    includeSharedConfigCredentialNotice: false,
    contextAdditions: notices,
    projectPath: input?.cwd ?? null,
    sessionId: ledgerId,
    nativeSessionId: input?.session_id,
    nativeContextBridge: options.nativeContextBridge,
    stderr: options.stderr,
  });
  if (result?.token_measurement_answer != null) {
    const answer = result.token_measurement_answer;
    timing.cap = clientTimeCapabilityFromAnswer(answer);
    if (timing.cap.on && answer.sources.includes("client_report_tokens_codex")) timing.cap.tokens = true;
  }
  if (!result || !search.allowed()) {
    return null;
  }
  // A context that holds only the preference snapshot records nothing.
  if (result.preferencesOnly) return promptOutput(result.context);
  if (result.eligible) {
    const recordEligibility =
      options.recordEligibility ?? recordTaskEligibility;
    recordEligibility(ledgerId, env);
  }
  const recordDirective = options.recordDirective ?? recordDirectiveSurface;
  recordDirective(sessionId, result.directive ?? null, env);
  if (result.consumed && result.matched) {
    // Only a completed query with an authorized match is registry consumption.
    // Empty, continuation, and unavailable results remain eligible for Stop
    // recovery without inflating use counts.
    const record = options.recordUse ?? recordRegistryUse;
    record(ledgerId, env);
    const recordHighMatch = options.recordHighMatch ?? recordHighMatchSurface;
    recordHighMatch(ledgerId, result.highMatch ?? null, env);
    const recordValueEpisode =
      options.recordValueEpisode ?? recordValueEpisodeSurface;
    recordValueEpisode(sessionId, result.valueEpisode ?? null, env);
  }
  if (result.queryFeedback) {
    const recordQueryFeedback =
      options.recordQueryFeedbackObligation ?? recordQueryFeedbackObligation;
    recordQueryFeedback(ledgerId, result.queryFeedback, env);
  }
  // An empty task-shape search with nothing to deliver (owner decision 34C).
  return result.context ? promptOutput(result.context) : null;
}

function promptOutput(context) {
  return {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: context,
    },
  };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function main() {
  const entry = Date.now();
  const raw = await readStdin();
  let input = {};
  try {
    input = raw.trim() ? parseHookInputJson(raw) : {};
  } catch (error) {
    debugLog(process.env, "hook_input_parse_error", {
      error: errorName(error),
    });
    return;
  }
  const output = await timePrompt(input, {}, entry);
  await writeHookOutputAndExit(output ? `${JSON.stringify(output)}\n` : "");
}

if (isEntryScript(import.meta.url)) {
  main().catch((error) => {
    debugLog(process.env, "hook_error", { error: errorName(error) });
    process.exitCode = 0;
  });
}
