import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const shared = ["user", "attachment", "api-request-shape", "api-request-blob", "api-request", "assistant"];
const childKinds = new Set(shared);
const historyMarker = /derived|incomplete|compact|collapse|truncat|retry|retried|retries|copy|copied|copies|fork/i;
const forbidden = ["message", "usage", "requestRef", "sourceToolAssistantUUID", "promptId"];
const mainKinds = new Set([...shared, "queue-operation", "atis-latch", "last-prompt", "tools-used", "cost-state", "system"]);
const digest = (id, width) => createHash("sha256").update(id).digest("hex").slice(0, width);
const id = value => typeof value === "string" && value.length > 0;
const invalid = Symbol();
const pending = Symbol();

function requireValue(ok) {
  if (!ok) throw invalid;
}

function units(usage) {
  const thinking = usage?.output_tokens_details?.thinking_tokens;
  const fields = [usage?.input_tokens, usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens,
    usage?.output_tokens, thinking];
  if (!fields.every(n => Number.isSafeInteger(n) && n >= 0) || thinking > usage.output_tokens ||
      (usage.iterations !== undefined && (!Array.isArray(usage.iterations) || usage.iterations.length > 1))) return null;
  return fields;
}

function toolDigest(value) {
  // Lone surrogates would silently become replacement characters when encoded as UTF-8.
  requireValue(id(value) && !/[\uD800-\uDFFF]/u.test(value));
  return digest(value, 64);
}

// Discard everything except links, structural markers and usage at the line boundary.
function record(row, agent) {
  const linked = row.type === "system" && (row.subtype === "turn_duration" || row.subtype === "subagent_file_changes");
  if (agent ? row.type === "data-flow-records" : linked || !mainKinds.has(row.type)) {
    requireValue(agent ? row.agentId === agent : !Object.hasOwn(row, "agentId"));
    requireValue(!forbidden.some(key => Object.hasOwn(row, key)) && !Object.hasOwn(row.toolUseResult ?? {}, "agentId"));
    if (linked) {
      requireValue(id(row.uuid) && id(row.parentUuid));
      return { type: row.type, uuid: row.uuid, parent: row.parentUuid };
    }
    requireValue(typeof row.type === "string" && row.type.trim() && !historyMarker.test(row.type));
    requireValue(!Object.hasOwn(row, "uuid") && !Object.hasOwn(row, "parentUuid"));
    return { type: row.type };
  }
  requireValue((agent ? childKinds : mainKinds).has(row.type));
  if (agent) requireValue(row.agentId === agent && row.toolUseResult?.agentId === undefined);
  if (row.type === "system") requireValue(row.subtype === "stop_hook_summary");
  const result = { type: row.type, uuid: row.uuid, parent: row.parentUuid };
  if (row.type === "user") {
    if (id(row.promptId)) result.hid = digest(row.promptId, 32);
    if (Array.isArray(row.message?.content)) {
      for (const block of row.message.content) {
        if (block?.type !== "tool_result") continue;
        (result.results ??= []).push(toolDigest(block.tool_use_id));
      }
      if (result.results) result.launch = row.sourceToolAssistantUUID;
    }
    const child = row.toolUseResult?.agentId;
    if (child !== undefined) {
      requireValue(id(child) && /^[A-Za-z0-9_-]{1,64}$/.test(child));
      result.child = child;
      result.complete = row.toolUseResult.status === "completed";
      requireValue(result.results?.length === 1 && id(result.launch));
    }
  } else if (row.type === "api-request") {
    requireValue(id(row.id));
    result.request = row.id;
  } else if (row.type === "assistant") {
    const message = row.message;
    requireValue(id(message?.id) && Array.isArray(message.content));
    result.message = message.id;
    result.ref = row.requestRef;
    result.stop = message.stop_reason;
    result.units = units(message.usage);
    result.calls = [];
    for (const [i, block] of message.content.entries()) {
      if (block.type === "tool_use") {
        const key = toolDigest(block.id);
        result.calls.push({ key, u: key.slice(0, 12), last: i === message.content.length - 1 });
      }
    }
  }
  return result;
}

function sameFile(a, b) {
  return b.isFile() && b.nlink === 1 && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function readRecords(path, agent, earliest, check) {
  const before = lstatSync(path);
  check();
  requireValue(sameFile(before, before));
  const file = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const records = [];
  try {
    check();
    requireValue(sameFile(before, fstatSync(file)));
    check();
    const buffer = Buffer.allocUnsafe(65536);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let at = before.size, partial = true, found = false;
    let fragments = [], length = 0;
    function accept(line) {
      const row = JSON.parse(decoder.decode(line));
      check();
      if (found && row.type === "user" && id(row.promptId) && digest(row.promptId, 32) !== earliest) return true;
      const item = record(row, agent);
      if (!agent && item.hid === earliest) found = true;
      records.push(item);
      // A copied prompt can have a new null parent. Only a different prompt ends the scan.
      return false;
    }
    read: while (at > 0) {
      const size = Math.min(at, buffer.length);
      at -= size;
      requireValue(readSync(file, buffer, 0, size, at) === size);
      check();
      let end = size;
      while (end > 0) {
        const lf = buffer.lastIndexOf(10, end - 1);
        if (lf < 0) break;
        if (partial) {
          if (agent && (at + lf + 1 !== before.size)) throw pending;
          partial = false;
        } else {
          const last = buffer.subarray(lf + 1, end);
          check(length + last.length);
          if (accept(fragments.length ? Buffer.concat([last, ...fragments.reverse()]) : last)) break read;
          fragments = [];
          length = 0;
        }
        end = lf;
      }
      if (!partial) {
        length += end;
        check(length);
        fragments.push(Buffer.from(buffer.subarray(0, end)));
      }
      if (!at && !partial) accept(Buffer.concat(fragments.reverse()));
    }
    requireValue(sameFile(before, fstatSync(file)));
    check();
    requireValue(sameFile(before, lstatSync(path)));
    check();
    if (partial || (!agent && !found)) throw pending;
  } finally {
    closeSync(file);
  }
  check();
  records.reverse();
  if (!agent) records.splice(0, records.findIndex(r => r.hid === earliest));
  return records;
}

function chain(rows, responses, mainPrompts) {
  const nodes = new Map();
  const calls = new Map();
  const unmatched = new Map();
  const seen = new Set();
  let previous, turn, active, resumes;
  for (const [index, row] of rows.entries()) {
    row.index = index;
    requireValue(!index || row.parent !== null);
    if (mainPrompts && seen.size && row.type === "user" && !row.results) {
      // Once a child has responded, a plain user row can start work for a later prompt.
      requireValue(mainPrompts.has(row.hid));
      (resumes ??= new Set()).add(row.hid);
    }
    if (row.hid && row.hid !== turn) {
      requireValue(!unmatched.size);
      turn = row.hid;
      active = undefined;
    }
    if (row.type === "user" || row.message || row.parent !== undefined) {
      requireValue(id(row.uuid) && !nodes.has(row.uuid));
      if (row.results) {
        // Even a straight link needs a match. Only the actual issuer can replace the predecessor.
        for (const key of row.results) {
          const issuer = unmatched.get(key);
          requireValue(issuer && (row.launch === undefined || row.launch === issuer.uuid));
          requireValue(row.parent === previous.uuid || row.parent === issuer.uuid);
          unmatched.delete(key);
        }
      } else if (previous) requireValue(row.parent === previous.uuid);
      previous = row;
      nodes.set(row.uuid, row);
    }
    if (row.message) {
      if (row.message !== active) {
        requireValue(!unmatched.size && !seen.has(row.message));
        active = row.message;
        seen.add(active);
      }
      const prior = responses.get(row.message);
      if (prior) requireValue(row.stop && prior.stop && row.units && prior.units &&
        prior.ref === row.ref && row.units.every((n, i) => n === prior.units[i]));
      else responses.set(row.message, row);
      for (const call of row.calls) {
        requireValue(!calls.has(call.u));
        calls.set(call.u, { row, last: call.last });
        unmatched.set(call.key, row);
      }
    }
  }
  if (unmatched.size) throw pending;
  return { rows, nodes, calls, resumes };
}

function inventory(rows, all, until, check) {
  const requests = new Set();
  const responses = new Map();
  let last;
  for (const row of rows) {
    check();
    if (row.request) {
      requireValue(!requests.has(row.request));
      requests.add(row.request);
    }
    if (!row.message) continue;
    requireValue(row.stop && row.units && requests.has(row.ref));
    const other = responses.get(row.ref);
    requireValue(!other || other === row.message);
    responses.set(row.ref, row.message);
    last = row;
    if (row.index <= until) all.set(row.message, row.units);
  }
  if (responses.size < requests.size) throw pending;
  return last;
}

function witness(file, anchor, hid) {
  if (!anchor) throw pending;
  requireValue(anchor.last);
  const call = anchor.row;
  for (let i = call.index + 1; i < file.rows.length; i++) {
    const row = file.rows[i];
    if (row.hid && row.hid !== hid) throw invalid;
    if (!row.message) continue;
    requireValue(row.message !== call.message && row.stop);
    return row;
  }
  throw pending;
}

function windows(path, waits, check) {
  const earliest = waits.reduce((a, b) => a.start <= b.start ? a : b);
  const responses = new Map();
  const main = chain(readRecords(path, null, earliest.hid, check), responses);
  const dir = join(dirname(path), basename(path, ".jsonl"));
  const subdir = join(dir, "subagents");
  const children = new Map();
  const launches = new Map();
  const mainPrompts = new Set();
  for (const row of main.rows) {
    if (row.hid) mainPrompts.add(row.hid);
    if (!row.child) continue;
    const launch = main.nodes.get(row.launch);
    requireValue(row.complete && launch?.calls?.length && launch.index < row.index &&
      !children.has(row.child) && !launches.has(launch.message));
    launches.set(launch.message, row);
    children.set(row.child, { row, launch });
  }
  let names = [];
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  check();
  if (folder) {
    requireValue(folder.isDirectory());
    const subfolder = lstatSync(subdir, { throwIfNoEntry: false });
    check();
    if (subfolder) {
      requireValue(subfolder.isDirectory());
      names = readdirSync(subdir);
      check();
    }
  }
  for (const name of names) {
    if (!name.startsWith("agent-") || !name.endsWith(".jsonl") || children.has(name.slice(6, -6))) continue;
    const info = lstatSync(join(subdir, name));
    check();
    requireValue(info.isFile() && info.mtimeMs < earliest.start);
  }
  for (const [key, child] of children) {
    const file = join(subdir, "agent-" + key + ".jsonl");
    child.file = chain(readRecords(file, key, null, check), responses, mainPrompts);
    const root = child.file.rows.find(r => r.type === "user");
    requireValue(root?.parent === null && root.hid);
    child.hid = root.hid;
  }
  return { main, children, launches };
}

function measure({ main, children, launches }, wait, check) {
  const begin = main.rows.findIndex(row => row.hid === wait.hid);
  if (begin < 0) throw pending;
  const next = main.rows.findIndex((r, i) => i > begin && r.hid && r.hid !== wait.hid);
  requireValue(!main.rows.some((r, i) => next >= 0 && i > next && r.hid === wait.hid));
  const turn = main.rows.slice(begin, next < 0 ? undefined : next);
  const first = turn.find(r => r.calls?.length);
  if (!first) throw pending;
  const totals = new Map();
  let limit, close, target;
  if (wait.deferred) {
    if (next < 0) throw pending;
    close = limit = next - 1;
  } else {
    requireValue(wait.u);
    const matches = Array.from(children.values()).filter(child => child.file.calls.has(wait.u));
    const mainCall = main.calls.get(wait.u);
    if (!mainCall && !matches.length) throw pending;
    requireValue(wait.sub ? !mainCall && matches.length === 1 : mainCall && !matches.length);
    target = matches[0];
    const anchor = target ? { row: target.launch, last: target.launch.calls.at(-1).last } : mainCall;
    requireValue(anchor.row.index >= begin && (next < 0 || anchor.row.index < next));
    requireValue(target || !launches.has(anchor.row.message));
    if (target) requireValue(target.launch.calls.length === 1);
    close = witness(main, anchor, wait.hid).index;
    limit = anchor.row.index;
  }
  const last = inventory(main.rows.slice(begin, close + 1), totals, limit, check);
  if (wait.deferred) requireValue(last?.stop === "end_turn");
  for (const child of children.values()) {
    // A cross-turn resume also affects the new turn, even though the launch falls outside it.
    if (child.file.resumes?.has(wait.hid))
      requireValue(child.launch.index >= begin && (next < 0 || child.launch.index < next));
    if (child !== target && child.launch.index >= begin && child.launch.index < limit)
      requireValue(child.row.index < limit);
    if (child !== target && (child.row.index < begin || child.row.index >= limit)) continue;
    requireValue(!child.file.resumes && child.hid === wait.hid && child.launch.index >= begin);
    let end = Infinity;
    if (child === target) {
      const call = child.file.calls.get(wait.u);
      witness(child.file, call, wait.hid);
      end = call.row.index;
    }
    const final = inventory(child.file.rows, totals, end, check);
    if (final?.stop !== "end_turn" && !(final?.stop === "tool_use" && final.calls.at(-1)?.last)) throw pending;
  }
  let total = 0;
  for (const [input, write, read, output] of totals.values()) total += input + write + read + output;
  requireValue(Number.isSafeInteger(total) && total > 0 && total <= 1_000_000_000);
  check();
  return { total_tokens: total, u: first.calls[0].u };
}

export function readWindowTokens(path, waits, deadline, dropped = new Set(), pause) {
  const figures = waits.map(() => null);
  if (!waits.length) return figures;
  // Reserve time for the synchronous copy, decode and parse of a complete line.
  const check = (bytes = 0) => {
    if (performance.now() + bytes / 524288 >= deadline) {
      pause?.("read-deadline");
      throw pending;
    }
  };
  try {
    check();
    const files = windows(path, waits, check);
    for (const [i, wait] of waits.entries()) {
      try {
        check();
        figures[i] = measure(files, wait, check);
      } catch (error) {
        if (error === invalid) dropped.add(i);
      }
    }
  } catch (error) {
    if (error === invalid || error instanceof SyntaxError) waits.forEach((_, i) => dropped.add(i));
  }
  return figures;
}
