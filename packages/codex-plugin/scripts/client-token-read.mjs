// Counts the tokens of reported work from Codex's own session file: the main agent's turn up to the response that made the
// report. A turn with a helper agent or the automatic reviewer gets no figure. It uses ids, kinds, times and token numbers
// only; no text, path or record value leaves this module. Every unclear case gets no figure.
import { isUtf8 } from "node:buffer";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

const CHUNK = 64 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;
const PARSED_PER_MS = 65_536;
const MAX_TOTAL = 1_000_000_000;
const FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens",
  "reasoning_output_tokens", "total_tokens"];
const TYPES = new Set(["event_msg", "response_item", "token_usage_record", "turn_context", "world_state", "compacted",
  "inter_agent_communication_metadata"]);
const EVENTS = new Set(["task_started", "item_completed", "token_count", "thread_settings_applied", "task_complete"]);
const ITEMS = new Set(["message", "reasoning", "function_call", "function_call_output", "custom_tool_call",
  "custom_tool_call_output", "additional_tools", "agent_message"]);
const OUTPUT_OF = { __proto__: null, function_call_output: "function_call", custom_tool_call_output: "custom_tool_call" };
const MARKERS = ["call_id", "response_id", "turn_id", "root_turn_id", "thread_id", "compaction_response_id",
  "item", "usage", "turn_token_usage"];
const STOP_WORDS = new RegExp("derived|incomplete|compact|collapse|truncat|retry|retried|retries|copy|copied|copies|fork|" +
  "abort|error|fail|cancel|interrupt|roll|session_meta|agent|collab|review|guardian|realtime|" +
  "usage|token|call|output|message|response", "i");
// The objects whose member names are checked for repeats: the line, its payload, and the payload's own objects.
const WATCHED = new Map([["payload", new Map([["item", null], ["usage", null], ["turn_token_usage", null],
  ["guardian", null]])]]);

const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
/**
 * A row's time, or NaN when it is not written as Codex writes it or names a day that does not exist: JavaScript reads
 * 29 February 2026 as 1 March.
 */
function time(value) {
  const at = typeof value === "string" && STAMP.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value.slice(0, 10) ? at : NaN;
}
const digest = (value, width) => createHash("sha256").update(value).digest("hex").slice(0, width);
function need(ok) {
  if (!ok) throw new RangeError();
}
/** The comparison digest of an identity; none for an empty value or one with half of a surrogate pair. */
const id = (value) => typeof value === "string" && value && !/\p{Cs}/u.test(value) ? digest(value, 32) : null;

/**
 * The repeated member names of a line that has already parsed as JSON, in the line's own object and in the objects
 * that WATCHED names under it: { repeated: Set of names, inner: Map of name -> the same for that member's object }.
 * A name counts as the string that it decodes to.
 */
function repeats(text) {
  let i = 0;
  const space = () => {
    while (text.charCodeAt(i) <= 32) i++;
  };
  const string = () => {
    const from = i;
    for (;;) {
      i = text.indexOf('"', i + 1);
      let k = i - 1;
      while (text.charCodeAt(k) === 92) k--;
      if ((i - k) % 2 === 1) return text.slice(from, ++i);
    }
  };
  const value = (watch) => {
    space();
    const c = text[i];
    if (c === '"') return void string();
    if (c === "{") return object(watch);
    if (c === "[") {
      i++;
      space();
      if (text[i] === "]") return void i++;
      for (;;) {
        value(undefined);
        space();
        if (text[i++] === "]") return;
      }
    }
    while (i < text.length && !",}] \t\n\r".includes(text[i])) i++;
  };
  /** `watch`: WATCHED's level for this object (null: its names only), or undefined when this object is not watched. */
  const object = (watch) => {
    const found = watch === undefined ? null : { repeated: new Set(), inner: new Map(), names: new Set() };
    i++;
    space();
    if (text[i] === "}") {
      i++;
      return found;
    }
    for (;;) {
      space();
      const token = string();
      space();
      i++;
      if (!found) value(undefined);
      else {
        const name = token.includes("\\") ? JSON.parse(token) : token.slice(1, -1);
        if (found.names.has(name)) found.repeated.add(name);
        found.names.add(name);
        const next = watch?.has(name) ? watch.get(name) : undefined;
        space();
        const inner = text[i] === "{" ? object(next) : value(undefined);
        if (inner) found.inner.set(name, inner);
      }
      space();
      if (text[i++] === "}") return found;
    }
  };
  space();
  return text[i] === "{" ? object(WATCHED) : { repeated: new Set(), inner: new Map() };
}

function plainMetadata(kind, get) {
  if (typeof kind !== "string" || !kind.trim() || STOP_WORDS.test(kind)) return false;
  const payload = get("payload");
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  // Check every used name for repeats, even after finding a marker.
  let plain = true;
  for (const key of MARKERS) if (get("payload", key) !== undefined) plain = false;
  return plain;
}

/**
 * The values that the rules use from one parsed line, by its kind. A used member, or an object on its path, that occurs
 * twice in its object makes the line unreadable. When a tool began is read only when `began` is called.
 */
function record(o, names) {
  const get = (...path) => {
    let at = names;
    for (const name of path) {
      if (!at) break;
      need(!at.repeated.has(name));
      at = at.inner.get(name);
    }
    const own = (v, name) => v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, name);
    return path.reduce((v, name) => (own(v, name) ? v[name] : undefined), o);
  };
  const t = get("type");
  const r = { t, at: time(get("timestamp")) };
  let known = TYPES.has(t);
  if (t === "event_msg") {
    r.p = get("payload", "type");
    known = EVENTS.has(r.p);
    if (known || r.p === "raw_response_completed") r.turn = id(get("payload", "turn_id"));
    if (r.p === "task_started") {
      // What leaves the computer for a turn: one short hash that groups its reports, and no part of `id`'s digest.
      if (r.turn) r.u = digest("remembrance codex turn count\n" + get("payload", "turn_id"), 12);
    } else if (r.p === "item_completed") {
      r.item = get("payload", "item", "type");
      r.thread = id(get("payload", "thread_id"));
      if (r.item === "McpToolCall") {
        r.iid = id(get("payload", "item", "id"));
        r.began = () => get("payload", "started_at_ms");
      }
      r.sign = r.item === "SubAgentActivity" || r.item === "CollabAgentToolCall";
    } else if (r.p === "raw_response_completed" && get("payload", "guardian")) {
      // The automatic reviewer's response names the turn whose step it reviewed.
      known = r.sign = true;
      r.turn = id(get("payload", "guardian", "parent_turn_id"));
    }
  } else if (t === "response_item") {
    r.p = get("payload", "type");
    known = ITEMS.has(r.p);
    if (isCall(r) || OUTPUT_OF[r.p]) r.call = id(get("payload", "call_id"));
  } else if (t === "token_usage_record") {
    [r.turn, r.root, r.thread, r.rid] = ["turn_id", "root_turn_id", "thread_id", "response_id"]
      .map((key) => id(get("payload", key)));
    r.usage = numbers(get, "usage");
    r.tu = numbers(get, "turn_token_usage");
  } else if (t === "compacted") r.comp = id(get("payload", "compaction_response_id"));
  if (!known) r.plain = plainMetadata(t === "event_msg" || t === "response_item" ? r.p : t, get);
  return r;
}

const isCall = (r) => r.t === "response_item" && (r.p === "function_call" || r.p === "custom_tool_call");
const isStart = (r) => r.t === "event_msg" && r.p === "task_started";
const isComplete = (r) => r.t === "event_msg" && r.p === "task_complete";
const isUsage = (r) => r.t === "token_usage_record";
const done = (r, kind) => r.t === "event_msg" && r.p === "item_completed" && r.item === kind;

/** One usage vector as its six numbers, or null when they do not fit together. */
function numbers(get, name) {
  const [input, cached, written, output, reasoning, total] = FIELDS.map((key) => get("payload", name, key));
  const u = [input, cached, written, output, reasoning, total];
  return u.every((n) => Number.isSafeInteger(n) && n >= 0) && cached <= input && reasoning <= output && written === 0 &&
    total === input + output ? u : null;
}

/**
 * The text of a line up to its last whole member, with all that is open there closed: what can be read of an unfinished
 * line. A complete line stays as it is.
 */
function closed(text) {
  let open = "";
  let quoted = false;
  let value = false;
  let end = 0;
  let rest = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"') {
      quoted = !quoted;
      if (value && !quoted) [end, rest] = [i + 1, open];
    } else if (!quoted && "{}[],:".includes(c)) {
      value = c === ":";
      if (value) continue;
      if (c === "{") open = "}" + open;
      else if (c === "[") open = "]" + open;
      else if (c !== ",") open = open.slice(1);
      [end, rest] = [c === "," ? i : i + 1, open];
    }
  }
  return text.slice(0, end) + rest;
}

/**
 * One line: UTF-8 JSON with no used member repeated, else the file cannot be used. Only the text after the file's last
 * newline (`cut`) may be unfinished. It then has no row, but the read has no figure when it already shows a helper or the
 * reviewer: the turn that it names can still be missing.
 */
function look(line, cut) {
  const text = line.toString("utf8");
  const whole = cut ? closed(text) : text;
  if (cut && !whole) return null;
  const r = record(JSON.parse(whole), repeats(whole));
  if (whole !== text) {
    need(!r.sign);
    return null;
  }
  need(isUtf8(line));
  r.cut = cut;
  return r;
}

/**
 * The rows of a regular file from its end back to the first one that `last` accepts, oldest first. A last line without
 * a newline is skipped while its text is unfinished. A complete one can take a figure away like every other line, but no
 * count ends with it.
 */
function rowsOf(path, deadline, last) {
  // Nothing can interrupt the parsing of a line, so its time is reserved first.
  const check = (bytes) => need(performance.now() + bytes / PARSED_PER_MS < deadline);
  const before = lstatSync(path);
  need(before.isFile());
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    need(opened.isFile() && opened.ino === before.ino && opened.dev === before.dev);
    const rows = [];
    const chunk = Buffer.allocUnsafe(CHUNK);
    // The current line's later bytes, read so far. The first line is the text after the file's last newline, often empty.
    let parts = [];
    let length = 0;
    let cut = true;
    const emit = (piece) => {
      check(length + piece.length);
      const r = look(parts.length ? Buffer.concat([piece, ...parts.reverse()]) : piece, cut);
      parts = [];
      length = 0;
      cut = false;
      if (r) rows.push(r);
      return r && last(r);
    };
    for (let pos = opened.size; pos > 0;) {
      const n = Math.min(CHUNK, pos);
      pos -= n;
      need(opened.size - pos <= MAX_BYTES);
      need(readSync(fd, chunk, 0, n, pos) === n);
      check(0);
      // Newlines found forwards, then taken backwards: a backward byte search is several times slower on macOS.
      const at = [];
      for (let i = chunk.indexOf(10); i >= 0 && i < n; i = chunk.indexOf(10, i + 1)) at.push(i);
      let end = n;
      for (let k = at.length - 1; k >= 0; k--) {
        if (emit(chunk.subarray(at[k] + 1, end))) return rows.reverse();
        end = at[k];
      }
      if (end > 0) {
        length += end;
        parts.push(Buffer.from(chunk.subarray(0, end)));
      }
    }
    emit(Buffer.alloc(0));
    return rows.reverse();
  } finally {
    closeSync(fd);
  }
}

/** Checks one more response of a turn against the turn's running total. Returns the new running total. */
function follows(sum, r) {
  need(r.rid && r.thread && r.usage && r.tu && Number.isFinite(r.at));
  need(!sum || r.at >= sum.at);
  need(r.tu.every((n, i) => n === r.usage[i] + (sum ? sum.tu[i] : 0)));
  return r;
}

/**
 * The checks over rows[0..to] of a turn, which begin at its start. Returns the places of the responses, and whether a call
 * is still open.
 */
function structure(rows, to) {
  const usage = [];
  const calls = new Map();
  const markers = new Set();
  let open = 0;
  let sum = null;
  let mark = null;
  for (let i = 1; i <= to; i++) {
    const r = rows[i];
    need(r.plain !== false && !isStart(r) && !(isComplete(r) && i !== to));
    if (isUsage(r)) {
      need(r.turn === rows[0].turn && r.root === r.turn && (!sum || r.thread === sum.thread));
      sum = follows(sum, r);
      usage.push(i);
      mark = r;
    } else if (r.t === "compacted") {
      need(sum && sum.rid === r.comp);
      mark = r;
    } else if (isCall(r)) {
      need(r.call && !calls.has(r.call));
      calls.set(r.call, { kind: r.p, i, open: true });
      open++;
    } else if (r.t === "response_item" && OUTPUT_OF[r.p]) {
      const c = calls.get(r.call);
      need(c?.open && c.kind === OUTPUT_OF[r.p] && usage.at(-1) > c.i);
      c.open = false;
      open--;
    } else if (done(r, "McpToolCall")) need(open);
    else if (done(r, "ContextCompaction")) {
      need(mark?.t === "compacted" && !markers.has(mark));
      markers.add(mark);
    }
  }
  need(usage.length);
  return { usage, open: open > 0 };
}

/**
 * The response that made a report: the first one that is recorded after the last call before the report's completion.
 * A fast tool completes before its response is recorded. Every call still open at the completion belongs to that response.
 * A direct call's completion has the call's own id, so that call must be open. One from inside a program has an id of its
 * own, so a program must be open. A program can hand back control while its tool still runs: a tool that began before the
 * response's first call belongs to an earlier program.
 */
function reporting(rows, hit) {
  const call = rows.findLastIndex((r, i) => i < hit && isCall(r));
  const made = rows.findIndex((r, i) => i > call && isUsage(r));
  need(call > 0 && made >= 0 && !rows.slice(call, made).some((r) => isStart(r) || isComplete(r)));
  const prior = rows.findLastIndex((r, i) => i < call && isUsage(r));
  const open = new Map();
  const closed = new Set();
  for (let i = 0; i < hit; i++) {
    if (isCall(rows[i])) open.set(rows[i].call, i);
    else if (rows[i].t === "response_item" && OUTPUT_OF[rows[i].p] && open.delete(rows[i].call)) closed.add(rows[i].call);
  }
  const { iid, thread } = rows[hit];
  need(thread === rows[made].thread);
  const began = rows[hit].began();
  const first = rows.findIndex((r, i) => i > prior && isCall(r));
  need(Number.isSafeInteger(began) && began >= rows[first].at);
  need(open.size && [...open.values()].every((i) => i > prior) && !closed.has(iid) &&
    (open.has(iid) || [...open.values()].some((i) => rows[i].p === "custom_tool_call")));
  // It can also begin the tool after it handed back control. The agent asks for such a program's result with a plain call,
  // so an earlier program and a plain call after the report leave open which program made it.
  const next = rows.findIndex((r, i) => i > hit && isStart(r));
  need(open.has(iid) || !rows.slice(0, first).some((r) => r.p === "custom_tool_call") ||
    !rows.slice(hit, next < 0 ? rows.length : next).some((r) => r.p === "function_call"));
  return made;
}

/** The response ids that a compaction names: these responses only shortened the history. */
const compactions = (rows) => new Set(rows.filter((r) => r.t === "compacted").map((r) => r.comp));

/** The last response of a finished turn, without a compaction after it. No work may follow it without a record. */
function finalResponse(rows, usage, complete) {
  const shortened = compactions(rows.slice(0, complete));
  const final = usage.findLast((i) => !shortened.has(rows[i].rid));
  need(final !== undefined &&
    !rows.slice(final + 1, complete).some((r) => r.t === "response_item" && r.p !== "additional_tools"));
  return final;
}

function session(path, reports, deadline) {
  need(reports.every((r) => Number.isSafeInteger(r.start)));
  // The read ends at the turn whose time record is the oldest. Without that turn's start there is no figure at all; a
  // later turn without its start has none itself.
  const oldest = Math.min(...reports.map((r) => r.start));
  const missing = new Set(reports.filter((r) => r.start === oldest).map((r) => r.hid));
  const main = rowsOf(path, deadline, (r) => isStart(r) && missing.delete(r.turn) && !missing.size);
  need(!missing.size);
  const seen = new Set();
  const twice = new Set();
  for (const r of main) if (isUsage(r)) (seen.has(r.rid) ? twice : seen).add(r.rid);

  return ({ hid, start, u, deferred }) => {
    const starts = main.flatMap((r, i) => (isStart(r) && r.turn === hid ? [i] : []));
    need(starts.length === 1);
    const from = starts[0];
    const next = main.findIndex((r, i) => i > from && isStart(r));
    // One sign of a helper or the reviewer is enough, whatever its time: inside the turn, or naming this turn or none.
    need(!main.some((r, i) => r.sign && (!r.turn || r.turn === hid || (i > from && (next < 0 || i < next)))));
    const rows = main.slice(from);
    const complete = rows.findIndex((r) => isComplete(r) && r.turn === hid);
    const own = complete < 0 ? rows : rows.slice(0, complete + 1);

    // Where the count ends: the reporting response, or the end of a turn that is reported as a whole.
    let to = complete;
    let last;
    if (!deferred) {
      const hits = own.flatMap((r, i) => (done(r, "McpToolCall") && r.turn === hid && r.iid?.slice(0, 12) === u ? [i] : []));
      need(hits.length === 1);
      last = reporting(own, hits[0]);
      to = Math.max(last, hits[0]);
    }
    need(to > 0 && !own[to].cut);
    const { usage, open } = structure(own, to);
    if (deferred) {
      need(!open);
      last = finalResponse(own, usage, to);
      need(own[to].at >= own[last].at);
    }
    // A time record that began after a response or a call of the turn is not from the turn's first prompt: earlier reports
    // are unknown. Only the compaction with which Codex can open a turn comes before the prompt's hook.
    const shortened = compactions(own.slice(0, to + 1));
    need(!own.slice(0, to + 1).some((r) => (isCall(r) || (isUsage(r) && !shortened.has(r.rid))) && !(r.at >= start)));
    need(!usage.some((i) => i <= last && twice.has(own[i].rid)));

    // The turn's running total, which structure() has checked against every response.
    const total = own[last].tu.at(-1);
    need(own[0].u && total > 0 && total <= MAX_TOTAL);
    return { total_tokens: total, u: own[0].u };
  };
}

/**
 * One figure or null for each report of the main agent: { hid, start, u, deferred } names the turn, when its time record
 * began, the reporting call, and whether the report is about the whole turn. `deadline` is a performance.now() time.
 */
export function readCodexTurns(path, reports, deadline) {
  try {
    const count = session(path, reports, deadline);
    return reports.map((report) => {
      if (performance.now() >= deadline) return null;
      try {
        const figure = count(report);
        return performance.now() < deadline ? figure : null;
      } catch {
        return null;
      }
    });
  } catch {
    return reports.map(() => null);
  }
}
