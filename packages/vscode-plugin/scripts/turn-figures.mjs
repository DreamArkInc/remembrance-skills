// Turns the files that VS Code keeps of one session into figures for our
// reports: how long a use took and, in a Copilot session, how many tokens.
// Only IDs, times and counts leave this module. An unclear figure is missing,
// never zero.
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  clientTimeDestination,
  installedClientVersion,
  readHookStateFile,
  reportIdFromToolResponse,
  responseBodyFromToolResponse,
  sessionHash,
  toolResponseIndicatesFailure,
  usageDir,
  writeHookStateFile,
} from "./hook-core.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FILE_LIMIT = 64 * 1024 * 1024;
const ALLOWED_FILE = /^vscode-figures-[0-9a-f]{16}\.json$/;
// Where the answer of each opening holds what it opened.
const OPENS = { get_skill: "skill", get_resource: "resource", invoke_skill: "skill" };
// The host puts this in the place of a long answer. Our refusals are short.
const SAVED_ANSWER = /^Output too large to read at once \([^)]*\)\. Saved to: /;
// The usage page has a card for the use of a result and one for new skills and lessons.
const CARD = {
  submit_feedback: "use",
  submit_suggestion: "origin",
  propose_skill_idea: "origin",
  submit_private_lesson_candidate: "origin",
};
const BARS_A_TURN = /^(abort|session\.(shutdown|resume|error|context_cleared|journal_link))$/;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const journalTail = (sessionId) => join(sep, "session-state", sessionId, "events.jsonl");
const transcriptTail = (sessionId) => join(sep, "GitHub.copilot-chat", "transcripts", `${sessionId}.jsonl`);
const savedTail = (sessionId) => join(sep, "chatSessions", `${sessionId}.jsonl`);
const savedPath = (transcript, sessionId) => transcript.slice(0, -transcriptTail(sessionId).length) + savedTail(sessionId);

/** "copilot" or "local", or null for a helper, another session type and anything unclear. */
export function sessionType(input, env) {
  const { session_id: id, transcript_path: path, hook_event_name: event, agent_id: helper } = input ?? {};
  if (helper || typeof id !== "string" || !/^[\w-]{8,80}$/.test(id)) return null;
  const names = (tail) => typeof path === "string" && isAbsolute(path) && normalize(path) === path && path.endsWith(tail(id));
  // A Local session names its transcript at every event, but only while a folder is open.
  if (!env.COPILOT_CLI) return names(transcriptTail) ? "local" : null;
  // A Copilot session names its journal at a Stop only.
  return env.COPILOT_CLI === "1" && ((path === undefined && event !== "Stop") || names(journalTail)) ? "copilot" : null;
}

// ---- What the server allowed: one private file per session ----

const allowedFile = (sessionId) => `vscode-figures-${sessionHash(sessionId)}.json`;

/** Whether an "on" answer may be kept for this session: one file lookup. */
export const mayHaveFigures = (sessionId, env) => existsSync(join(usageDir(env), allowedFile(sessionId)));

/** The figures that the server allowed for this session, type and account (`dest`) in the last 24 hours, or null. */
export function allowedFigures({ session_id, type }, dest, env) {
  const kept = readHookStateFile(allowedFile(session_id), { env });
  const age = Date.now() - kept?.at;
  const valid = kept?.v === 1 && kept.type === type && kept.dest === dest && age >= 0 && age < DAY;
  return valid ? { time: kept.time === true, tokens: kept.tokens === true, age } : null;
}

/** Keeps the answer of this prompt's search for `dest`, the account that sent it. "Off" and any change apply at once; `late` keeps nothing new. */
export function keepAllowedFigures(input, response, { env, dest, late = false }) {
  const type = sessionType(input, env);
  if (!type) return;
  const { enabled, sources } = responseBodyFromToolResponse(response)?.token_measurement ?? {};
  const on = (source) => enabled === true && Array.isArray(sources) && sources.includes(source);
  const name = allowedFile(input.session_id);
  const remove = () => {
    const path = join(usageDir(env), name);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) rmSync(path, { force: true });
  };
  if (!on(`plugin_observed_vscode_${type}`)) return remove();
  // A Local session has no count that is proven, so it asks for none.
  const tokens = type === "copilot" && on("client_report_tokens_vscode");
  const kept = allowedFigures({ session_id: input.session_id, type }, dest, env);
  if (!kept?.time || kept.tokens !== tokens) remove();
  else if (kept.age < HOUR) return;
  if (!late && dest) writeHookStateFile(name, { v: 1, dest, type, time: true, tokens, at: Date.now() }, { env });
}

/** Removes the answers that no session can use any more. */
export function sweepAllowedFigures(env) {
  try {
    for (const name of readdirSync(usageDir(env)).filter((entry) => ALLOWED_FILE.test(entry))) {
      const path = join(usageDir(env), name);
      const file = lstatSync(path);
      if (file.isFile() && Date.now() - file.mtimeMs >= DAY) rmSync(path, { force: true });
    }
  } catch {
    // No directory yet, or a file that another hook has just removed.
  }
}

/**
 * The shared hook code renews its sign-in without this client's version, and the server counts no tokens of an unknown one.
 * `dest` becomes the account that a search goes out with: the settings can change before its answer.
 */
export function withClientVersion(fetchImpl) {
  const version = installedClientVersion();
  const send = (url, init) => {
    const [, apiUrl, route] = /^(.*)\/api\/v1\/agent\/(query|principal-sessions)$/.exec(String(url)) ?? [];
    if (route === "query") {
      send.dest = clientTimeDestination({ apiConfiguration: { apiUrl }, credential: { apiKey: init?.headers?.["x-remembrance-api-key"] } });
    }
    const renews = route === "principal-sessions" && version && typeof init?.body === "string";
    return fetchImpl(url, renews ? { ...init, body: init.body.replace('"client_version":"unknown"', `"client_version":"${version}"`) } : init);
  };
  return send;
}

// ---- The files ----

// A Copilot session writes the end of a turn a moment after the Stop hook. A Local one is saved about once a minute.
const WAITS = { copilot: { wait: 10_000, pause: 100 }, local: { wait: 90_000, pause: 1000 } };

/** The figures of the turn that ended at `stop` ms, once its host has written the end. */
export async function finishedFigures({ type, session_id: id, path, stop }, { wait, pause } = WAITS[type]) {
  const local = type === "local";
  const files = local ? [savedPath(path, id), path] : [path];
  const until = Date.now() + wait;
  const look = () => files.map((file) => {
    // A new Local chat has no saved file yet.
    const { mtimeMs, size } = lstatSync(file, { throwIfNoEntry: !local }) ?? {};
    return `${mtimeMs} ${size}`;
  });
  for (let seen; Date.now() < until; await delay(pause)) {
    const now = look();
    if (seen === now[0]) continue;
    const session = local ? readLocalChat(path, id) : readJournal(path, id);
    // A Copilot journal can grow under the read. A Local file that changed since the look is read again.
    if (!session || (local && String(look()) !== String(now))) continue;
    seen = now[0];
    const figures = local ? localFigures(session, stop) : turnFigures(session, stop);
    if (figures) return figures;
  }
  return [];
}

/** What `keep` makes of each line of the host's file that ends in `tail`, or null when the file changed under the read. */
function readLines(path, tail, keep) {
  const named = lstatSync(path);
  // The host's own folder can be a link, but nothing below it.
  const hostFolder = realpathSync(path.slice(0, -tail.length));
  if (!named.isFile() || realpathSync(path) !== join(hostFolder, tail)) throw new Error("file");
  const file = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const { size, ino, dev } = fstatSync(file);
    if (size > FILE_LIMIT) throw new Error("file");
    const bytes = Buffer.alloc(size);
    let read = 0;
    for (let n; read < size && (n = readSync(file, bytes, read, size - read, read)); ) read += n;
    const after = lstatSync(path);
    if (read < size || after.size < size || [named, after].some((f) => f.ino !== ino || f.dev !== dev)) return null;
    const kept = [];
    // A last line without its end is still being written.
    for (let from = 0, to; (to = bytes.indexOf(10, from)) >= 0; from = to + 1) {
      if (to > from) kept.push(keep(JSON.parse(bytes.toString("utf8", from, to))));
    }
    return kept;
  } finally {
    closeSync(file);
  }
}

/** The records of a session's file, which must begin with this session. */
function readRecords(path, tail, sessionId, keep) {
  const rows = readLines(path, tail(sessionId), keep);
  if (rows && (rows[0]?.type !== "session.start" || rows[0].sessionId !== sessionId)) throw new Error("session");
  return rows;
}

/** The records of a Copilot session's journal without its text, or null when the file changed under the read. */
export function readJournal(path, sessionId) {
  const ours = new Map();
  return readRecords(path, journalTail, sessionId, (row) => withoutText(row, ours));
}

const KEPT_IDS = ["sessionId", "hookInvocationId", "hookType", "messageId", "originatingMessageId", "interactionId", "apiCallId", "toolCallId"];

function withoutText({ id, parentId, type, agentId = "", checkpoint, timestamp, data = {} }, ours) {
  const row = { id, parentId, type, agentId, copy: checkpoint === true, cancelled: Boolean(data.cancelled) };
  for (const key of KEPT_IDS) row[key] = data[key];
  if (type === "hook.start") Object.assign(row, { at: data.input?.timestamp, session: data.input?.sessionId });
  if (type === "hook.end") Object.assign(row, { good: data.success === true, blocked: data.output?.decision === "block" });
  if (type === "user.message") row.automatic = Boolean(data.source || data.isAutopilotContinuation);
  if (type === "assistant.message") {
    row.asks = (data.toolRequests ?? []).map((request) => request.toolCallId);
    // Known as ours from the request on, so that a start that is not in the file is noticed.
    for (const { toolCallId, mcpServerName } of data.toolRequests ?? []) {
      if (mcpServerName === "remembrance") ours.set(toolCallId, null);
    }
  }
  if (type === "session.usage_record") {
    const { inputTokens, outputTokens, accounting = {} } = data.usage ?? {};
    Object.assign(row, { inputTokens, outputTokens, usageId: accounting.usageId, source: accounting.sourceSessionId, sequence: accounting.sequence });
  }
  if (type === "tool.execution_start" && data.mcpServerName === "remembrance") {
    const { query_id, result_id, summary_use } = data.arguments ?? {};
    row.ours = { name: data.mcpToolName, args: { query_id, result_id, summary_use: Boolean(summary_use) } };
    ours.set(data.toolCallId, row.ours);
  }
  if (type === "tool.execution_complete") {
    row.end = Date.parse(timestamp);
    const call = ours.get(data.toolCallId);
    if (call) row.call = finishedCall(call, data);
    row.neverBegun = call === null;
  }
  return row;
}

/** What an answer of ours says about an opening, a search or a new report. `ok` is null when nobody can tell how the call ended. */
function finishedCall({ name, args }, { success, result }) {
  const text = String(result?.content ?? "");
  let answer = null;
  try {
    answer = JSON.parse(text);
  } catch {}
  const failed = success === false || toolResponseIndicatesFailure(text);
  const body = answer?.body;
  const held = !(name in OPENS) || (body?.[OPENS[name]] && typeof body[OPENS[name]] === "object");
  const accepted = (answer?.ok === true && held) || answer?.status === "accepted_private_candidate" ||
    (/^get_(skill|resource)$/.test(name) && SAVED_ANSWER.test(text));
  const ok = failed ? false : (success === true && accepted) || null;
  const { query_id: query, result_id: opened } = (name === "invoke_skill" || name === "query_skills" ? body : args) ?? {};
  const created = ok && CARD[name] && (answer?.status === "accepted_private_candidate" || body?.created === true);
  return {
    name, ok, query, result: opened,
    unread: name === "invoke_skill" && !ok,
    summary: args.summary_use,
    listed: name === "query_skills" && Array.isArray(body?.skills) ? body.skills.map((skill) => skill?.result_id) : [],
    report: created ? reportIdFromToolResponse(name, args, [{ type: "text", text }]) : null,
  };
}

// ---- Turns, calls and tokens ----

/** null while the Stop at `stop` ms is not finished in the file. Else the figures of the reports in its turn. */
export function turnFigures(all, stop) {
  const rows = all.filter((row) => !row.copy);
  const at = { ids: new Map(), ends: new Map(), asked: new Map(), begun: new Map(), done: new Map() };
  const note = (map, key, i) => (map.has(key) ? map.get(key).push(i) : map.set(key, [i]));
  rows.forEach((row, i) => {
    note(at.ids, row.id, i);
    if (row.type === "hook.end") note(at.ends, row.hookInvocationId, i);
    if (row.type === "assistant.message") for (const id of row.asks) note(at.asked, id, i);
    if (row.type === "tool.execution_start") note(at.begun, row.toolCallId, i);
    if (row.type === "tool.execution_complete") note(at.done, row.toolCallId, i);
  });
  const [turn, second] = rows.flatMap((row, i) => (isMainStop(row) && row.at === stop ? [turnBefore(rows, at, i)] : []));
  if (!turn || turn.state === "open") return null;
  if (second || !turn.ok || !isWhole(all, rows, at)) return [];

  return figuresOf(finishedCalls(rows, at, turn), turn.start, (call) => ({
    total_tokens: tokensIn(rows, at.asked, turn.from, call.begun),
    u: createHash("sha256").update(turn.origin).digest("hex").slice(0, 12),
  }));
}

/** The figures of the reports in the turn that began at `start` ms. `more` adds what a session type gives besides the time. */
function figuresOf(calls, start, more) {
  const figures = [];
  const longest = { use: 0, origin: 0 };
  for (const call of calls) {
    const card = CARD[call.name];
    if (!call.report || !call.inTurn || card === "use") continue;
    const span = call.end - start;
    if (!count(span) || span < 1 || span > 30 * DAY) continue;
    figures.push({
      report_id: call.report,
      span_ms: span,
      share_ms: Math.max(0, span - longest[card]),
      ...more?.(call),
    });
    longest[card] = Math.max(longest[card], span);
  }
  return figures.length > 32 ? [] : figures;
}

/** No record lost and none twice: every record names an earlier one, and every ID and every call of ours stands there once. */
function isWhole(all, rows, { ids, begun, done }) {
  const earlier = new Set();
  for (const { id, parentId } of all) {
    if (earlier.size && !earlier.has(parentId)) return false;
    earlier.add(id);
  }
  const once = (map, id) => (map.get(id)?.length ?? 0) < 2;
  return ids.size === rows.length && rows.every((row) =>
    !row.neverBegun && (!row.ours || (once(begun, row.toolCallId) && once(done, row.toolCallId))));
}

const isMainStop = (row) => row.type === "hook.start" && row.hookType === "agentStop" && !row.agentId;

/** How the main Stop at `i` ended: "open" while it did not, then "ended" or "blocked", or null when that is not clear. */
function stopState(rows, ends, i) {
  if (!rows[i].hookInvocationId) return null;
  const [end, second] = ends.get(rows[i].hookInvocationId) ?? [];
  if (end === undefined) return "open";
  const { good, hookType, agentId, blocked } = rows[end];
  if (second !== undefined || end < i || !good || hookType !== "agentStop" || agentId || rows[i].session !== rows[0].sessionId) return null;
  return blocked ? "blocked" : "ended";
}

/** The turn that the Stop at `to` ends, proven back through the parents to the prompt that started it. */
function turnBefore(rows, { ids, ends }, to) {
  const { at: stop, parentId } = rows[to];
  const turn = { to, stop, state: stopState(rows, ends, to), ok: false, from: -1 };
  if (turn.state !== "ended") return turn;
  const submits = (row) => row.type === "hook.start" && row.hookType === "userPromptSubmitted" && !row.agentId;
  let origin;
  let from = -1;
  let i = to;
  for (let next = parentId; from < 0 || !submits(rows[i]); next = rows[i].parentId) {
    const place = ids.get(next)?.[0] ?? to;
    if (place >= i) return turn;
    i = place;
    const row = rows[i];
    if (row.agentId) continue;
    if (row.type === "assistant.message") origin ??= row.originatingMessageId;
    if (origin && row.type === "user.message" && row.messageId === origin) from = i;
  }
  // Looked for from the submit on, so that a message without its own is no turn.
  // Only a Stop that a hook blocked lets the same turn go on.
  const foreign = (row, n) => BARS_A_TURN.test(row.type) || (isMainStop(row) && stopState(rows, ends, i + n) !== "blocked") ||
    (row.type === "assistant.message" && !row.agentId && row.originatingMessageId !== origin);
  // Two prompts with one message ID would share one token sum.
  const alone = rows.filter((row) => row.type === "user.message" && row.messageId === origin).length === 1;
  const ok = count(rows[i].at) && count(stop) && alone && !rows[from].automatic && !rows.slice(i, to).some(foreign);
  return { ...turn, ok, from, start: rows[i].at, origin };
}

/** Every call of ours; one without an answer is never done. `inTurn` needs the main agent's request, start and answer in the turn, in this order. */
function finishedCalls(rows, { asked, begun, done }, turn) {
  return rows.flatMap((row, i) => {
    if (row.ours && !done.has(row.toolCallId)) return [{ ...finishedCall(row.ours, {}), inTurn: false, begun: i, done: Infinity }];
    if (!row.call) return [];
    const [a = -1, b = -1] = [asked.get(row.toolCallId), begun.get(row.toolCallId)].map((list) => (list?.length === 1 ? list[0] : -1));
    const inTurn = a > turn.from && a < b && b < i && i < turn.to && ![rows[a], rows[b], row].some((part) => part.agentId) &&
      Boolean(row.interactionId) && rows[a].interactionId === row.interactionId;
    return [{ ...row.call, inTurn, begun: b, done: i, end: row.end }];
  });
}

/** Input plus output of every response in rows[from..cut), or null unless each is proven to be there once. */
function tokensIn(rows, askedAt, from, cut) {
  const inside = (i) => i >= from && i < cut;
  // A helper starts in the turn that asked for it, or both turns are unclear.
  if (rows.some((row, i) => row.type === "subagent.started" && inside(i) !== (askedAt.get(row.toolCallId) ?? []).some(inside))) return null;
  const sequences = new Map();
  const running = new Map();
  const sources = new Map();
  const spent = new Set();
  for (const row of rows.slice(0, from)) {
    if (row.type === "session.usage_record") {
      if ((sources.get(row.source) ?? row.agentId) !== row.agentId) return null;
      sequences.set(row.source, row.sequence);
      sources.set(row.source, row.agentId);
      spent.add(`${row.agentId} ${row.usageId}`);
    }
    if (row.type === "subagent.started") running.set(row.agentId, row);
    if (row.type === "subagent.completed" || row.type === "subagent.failed") running.delete(row.agentId);
  }
  if (running.size) return null;
  const answers = new Map();
  const used = new Set();
  const last = new Map();
  const seen = new Set();
  let sum = 0;
  for (let i = from; i < cut; i += 1) {
    const row = rows[i];
    const { type, agentId } = row;
    if (/^session\.(compaction|truncation|fusion)/.test(type) || type === "subagent.failed" || row.cancelled) return null;
    if (type === "subagent.started") {
      const [ask, second] = askedAt.get(row.toolCallId);
      const { agentId: asker, interactionId } = rows[ask];
      const proven = second === undefined && ask < i && interactionId && interactionId === row.interactionId && (!asker || running.has(asker));
      if (!proven || seen.has(agentId)) return null;
      seen.add(agentId);
      running.set(agentId, row);
    }
    if (type === "subagent.completed") {
      const begun = running.get(agentId);
      if (begun?.toolCallId !== row.toolCallId || begun?.interactionId !== row.interactionId || last.get(agentId)?.asks !== false) return null;
      running.delete(agentId);
    }
    if (type === "assistant.message") {
      if (!row.apiCallId || (agentId && running.get(agentId)?.interactionId !== row.interactionId)) return null;
      const key = `${agentId} ${row.apiCallId}`;
      // One response can be split into several messages.
      const answer = answers.get(key) ?? { asks: false };
      answer.asks ||= row.asks.length > 0;
      answers.set(key, answer);
      last.set(agentId, answer);
    }
    if (type === "session.usage_record") {
      const { inputTokens, outputTokens, source, sequence } = row;
      const key = `${agentId} ${row.usageId}`;
      if (!count(inputTokens) || !count(outputTokens) || !source || used.has(key) || spent.has(key) || (agentId && !running.has(agentId)) ||
        sequence !== (sequences.get(source) ?? 0) + 1 || (sources.get(source) ?? agentId) !== agentId) return null;
      sequences.set(source, sequence);
      sources.set(source, agentId);
      used.add(key);
      sum += inputTokens + outputTokens;
    }
  }
  const whole = !running.size && answers.size === used.size && [...answers.keys()].every((key) => used.has(key)) &&
    new Set(sources.values()).size === sources.size;
  return whole && sum > 0 && sum <= 1_000_000_000 ? sum : null;
}

// ---- A Local session ----

// The host makes the prefix from the name that our server gives, or from its name in the settings, and cuts it short.
const LOCAL_TOOL = /^mcp__?remembrance[-\d]*_(\w+)$/;

/** The new reports in a saved result, each with the time at which the agent sent its call. */
function reportsIn({ toolCallRounds: rounds = [], toolCallResults: answers = {} }) {
  const calls = rounds.flatMap(({ timestamp, toolCalls = [] }) => toolCalls.map((call) => ({ ...call, end: timestamp })));
  return calls.flatMap(({ id, name: tool, end }) => {
    const [, name] = LOCAL_TOOL.exec(tool) ?? [];
    // An ID that stands twice names no answer.
    if (CARD[name] !== "origin" || calls.filter((call) => call.id === id).length > 1) return [];
    // The answer is the first text: what a hook adds stands behind it.
    const content = answers[id]?.content?.find((part) => typeof part.value === "string")?.value;
    return [{ name, end, report: finishedCall({ name, args: {} }, { success: true, result: { content } }).report }];
  });
}

// What stays of a saved request. The host sets each of these as a whole, so a save that is cut short lacks a figure and never changes one.
const SAVED = {
  timestamp: (at) => at,
  modelState: ({ value, completedAt } = {}) => ({ value, completedAt }),
  result: ({ timings, errorDetails, metadata = {} } = {}) => ({
    total: timings?.totalElapsed,
    failed: Boolean(errorDetails),
    reports: reportsIn(metadata),
  }),
};
const savedRequest = (request) => Object.fromEntries(Object.entries(SAVED).map(([key, keep]) => [key, keep(request[key])]));

/** The saved chat after one more line of the host's log: 0 is the whole chat, 1 sets a value, 2 cuts a list at `i` and adds to it, 3 removes a value. */
function replay(chat, { kind, k = [], v, i }) {
  if (kind === 0) return { sessionId: v.sessionId, requests: v.requests.map(savedRequest) };
  const [top, n, key, inside] = k;
  const { requests } = chat;
  if (![1, 2, 3].includes(kind) || top === undefined || top === "sessionId") throw new Error("change");
  if (top !== "requests" || (key !== undefined && !Object.hasOwn(SAVED, key))) return chat;
  if (n === undefined && kind !== 3) {
    const kept = kind === 1 ? 0 : i ?? requests.length;
    if (kept > requests.length) throw new Error("change");
    requests.splice(kept, Infinity, ...(v ?? []).map(savedRequest));
  } else if (key === undefined && kind === 1 && n < requests.length) requests[n] = savedRequest(v);
  else if (key !== undefined && kind !== 2 && inside === undefined) requests[n][key] = SAVED[key](v);
  else throw new Error("change");
  return chat;
}

/**
 * The saved requests of a Local session, and from its transcript only when a turn was asked for and when a new report was begun.
 * null when a file changed under the read.
 */
export function readLocalChat(path, sessionId) {
  const saved = savedPath(path, sessionId);
  let chat = existsSync(saved) ? null : { sessionId, requests: [] };
  if (!chat && !readLines(saved, savedTail(sessionId), (line) => { chat = replay(chat, line); })?.length) return null;
  if (chat.sessionId !== sessionId) throw new Error("session");
  let running = 0;
  const rows = readRecords(path, transcriptTail, sessionId, ({ type, data = {}, timestamp }) => {
    if (type === "tool.execution_start") running += 1;
    if (type === "tool.execution_complete") running -= 1;
    return {
      type, sessionId: data.sessionId, at: Date.parse(timestamp),
      // A helper gets its prompt while the call that started it runs.
      prompt: type === "user.message" && running < 1,
      report: type === "tool.execution_start" && CARD[LOCAL_TOOL.exec(data.toolName)?.[1]] === "origin",
    };
  });
  return rows && { requests: chat.requests, rows };
}

/**
 * The times of the reports in the request of the Stop at `stop` ms, or null while the next save can still finish that request.
 * The start, the report, its answer and the end all stand in the one saved request, so nothing else in the chat can change a time.
 */
export function localFigures({ requests, rows }, stop) {
  const turns = requests.map(({ timestamp: start, modelState: { value, completedAt }, result: { total, failed, reports } }) => {
    const closed = [1, 2, 3].includes(value) && count(completedAt) ? completedAt : Infinity;
    const whole = value === 1 && closed < Infinity && !failed && count(start) && Number.isFinite(total) && total > 0 && start + total <= closed;
    // A round that the host took over from an earlier request lies before the start.
    const calls = reports.map((call) => ({ ...call, inTurn: whole && count(call.end) && start <= call.end && call.end <= closed }));
    return { start, closed, figures: figuresOf(calls, start) };
  });
  const mine = turns.filter((turn) => turn.start <= stop && stop <= turn.closed);
  const figures = mine.flatMap((turn) => turn.figures);
  // A finished request gives its figures also while another one with this Stop still runs.
  if (figures.length || (mine.length && mine.every((turn) => turn.closed < Infinity))) return figures;
  // Without a report since the turn was asked for, and since the last finished request, there is nothing to wait for.
  const asked = rows.findLast((row) => row.prompt && row.at <= stop)?.at ?? 0;
  const from = Math.max(asked, ...turns.map((turn) => turn.closed).filter((closed) => closed < stop));
  return rows.some((row) => row.report && row.at >= from && row.at <= stop) ? null : [];
}
