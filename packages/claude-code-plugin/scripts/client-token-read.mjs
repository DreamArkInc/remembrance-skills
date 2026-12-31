// Counts the tokens of reported work from Claude Code's own session records: the user's request up to the reporting
// call, with the responses that its helper agents had finished by then. It uses times, ids, kinds and token numbers
// only. Whatever it cannot place without doubt gets no figure.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const MAX_BYTES = 64 * 1024 * 1024;
const CHUNK = 1024 * 1024;
const linkedKinds = new Set(["user", "assistant", "attachment"]);
const linkedSystem = new Set(["stop_hook_summary", "turn_duration", "subagent_file_changes"]);
// A command such as /clear or /context runs on this machine. It can share its prompt id with the prompt behind it.
const linkedInMain = new Set(["api_error", "informational", "local_command"]);
const plainKinds = new Set(["api-request-shape", "api-request-blob", "api-request", "queue-operation", "atis-latch",
  "last-prompt", "tools-used", "cost-state", "data-flow-incomplete"]);
const helperCall = /^(Agent|Task)$/;
const historyMarker = /derived|incomplete|compact|collapse|truncat|retry|retried|retries|copy|copied|copies|fork/i;
const foreign = ["uuid", "parentUuid", "message", "usage", "requestRef", "sourceToolAssistantUUID", "promptId"];
const digest = (id, width) => createHash("sha256").update(id).digest("hex").slice(0, width);
const text = value => typeof value === "string" && value.length > 0;
const isId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

function requireValue(ok) {
  if (!ok) throw new RangeError();
}

function units(usage) {
  const thinking = usage?.output_tokens_details?.thinking_tokens;
  const fields = [usage?.input_tokens, usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens,
    usage?.output_tokens];
  if (![...fields, thinking].every(n => Number.isSafeInteger(n) && n >= 0) || thinking > usage.output_tokens ||
      (usage.iterations !== undefined && (!Array.isArray(usage.iterations) || usage.iterations.length > 1))) return null;
  return fields.reduce((a, b) => a + b);
}

// The helpers or commands that a notice names, the call that gave the first one its work, and whether it finished. A
// helper's own words follow the summary, so only the lines before it count. A helper that failed or was stopped has no
// finished work to show.
const noticeLines = new RegExp("^<task-notification>\\s*<task-id>[A-Za-z0-9_-]{1,64}</task-id>" +
  "(?:\\s*<tool-use-id>([^<\\s]+)</tool-use-id>)?(?:\\s*<output-file>[^<]*</output-file>)?(?:\\s*<status>([^<]*)</status>)?");
function readNotice(origin, content) {
  if (origin?.kind === "peer")
    return { ids: isId(origin.senderTaskId) ? [origin.senderTaskId] : [], finished: Boolean(origin.handback) };
  if (origin?.kind !== "task-notification") return { ids: [], finished: false };
  const lines = typeof content === "string" && content.indexOf("<task-notification>", 1) < 0 && noticeLines.exec(content);
  if (!lines) return { ids: [], finished: true };
  const ids = Array.from(content.split("<summary>", 1)[0].matchAll(/<task-id>([^<]*)/g), ([, id]) => id);
  return { ids, call: lines[1], finished: ids.length > 1 || !["failed", "killed", "stopped"].includes(lines[2]) };
}

// Keep links, times, ids and token numbers of one row, and mark a row that the count cannot rely on.
function record(row, agent, hid, self) {
  // Claude Code shortened the history by itself. The chain goes on from this row, which names the last one before it.
  const shortened = !agent && row.type === "system" && row.subtype === "compact_boundary" &&
    row.compactMetadata?.trigger === "auto" && row.parentUuid === null;
  const linked = linkedKinds.has(row.type) || shortened ||
    (row.type === "system" && (linkedSystem.has(row.subtype) || (!agent && linkedInMain.has(row.subtype))));
  const item = { at: Date.parse(row.timestamp), bad: agent ? row.agentId !== agent : Object.hasOwn(row, "agentId") };
  if (!linked) {
    // A shortened history comes from this session itself. Any other source was copied or continued.
    const own = !agent && row.type === "derived-from" && Array.isArray(row.sessions) && row.sessions.length > 0 &&
      row.sessions.every(one => one?.id === self && one.via === "compact");
    if (!plainKinds.has(row.type)) item.bad ||= row.type === "system" || !text(row.type) || !row.type.trim() ||
      (historyMarker.test(row.type) && !own) || foreign.some(key => Object.hasOwn(row, key));
    if (row.type === "api-request") item.request = row.id ?? null;
    return item;
  }
  if (shortened) item.shortened = true;
  item.uuid = row.uuid;
  item.parent = shortened ? row.logicalParentUuid : row.parentUuid;
  item.bad ||= !text(row.uuid);
  const content = row.message?.content;
  if (row.type === "user") {
    if (text(row.promptId)) item.hid = hid(row.promptId);
    const results = Array.isArray(content) ? content.filter(block => block?.type === "tool_result") : [];
    if (results.length) {
      item.results = results.map(block => block.tool_use_id);
      item.issuer = row.sourceToolAssistantUUID;
      const answer = row.toolUseResult;
      if (answer && typeof answer === "object") {
        item.agent = answer.agentId ?? answer.resumedAgentId ?? null;
        if (item.agent) item.notice = { ids: [item.agent], call: item.results[0], finished: answer.status === "completed" };
        item.command = answer.backgroundTaskId;
      }
      item.order = agent && item.hid && content.some(block => block?.type === "text");
    } else if (item.hid && !row.turnCompanion && !row.isCompactSummary && (!row.isMeta || row.origin?.kind)) {
      const kind = row.origin?.kind;
      item.work = kind === undefined || kind === "human" ? "user" : "notice";
      if (item.work === "notice") item.notice = readNotice(row.origin, content);
    }
  } else if (row.type === "attachment") {
    if (row.attachment?.type === "queued_command") item.notice = readNotice(row.attachment.origin, row.attachment.prompt);
  } else if (row.type === "assistant") {
    item.message = row.message?.id;
    item.ref = row.requestRef;
    item.units = row.message?.stop_reason ? units(row.message.usage) : null;
    item.stop = row.message?.stop_reason;
    item.calls = Array.isArray(content) ? content.filter(block => block?.type === "tool_use") : [];
    item.calls = item.calls.map(({ id, name }) => ({ id, name }));
    // The files do not show which helpers a workflow or another helper sends. From such a call on nothing is certain.
    item.bad ||= !Number.isFinite(item.at) || !item.calls.every(call => text(call.id)) ||
      item.calls.some(({ name }) => name === "Workflow" || (agent && helperCall.test(name)));
  }
  return item;
}

// Divide a file into spells of work: a turn in the main file, a task or a resumption in a helper's file.
// Claude Code writes the prompt of the moment into a helper's results, so only a prompt opens a spell there. A helper that
// starts as a copy of the session has its order beside the result of the call that sent it, and no rows for its requests.
function divide(rows, agent) {
  const messages = new Map(), open = new Map();
  const file = { rows, spells: [], calls: new Map(), orders: [], commands: new Map(), finishes: [], messages, strays: [] };
  let previous, spell, active;
  rows.forEach((row, index) => {
    const copy = !spell && row.order;
    if (agent ? row.work || copy : row.hid && row.hid !== spell?.hid) {
      open.clear();
      active = undefined;
      spell = { hid: row.hid, at: row.at, from: spell || !agent || copy ? index + 1 : 0, copy: copy || spell?.copy, openers: [],
        messages: [], requests: new Map() };
      file.spells.push(spell);
    }
    if (row.request !== undefined) {
      row.bad ||= spell?.requests.has(row.request);
      spell?.requests.set(row.request, index);
    }
    if (row.shortened) row.pending = open.size;
    if (row.uuid === undefined) return;
    if (row.notice?.finished) file.finishes.push({ ...row.notice, at: row.at, index });
    if (row.results) {
      const at = open.get(row.results[0])?.at;
      // Parallel results can hang on the row before them or on the call that they answer.
      for (const id of row.results) {
        const call = open.get(id);
        row.bad ||= !call || (row.issuer !== undefined && row.issuer !== call.uuid) ||
          (row.parent !== previous.uuid && row.parent !== call.uuid);
        // An agent that runs outside this session leaves no file here.
        row.bad ||= helperCall.test(call?.name) && row.agent !== undefined && !isId(row.agent);
        open.delete(id);
      }
      if (row.agent) file.orders.push({ agent: row.agent, calls: row.results, hid: spell?.hid, at, index });
      // An id that comes twice names no command.
      if (isId(row.command)) file.commands.set(row.command, file.commands.has(row.command) ? null :
        { calls: row.results, hid: spell?.hid, index });
    } else row.bad ||= previous !== undefined && row.parent !== previous.uuid;
    previous = row;
    // A prompt behind a response is a request of its own, whatever its prompt id says.
    row.bad ||= row.work === "user" && spell.messages.length > 0;
    if (row.work) spell.openers.push(row);
    if (row.message === undefined) return;
    let message = messages.get(row.message);
    if (!message) {
      row.bad ||= open.size > 0 || !spell;
      message = { id: row.message, ref: row.ref, stop: row.stop, units: row.units, first: index, final: row.stop === "end_turn" };
      messages.set(row.message, message);
      (spell?.messages ?? file.strays).push(message);
    } else row.bad ||= active !== message || message.units !== row.units;
    active = message;
    message.last = index;
    message.at = row.at;
    for (const { id, name } of row.calls) {
      const u = digest(id, 12);
      // An id that comes twice names no call.
      file.calls.set(u, file.calls.has(u) ? null : { u, at: row.at, message, spell });
      open.set(id, { uuid: row.uuid, name, at: row.at });
      // A terminal's helper ends with this call and writes no answer after it.
      message.final ||= name === "SubagentHandback";
      if (spell) spell.call ??= u;
    }
  });
  return file;
}

function session(path, check) {
  const ids = new Map(), self = basename(path, ".jsonl");
  const hid = id => ids.get(id) ?? ids.set(id, digest(id, 32)).get(id);
  let budget = MAX_BYTES;

  // The next turn may already be writing: read as far as the file goes now. A shorter or replaced file is refused.
  function load(name, agent) {
    check();
    const file = openSync(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let data;
    try {
      const before = fstatSync(file);
      requireValue(before.isFile() && before.size <= budget);
      budget -= before.size;
      data = Buffer.allocUnsafe(before.size);
      for (let at = 0; at < data.length;) {
        const size = readSync(file, data, at, Math.min(CHUNK, data.length - at), at);
        requireValue(size > 0);
        at += size;
        check();
      }
      const after = lstatSync(name);
      requireValue(after.ino === before.ino && after.size >= before.size);
    } finally {
      closeSync(file);
    }
    const rows = [];
    let start = 0;
    for (let end; (end = data.indexOf(10, start)) >= 0; start = end + 1) {
      check(end - start);
      let row;
      try { row = JSON.parse(data.toString("utf8", start, end)); } catch {}
      rows.push(row && typeof row === "object" ? record(row, agent, hid, self) : { bad: true });
    }
    requireValue(!agent || start === data.length);
    return divide(rows, agent);
  }

  const main = load(path);
  const turns = new Map();
  for (const turn of main.spells) turns.set(turn.hid, turns.has(turn.hid) ? null : turn);

  const helpers = new Map();
  function folder(name) {
    const present = lstatSync(name, { throwIfNoEntry: false });
    requireValue(!present || present.isDirectory());
    return present;
  }
  // A link could lead out of the session.
  function list(parent) {
    for (const entry of folder(parent) ? readdirSync(parent, { withFileTypes: true }) : []) {
      check();
      requireValue(!entry.isSymbolicLink());
      const name = join(parent, entry.name), id = /^agent-(.+)\.jsonl$/.exec(entry.name)?.[1];
      if (entry.isDirectory()) list(name);
      else if (id) {
        requireValue(!helpers.has(id));
        helpers.set(id, { id, name, changed: lstatSync(name).mtimeMs });
      }
    }
  }
  const own = join(dirname(path), self);
  if (folder(own)) list(join(own, "subagents"));
  const open = helper => helper.file ??= load(helper.name, helper.id);

  // The turn in which the user asked. A notice belongs to the request that gave its helper work or
  // started its command with the call that the notice names, if that is one request.
  const roots = new Map();
  const askers = orders => new Set(orders.map(one => rootOf(one.hid)));
  const only = found => found.size === 1 ? [...found][0] : null;
  function rootOf(id) {
    if (!roots.has(id)) {
      roots.set(id, null);
      const turn = turns.get(id);
      roots.set(id, only(new Set((turn?.openers ?? []).map(({ work, notice }) => {
        if (work === "user") return id;
        if (notice.ids.length !== 1) return null;
        const [name] = notice.ids, command = main.commands.get(name);
        const given = main.orders.filter(one => one.agent === name);
        if (command?.calls.includes(notice.call)) given.push(command);
        return only(askers(given.filter(one => one.index < turn.from)));
      }))));
    }
    return roots.get(id);
  }

  const sound = (file, from, to) => requireValue(!file.rows.slice(from, to + 1).some(row => row.bad));
  // Every request up to that row has one finished response, and the other way round.
  function complete(spell, to) {
    const answered = new Set(), unasked = spell.copy && !spell.requests.size;
    for (const { first, ref, units } of spell.messages) {
      if (first > to) break;
      requireValue(units !== null && (unasked || spell.requests.has(ref)) && !answered.has(ref));
      answered.add(ref);
    }
    for (const [ref, index] of spell.requests) requireValue(index > to || answered.has(ref));
  }

  return wait => {
    const turn = turns.get(wait.hid), root = rootOf(wait.hid);
    requireValue(root);
    const begin = turns.get(root);
    // Two seconds cover a file system with coarse times.
    const recent = helper => helper.changed + 2000 >= begin.at;
    let at, limit, to, own, reporter;
    if (wait.sub) {
      const found = [...helpers.values()].filter(one => recent(one) && open(one).calls.has(wait.u));
      requireValue(found.length === 1);
      [reporter] = found;
      const call = reporter.file.calls.get(wait.u);
      requireValue(call);
      ({ at, message: own } = call);
    } else if (wait.deferred) {
      limit = turn.messages.at(-1);
      requireValue(limit?.stop === "end_turn");
      ({ at, last: to } = limit);
    } else {
      const call = main.calls.get(wait.u);
      requireValue(call?.spell === turn);
      ({ at, message: limit } = call);
      // A later response shows that the reporting one is complete.
      const next = turn.messages.find(message => message.first > limit.first);
      requireValue(next);
      to = next.last;
      // After a complete report, automatic compaction can point to a row Claude Code omitted.
      for (let i = limit.last + 1; i < next.first; i++) {
        if (!main.rows[i].shortened) continue;
        requireValue(!main.rows[i].pending);
        to = i - 1;
        break;
      }
    }

    const counted = new Map();
    const add = message => {
      requireValue((counted.get(message.id) ?? message.units) === message.units);
      counted.set(message.id, message.units);
    };
    const mine = main.spells.filter(one => one.from >= begin.from && rootOf(one.hid) === root);
    for (const { messages } of mine) for (const message of messages) {
      // The order of the file and the clock must agree.
      const before = limit ? message.first <= limit.first : message.at <= at;
      requireValue(message === limit || before === (message.at <= at));
      if (!before) break;
      add(message);
      if (!limit) to = message.last;
    }
    requireValue(to !== undefined);
    sound(main, begin.from, to);
    for (const one of main.spells) if (one.from > begin.from && one.from <= to) requireValue(rootOf(one.hid));
    for (const one of mine) complete(one, to);
    const earlier = one => !(one.at >= at), orders = main.orders.filter(earlier);
    for (const one of orders) requireValue(rootOf(one.hid) !== root || helpers.has(one.agent));
    // A helper that had finished by then, as the main file says, must show the end of that work in its own file.
    for (const { ids, call, at: end, index } of main.finishes) {
      if (index < begin.from || (end > at && !(index <= limit?.first))) continue;
      const known = main.orders.filter(one => ids.includes(one.agent) && one.index <= index);
      const order = call ? known.find(one => one.calls.includes(call)) : known.at(-1);
      requireValue(ids.length && (order ? ids.length === 1 : !known.length));
      if (!order || rootOf(order.hid) !== root) continue;
      const last = [...open(helpers.get(order.agent)).messages.values()].findLast(message => message.at <= end);
      requireValue(last?.final && last.at >= order.at);
    }

    for (const helper of helpers.values()) {
      const given = orders.filter(one => one.agent === helper.id), asked = askers(given);
      if (!asked.has(root) && !recent(helper)) continue;
      const { spells, strays } = open(helper), begun = spells.filter(earlier);
      if (!given.length && spells.length && !begun.length) continue;
      // Only the main file shows for whom a helper works, and the helper's own prompts must agree.
      requireValue(given.length && begun.every(one => asked.has(rootOf(one.hid))));
      requireValue(asked.has(root) || helper !== reporter);
      if (!asked.has(root)) continue;
      requireValue(asked.size === 1 && begun.length === given.length);
      // A response before the order is a copy of one that the main file counts.
      for (const one of strays) requireValue(main.messages.has(one.id));
      for (const spell of begun) {
        const done = spell.messages.filter(message => message === own || message.at <= at);
        if (!done.length) continue;
        done.forEach(add);
        sound(helper.file, spell.from, done.at(-1).last);
        complete(spell, done.at(-1).last);
      }
    }
    check();
    const total = [...counted.values()].reduce((a, b) => a + b, 0);
    const u = mine.find(one => one.call)?.call;
    // The first call is the key of the request, so it must name one request alone.
    requireValue(main.calls.get(u) && Number.isSafeInteger(total) && total > 0 && total <= 1_000_000_000);
    return { total_tokens: total, u };
  };
}

/**
 * One figure or null for each wait: { hid, u, sub, deferred } names the turn, the reporting call, whether a helper made
 * it, and whether the report is about that whole turn. `deadline` is a performance.now() time.
 */
export function readWindowTokens(path, waits, deadline) {
  // Reserve time to parse a line of that length: nothing can interrupt it.
  const check = (bytes = 0) => requireValue(performance.now() + bytes / 524288 < deadline);
  try {
    const measure = session(path, check);
    return waits.map(wait => {
      try { return measure(wait); } catch { return null; }
    });
  } catch {
    return waits.map(() => null);
  }
}
