// Codex token windows, read once at the main Stop from Codex's main session file.
// Identities are hashed on read; no text, path or record value leaves this module.
// A window gets { total_tokens, u } or null; every unclear case is null.
import { isUtf8 } from "node:buffer";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

const CHUNK = 64 * 1024;
const BIG = 262_144;
const MAX_TOTAL = 1_000_000_000;
const FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens",
  "reasoning_output_tokens", "total_tokens"];
const TYPES = new Set(["event_msg", "response_item", "token_usage_record", "turn_context", "world_state", "compacted",
  "inter_agent_communication_metadata"]);
const EVENTS = new Set(["task_started", "item_completed", "token_count", "thread_settings_applied", "task_complete"]);
const ITEMS = new Set(["message", "reasoning", "function_call", "function_call_output", "custom_tool_call",
  "custom_tool_call_output", "additional_tools", "agent_message"]);
const OUTPUT_OF = { function_call_output: "function_call", custom_tool_call_output: "custom_tool_call" };
const CALLS = new Set(["function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output"]);
const MARKERS = ["call_id", "response_id", "turn_id", "root_turn_id", "thread_id", "compaction_response_id",
  "item", "usage", "turn_token_usage"];
const STOP_WORDS = new RegExp("derived|incomplete|compact|collapse|truncat|retry|retried|retries|copy|copied|copies|fork|" +
  "abort|error|fail|cancel|interrupt|roll|session_meta|agent|collab|review|guardian|realtime|" +
  "usage|token|call|output|message|response", "i");
// The objects whose member names are checked for repeats: the line, its payload, and the payload's item and usage vectors.
const WATCHED = new Map([["payload", new Map([["item", null], ["usage", null], ["turn_token_usage", null]])]]);

class Deadline extends Error {}
class Unreadable extends Error {}
class Large extends Error {}
/** The comparison digest of an identity; none for an empty value or one with half of a surrogate pair. */
const id = (value) => typeof value === "string" && value && !/\p{Cs}/u.test(value)
  ? createHash("sha256").update(value).digest("hex").slice(0, 32) : null;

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
 * twice in its object makes the line unreadable.
 */
function record(o, names) {
  const get = (...path) => {
    let at = names;
    for (const name of path) {
      if (!at || at.repeated.has(name)) {
        if (at) throw new Unreadable();
        break;
      }
      at = at.inner.get(name);
    }
    const own = (v, name) => v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, name);
    return path.reduce((v, name) => (own(v, name) ? v[name] : undefined), o);
  };
  const t = get("type");
  const r = { t };
  if (t === "event_msg") {
    r.p = get("payload", "type");
    if (r.p === "task_started" || r.p === "task_complete") r.turn = id(get("payload", "turn_id"));
    if (r.p === "item_completed") {
      r.item = get("payload", "item", "type");
      if (r.item === "McpToolCall") r.iid = id(get("payload", "item", "id"));
    }
  } else if (t === "response_item") {
    r.p = get("payload", "type");
    if (CALLS.has(r.p)) r.call = id(get("payload", "call_id"));
  } else if (t === "token_usage_record") {
    [r.turn, r.root, r.thread, r.rid] = ["turn_id", "root_turn_id", "thread_id", "response_id"]
      .map((key) => id(get("payload", key)));
    for (const key of FIELDS) {
      get("payload", "usage", key);
      get("payload", "turn_token_usage", key);
    }
    r.usage = get("payload", "usage");
    r.tu = get("payload", "turn_token_usage");
  } else if (t === "compacted") r.comp = id(get("payload", "compaction_response_id"));
  const known = t === "event_msg" ? EVENTS.has(r.p) : t === "response_item" ? ITEMS.has(r.p) : TYPES.has(t);
  if (!known) r.plain = plainMetadata(t === "event_msg" || t === "response_item" ? r.p : t, get);
  return r;
}

/** One complete line of at most 262,144 bytes: UTF-8 JSON with no used member repeated, else the whole read is unreadable. */
function look(line) {
  if (!isUtf8(line)) throw new Unreadable();
  const text = line.toString("utf8");
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    throw new Unreadable();
  }
  return record(o, repeats(text));
}

/**
 * Complete lines from the end of a regular file backwards; a last line without a newline is skipped, whatever its
 * length. `visit(buffer)` returns true to stop. A complete line over 262,144 bytes (its newline not counted) ends the
 * read with Large as soon as the bytes read pass that size; none of it is parsed. Null when the file is not readable.
 */
function scanBack(path, deadline, visit) {
  const before = lstatSync(path);
  if (!before.isFile()) return null;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) return null;
    const chunk = Buffer.allocUnsafe(CHUNK);
    let pos = opened.size;
    // The current line's later bytes, read so far; none before the file's last newline is found.
    let parts = [];
    let length = 0;
    let started = false;
    const emit = (piece) => {
      if (length + piece.length > BIG) throw new Large();
      const line = parts.length ? Buffer.concat([piece, ...parts]) : piece;
      parts = [];
      length = 0;
      return visit(line);
    };
    while (pos > 0) {
      const n = Math.min(CHUNK, pos);
      pos -= n;
      if (readSync(fd, chunk, 0, n, pos) !== n) return null;
      // Newlines found forwards, then taken backwards: a backward byte search is several times slower on macOS.
      const at = [];
      for (let i = chunk.indexOf(10); i >= 0 && i < n; i = chunk.indexOf(10, i + 1)) at.push(i);
      let end = n;
      for (let k = at.length - 1; k >= 0; k--) {
        const i = at[k];
        if (!started) started = true;
        else if (emit(chunk.subarray(i + 1, end))) return true;
        end = i;
      }
      if (started && end > 0) {
        length += end;
        if (length > BIG) throw new Large();
        parts.unshift(Buffer.from(chunk.subarray(0, end)));
      }
      if (performance.now() > deadline) throw new Deadline();
    }
    if (started) emit(Buffer.alloc(0));
    return true;
  } finally {
    closeSync(fd);
  }
}

const isStart = (r) => r.t === "event_msg" && r.p === "task_started";
const isComplete = (r) => r.t === "event_msg" && r.p === "task_complete";
const isUsage = (r) => r.t === "token_usage_record";
const done = (r, kind) => r.t === "event_msg" && r.p === "item_completed" && r.item === kind;

function classes(u) {
  if (!u || typeof u !== "object" || !FIELDS.every((k) => Number.isSafeInteger(u[k]) && u[k] >= 0)) return false;
  return u.cached_input_tokens <= u.input_tokens && u.reasoning_output_tokens <= u.output_tokens &&
    u.cache_write_input_tokens === 0 && u.total_tokens === u.input_tokens + u.output_tokens;
}
const same = (a, b) => a && typeof a === "object" && FIELDS.every((k) => a[k] === b[k]);
const plus = (a, b) => Object.fromEntries(FIELDS.map((k) => [k, a[k] + b[k]]));

/**
 * The turn's structure checks over recs[from..to] (one turn's range, both ends included).
 * Returns the usage indices, the calls and the thread, or null.
 */
function structure(recs, from, to, { turn, root }) {
  const usage = [];
  const calls = new Map();
  const markers = new Set();
  let prev = null;
  let mark = -1;
  let tid = null;
  for (let i = from; i <= to; i++) {
    const r = recs[i];
    if (r.plain === false) return null;
    if (r.plain) continue; // Leave response items in recs for finalResponse.
    if (isStart(r) && i !== from) return null;
    if (isComplete(r) && i !== to) return null;
    if (isUsage(r)) {
      if (r.turn !== turn || r.root !== root || !r.thread || (tid && r.thread !== tid) || !r.rid) return null;
      tid = r.thread;
      if (!classes(r.usage) || !same(r.tu, prev ? plus(prev, r.usage) : r.usage)) return null;
      prev = r.tu;
      usage.push(i);
      mark = i;
    } else if (r.t === "compacted") {
      if (!usage.length || recs[usage.at(-1)].rid !== r.comp) return null;
      mark = i;
    } else if (r.t === "response_item" && (r.p === "function_call" || r.p === "custom_tool_call")) {
      if (!r.call || calls.has(r.call)) return null;
      calls.set(r.call, { kind: r.p, i, out: -1 });
    } else if (r.t === "response_item" && OUTPUT_OF[r.p]) {
      const c = calls.get(r.call);
      if (!c || c.kind !== OUTPUT_OF[r.p] || c.out >= 0 || !(usage.at(-1) > c.i)) return null;
      c.out = i;
    } else if (done(r, "McpToolCall")) {
      if (![...calls.values()].some((c) => c.out < 0)) return null;
    } else if (done(r, "ContextCompaction")) {
      if (mark < 0 || recs[mark].t !== "compacted" || markers.has(mark)) return null;
      markers.add(mark);
    }
  }
  return { usage, calls, thread: tid };
}

/** No response item but additional_tools after the last counted record and before task_complete. */
function finalResponse(recs, cutoff, complete) {
  for (let i = cutoff + 1; i < complete; i++) {
    if (recs[i].t === "response_item" && recs[i].p !== "additional_tools") return false;
  }
  return true;
}

/** One window over the main records; returns { usage records, u } or null. */
function evaluate(recs, w) {
  const starts = [];
  recs.forEach((r, i) => isStart(r) && r.turn === w.hid && starts.push(i));
  if (starts.length !== 1) return null;
  const s = starts[0];
  const complete = recs.findIndex((r, i) => i > s && isComplete(r) && r.turn === w.hid);
  const turnEnd = complete < 0 ? recs.length - 1 : complete;
  let end = complete;
  if (!w.deferred) {
    const hits = [];
    for (let i = s + 1; i <= turnEnd; i++) {
      if (!done(recs[i], "McpToolCall")) continue;
      if (recs[i].iid?.slice(0, 12) === w.anchor) hits.push(i);
    }
    if (hits.length !== 1) return null;
    end = hits[0];
  }
  if (end < 0) return null;
  const checked = structure(recs, s, end, { turn: w.hid, root: w.hid });
  if (!checked || !checked.usage.length) return null;
  const calls = [...checked.calls.values()];
  const open = calls.filter((c) => c.out < 0);
  let counted;
  if (w.deferred) {
    const named = new Set();
    for (let i = s; i <= end; i++) if (recs[i].t === "compacted") named.add(recs[i].comp);
    const cutoff = checked.usage.findLast((i) => !named.has(recs[i].rid));
    if (open.length || cutoff === undefined || !finalResponse(recs, cutoff, end)) return null;
    counted = checked.usage.filter((i) => i <= cutoff);
  } else {
    const ra = checked.usage.at(-1);
    const before = checked.usage.at(-2) ?? s;
    if (!open.length || !open.every((c) => c.i > before && c.i < ra)) return null;
    if ([...checked.calls.entries()].some(([key, c]) => c.kind === "function_call" && key.slice(0, 12) === w.anchor && c.out >= 0))
      return null;
    counted = checked.usage;
  }
  // Helper-agent work anywhere from the measured turn's start to the end of the read withholds the window:
  // either helper marker, SubAgentActivity or the older tools' CollabAgentToolCall.
  if (recs.some((r, i) => i > s && (done(r, "SubAgentActivity") || done(r, "CollabAgentToolCall")))) return null;
  const [first] = checked.calls.keys();
  return first ? { usage: counted.map((i) => recs[i]), u: first.slice(0, 12) } : null;
}

/**
 * Codex token figures for the main reports of one Stop.
 * windows: [{ hid, deferred, anchor }], hid = the time report's 32-hex turn identity, anchor = 12 hex of the report's tool_use_id.
 * first: the hid of the earliest measured turn of the hand-off; the read ends at its start, and gives nothing when it never
 * meets it. Without it, the read ends once every window's start has been read.
 * Returns, per window in order, { total_tokens, u } or null. A large record, an unreadable line or the deadline before the
 * read ends gives null for every window.
 */
export function readCodexWindows({ transcriptPath, windows, deadline, first }) {
  const none = windows.map(() => null);
  try {
    const needed = new Set(windows.map((w) => w.hid));
    const recs = [];
    let reached = false;
    const scanned = scanBack(transcriptPath, deadline, (line) => {
      const r = look(line);
      if (performance.now() > deadline) throw new Deadline();
      recs.push(r);
      if (!isStart(r)) return false;
      if (first) return (reached = r.turn === first);
      needed.delete(r.turn);
      return needed.size === 0;
    });
    if (!scanned || (first && !reached)) return none;
    recs.reverse();
    const results = windows.map((w) => evaluate(recs, w));
    // One response per response_id over every usage record of the read.
    const seen = new Map();
    for (const r of recs) if (isUsage(r)) seen.set(r.rid, (seen.get(r.rid) ?? 0) + 1);
    if (performance.now() > deadline) return none;
    return results.map((result) => {
      if (!result || result.usage.some((r) => seen.get(r.rid) > 1)) return null;
      const sum = result.usage.reduce((n, r) => n + r.usage.input_tokens + r.usage.output_tokens, 0);
      return sum > 0 && sum <= MAX_TOTAL ? { total_tokens: sum, u: result.u } : null;
    });
  } catch {
    return none;
  }
}
