import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync,
  readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clientTimeDestination as destination, isUnusableConfigurationSource, resolveApiAccessSnapshot,
  sessionHash, usageDir, validClientReportId, validClientState,
} from "./hook-core.mjs";
import { ensureWindowsPrivateDirectorySync, openWindowsPrivateFileSync } from "./windows-private-create.mjs";
import { assertWindowsPrivateRead } from "./windows-private-read.mjs";
import { readWindowTokens } from "./client-token-read.mjs";

const DAY = 86400000;
const RETENTION = 30 * DAY;
const LIMIT = 5732;
const STATE = 55471;
export const LAUNCH = 55472;
const win = process.platform === "win32";
export const clientTokensSupported = process.platform === "darwin" || process.platform === "linux";
const hash = value => createHash("sha256").update(value).digest("hex");
const fresh = (at, now, age = DAY) => Number.isSafeInteger(at) && at >= 0 && now >= at && now - at < age;
const transactionAge = stamp => Number(process.hrtime.bigint() - stamp) / 1e6;
const stateName = /^[0-9a-f]{16}$/;
const emptyNonce = "0".repeat(32);

function check(value) {
  if (!value) throw new RangeError();
}

export function encodeState(state) {
  const { dest, cap, on, nonce, stamp, sights, reports } = state;
  check(sights.length <= 32 && reports.length <= 32);
  const bytes = Buffer.alloc(68 + 49 * sights.length + 128 * reports.length);
  const number = (index, n) => {
    check(Number.isSafeInteger(n) && n >= 0);
    bytes.writeBigUInt64BE(BigInt(n), index);
  };
  bytes[0] = 1;
  check(/^[a-f0-9]{64}$/.test(dest));
  bytes.write(dest, 1, 32, "hex");
  number(33, cap);
  bytes[41] = Number(on);
  bytes[42] = sights.length;
  bytes[43] = reports.length;
  if (nonce) {
    check(/^[a-f0-9]{32}$/.test(nonce) && nonce !== emptyNonce && stamp > 0n);
    bytes.write(nonce, 44, 16, "hex");
    bytes.writeBigUInt64BE(stamp, 60);
  } else check(stamp === 0n);
  let at = 68;
  const turns = new Set(), ids = new Set();
  for (const t of sights) {
    check(/^[a-f0-9]{32}$/.test(t.h) && !turns.has(t.h));
    turns.add(t.h);
    bytes.write(t.h, at, 16, "hex");
    check(t.start === null ? t.n === 0 : t.n > 0 && t.start <= t.at);
    number(at + 16, t.n);
    number(at + 24, t.start ?? 0);
    number(at + 32, t.watermark ?? 0);
    number(at + 40, t.at);
    bytes[at + 48] = Number(t.start === null) | (t.changed ? 2 : 0) | (t.watermark === null ? 0 : 4);
    at += 49;
  }
  for (const r of reports) {
    const turn = sights[r.slot];
    check(validClientReportId(r.id) && !ids.has(r.id) && turn && !turn.changed && turn.start !== null &&
      Number.isInteger(r.slot) && r.at >= turn.start);
    ids.add(r.id);
    bytes[at] = r.id.length;
    bytes.write(r.id, at + 1, 103, "ascii");
    if (r.deferred) check(r.u === null && !r.sub);
    else {
      check(/^[a-f0-9]{12}$/.test(r.u));
      bytes.write(r.u, at + 104, 6, "hex");
    }
    number(at + 110, r.at);
    bytes[at + 118] = Number(r.sent !== null) | (r.use ? 2 : 0) | (r.sub ? 4 : 0) | (r.deferred ? 8 : 0);
    bytes[at + 119] = r.slot;
    if (r.sent !== null) {
      check(r.sent >= r.at && r.sent > (turn.watermark ?? -1));
      number(at + 120, r.sent);
    }
    at += 128;
  }
  return bytes;
}

export function decodeState(bytes) {
  check(bytes.length >= 68 && bytes[0] === 1 && bytes[42] <= 32 && bytes[43] <= 32 &&
    bytes.length === 68 + bytes[42] * 49 + bytes[43] * 128);
  const hex = (i, length) => bytes.toString("hex", i, i + length);
  const number = i => Number(bytes.readBigUInt64BE(i));
  const nonce = hex(44, 16);
  const state = { dest: hex(1, 32), cap: number(33), on: bytes[41] === 1,
    nonce: nonce === emptyNonce ? null : nonce, stamp: bytes.readBigUInt64BE(60), sights: [], reports: [] };
  let at = 68;
  for (let i = 0; i < bytes[42]; i++, at += 49) {
    const flags = bytes[at + 48];
    state.sights.push({ h: hex(at, 16), n: number(at + 16), start: flags & 1 ? null : number(at + 24),
      watermark: flags & 4 ? number(at + 32) : null, at: number(at + 40), changed: Boolean(flags & 2) });
  }
  for (let i = 0; i < bytes[43]; i++, at += 128) {
    const flags = bytes[at + 118];
    state.reports.push({ id: bytes.toString("ascii", at + 1, at + 1 + bytes[at]), u: flags & 8 ? null : hex(at + 104, 6),
      at: number(at + 110), use: Boolean(flags & 2), sub: Boolean(flags & 4), deferred: Boolean(flags & 8),
      slot: bytes[at + 119], sent: flags & 1 ? number(at + 120) : null });
  }
  check(encodeState(state).equals(bytes));
  return state;
}

export function tryBinding(port) {
  return new Promise(resolve => {
    const socket = createSocket({
      type: "udp4", reuseAddr: false, reusePort: false,
      lookup(address, _options, done) { done(null, address, 4); },
    });
    const close = () => { try { socket.close(); } catch {} };
    let owned = false;
    socket.on("error", () => { owned = false; close(); resolve(null); });
    socket.on("close", () => { owned = false; });
    socket.bind({ address: "127.0.0.1", port, exclusive: true }, () => {
      owned = true;
      resolve({ close, verify() { check(owned && socket.address().port === port); } });
    });
  });
}

const meta = path => lstatSync(path, { throwIfNoEntry: false, bigint: true });
function equal(a, b) {
  return a && b && a.ino === b.ino && a.dev === b.dev && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}
function secure(path, info, directory = false, opened = info) {
  check(directory ? info?.isDirectory() : info?.isFile() && info.nlink === 1n);
  if (win) assertWindowsPrivateRead(path, directory ? "directory" : "file", info, opened);
  else check(info.uid === BigInt(process.getuid()) && (info.mode & 0o777n) === (directory ? 0o700n : 0o600n));
}
function folder(path, create = false) {
  if (create && !meta(path)) {
    if (win) ensureWindowsPrivateDirectorySync(path);
    else mkdirSync(path, { mode: 0o700 });
  }
  const info = meta(path);
  secure(path, info, true);
  return info;
}
// Numeric stats include the fraction that bigint mtimeMs omits.
function expired(info, clock) {
  const modified = typeof info.mtimeMs === "bigint"
    ? Number(info.mtimeMs) + Number(info.mtimeNs % 1000000n) / 1e6 : info.mtimeMs;
  const at = clock();
  if (!Number.isSafeInteger(at) || !Number.isFinite(modified)) throw new TypeError();
  return at - modified >= RETENTION;
}
const idle = Symbol();
function requireLive(session, clock) {
  if (session.before && expired(session.before, clock)) throw idle;
}
function readFile(path, before, bound, pause, guard) {
  check(before.size <= bound);
  secure(path, before);
  pause?.("before-open");
  if (guard) check(equal(before, meta(path)));
  guard?.();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    pause?.("open");
    const opened = fstatSync(fd, { bigint: true });
    check(equal(before, opened));
    secure(path, before, false, opened);
    const bytes = Buffer.alloc(Number(before.size));
    guard?.();
    check(readSync(fd, bytes, 0, bytes.length, 0) === bytes.length);
    pause?.("before-close");
    check(equal(before, fstatSync(fd, { bigint: true })) && equal(before, meta(path)));
    return bytes;
  } finally { closeSync(fd); pause?.("close"); }
}
function readToken(session, clock, pause) {
  const guard = () => requireLive(session, clock);
  const bytes = readFile(session.path, session.before, LIMIT, pause, guard);
  guard();
  return decodeState(bytes);
}
function remove(path, before) {
  secure(path, before);
  check(equal(before, meta(path)));
  unlinkSync(path);
}
function openSession(root, name, create, writable = true) {
  check(stateName.test(name));
  const dir = join(root, name);
  const owner = folder(dir, create);
  const next = join(dir, "next");
  const draft = meta(next);
  if (draft && writable) remove(next, draft);
  const path = join(dir, "state");
  const before = meta(path);
  if (before) secure(path, before);
  const verify = () => {
    const current = folder(dir);
    check(current.ino === owner.ino && current.dev === owner.dev);
    const latest = meta(path);
    check(before ? equal(before, latest) : !latest);
  };
  return { dir, path, next, before, verify };
}

function publish(session, data, pause, clock) {
  session.verify();
  if (!data) {
    pause?.("before-remove");
    session.verify();
    if (session.before) remove(session.path, session.before);
    rmdirSync(session.dir);
    pause?.("removed");
    return;
  }
  requireLive(session, clock);
  const bytes = encodeState(data);
  check(bytes.length <= LIMIT);
  pause?.("before-create");
  requireLive(session, clock);
  const fd = win ? openWindowsPrivateFileSync(session.next)
    : openSync(session.next, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  let draft;
  try {
    pause?.("before-write");
    requireLive(session, clock);
    writeFileSync(fd, bytes);
    pause?.("written");
    draft = fstatSync(fd, { bigint: true });
    secure(session.next, draft);
    check(draft.size === BigInt(bytes.length));
  } finally { closeSync(fd); }
  pause?.("before-rename");
  session.verify();
  check(equal(draft, meta(session.next)));
  requireLive(session, clock);
  renameSync(session.next, session.path);
  pause?.("published");
}

function removeExpired(session, pause) {
  session.verify();
  const draft = meta(session.next);
  if (draft) remove(session.next, draft);
  publish(session, null, pause);
}

function published(base, name, dest, pause) {
  const root = join(base, "client-time");
  if (!meta(root)) return null;
  folder(root);
  const dir = join(root, name);
  if (!meta(dir)) return null;
  folder(dir);
  const path = join(dir, "s");
  const parent = folder(path);
  const file = join(path, "state.json");
  const before = meta(file);
  check(before);
  const bytes = readFile(file, before, 16384, pause);
  const state = JSON.parse(bytes.toString("utf8"));
  check(equal(parent, meta(path)) && equal(before, meta(file)));
  check(typeof state.dest === "string" && /^[0-9a-f]{64}$/.test(state.dest) && validClientState(state, state.dest));
  return state.dest === dest ? state : null;
}
function clearMarker(state) {
  state.nonce = null;
  state.stamp = 0n;
}
function forget(state, slot) {
  clearMarker(state);
  state.sights.splice(slot, 1);
  state.reports = state.reports.filter(r => r.slot !== slot);
  for (const r of state.reports) if (r.slot > slot) r.slot--;
}
function matching(sight, time) {
  const turns = time.turns.filter(t => t.hid === sight.h);
  return turns.length === 1 && turns[0].n === sight.n && turns[0].start === sight.start;
}
function seen(time, id, at) {
  if (time.reports.some(row => row.id === id)) return false;
  const key = hash(id).slice(0, 12);
  const entries = time.seen.filter(([digest]) => digest === key);
  return entries.length === 1 && (at === undefined || entries[0][1] === at);
}
function terminal(time, t, sent) {
  return sent > (t.watermark ?? -1) && time.turns.some(row => row.sent === sent);
}
function reconcile(state, time, now) {
  const age = transactionAge(state.stamp);
  if (age < 0 || age >= 5000) clearMarker(state);
  for (let i = state.sights.length - 1; i >= 0; i--) {
    const t = state.sights[i];
    const changed = t.changed;
    if (t.at > now) t.changed = true;
    else if (!fresh(t.at, now, RETENTION)) { forget(state, i); continue; }
    if (t.start === null ? time.turns.some(row => row.hid === t.h) : !matching(t, time)) t.changed = true;
    if (t.changed && !changed) clearMarker(state);
  }
  state.reports = state.reports.filter(r => {
    const t = state.sights[r.slot];
    return !t.changed && fresh(r.at, now, RETENTION) &&
      (r.sent === null || (terminal(time, t, r.sent) && seen(time, r.id, r.at)));
  });
}
function sight(state, time, h, now, changed = false) {
  if (!h || state.sights.some(t => t.h === h)) return;
  if (state.sights.length >= 32) forget(state, 0);
  const turn = time.turns.find(t => t.hid === h);
  const sent = time.turns.flatMap(t => t.sent === null ? [] : [t.sent]);
  state.sights.push({ h, n: turn?.n ?? 0, start: turn?.start ?? null, at: now,
    watermark: sent.length ? Math.max(...sent) : null, changed });
}
function pending(time, state, r) {
  return time.reports.find(row => row.id === r.id && row.at === r.at &&
    (row.def ?? row.turn) === state.sights[r.slot].n && (row.def !== undefined) === r.deferred &&
    (r.deferred || Boolean(row.sub) === r.sub) && (row.card === "use") === r.use);
}
function observe(state, time, input, id) {
  const report = time.reports.find(row => row.id === id);
  if (!report || state.reports.some(r => r.id === id)) return;
  const deferred = report.def !== undefined;
  const slot = state.sights.findIndex(s => s.n === (report.def ?? report.turn) && s.start !== null && !s.changed);
  if (slot === -1 || (!deferred && (typeof input.tool_use_id !== "string" || !input.tool_use_id))) return;
  state.reports.push({ id, slot, u: deferred ? null : hash(input.tool_use_id).slice(0, 12),
    at: report.at, use: report.card === "use", sub: !deferred && Boolean(report.sub), deferred, sent: null });
  if (state.reports.length > 32) state.reports.shift();
}
function convert(state, time, input, h, dispatched) {
  const sent = time.turns.find(t => t.hid === h)?.sent;
  if (sent == null || !dispatched || dispatched.dest !== state.dest || dispatched.cap_at !== state.cap ||
      (input.background_tasks !== undefined && (!Array.isArray(input.background_tasks) || input.background_tasks.length))) return;
  for (const f of dispatched.figures) {
    const r = state.reports.find(r => r.id === f.report_id && r.sent === null);
    if (!r || r.at > sent || !seen(time, r.id, r.at)) continue;
    const turn = state.sights[r.slot];
    if (!terminal(time, turn, sent) || !matching(turn, time)) continue;
    if (!r.deferred && r.at - turn.start !== f.span_ms) continue;
    r.sent = sent;
  }
}

function sweep(base, root, current, now, start, clock, pause) {
  if (!meta(root)) return;
  folder(root);
  const times = join(base, "client-time");
  const live = new Set(meta(times) && folder(times) ? readdirSync(times) : []);
  const active = [];
  let failed = false;
  const uid = process.getuid?.();
  const prefix = root + sep, statePath = sep + "state", nextPath = sep + "next";
  const optional = { throwIfNoEntry: false };
  const typed = Number.isInteger(constants.S_IFMT) && Number.isInteger(constants.S_IFDIR);
  const mask = constants.S_IFMT | 0o777, wanted = constants.S_IFDIR | 0o700;
  // Reclaim abandoned and idle sessions before inspecting individual entries.
  for (const name of readdirSync(root)) {
    if (performance.now() >= start + 20) {
      if (!failed) pause?.("sweep-cutoff");
      return;
    }
    if (!stateName.test(name) || name === current) continue;
    try {
      const dir = prefix + name;
      if (win) folder(dir);
      else {
        const entry = lstatSync(dir);
        if (entry.uid !== uid) continue;
        if (typed ? (entry.mode & mask) !== wanted : !entry.isDirectory() || (entry.mode & 0o777) !== 0o700) continue;
      }
      const info = lstatSync(dir + statePath, optional);
      if (!info || (!live.has(name) && !meta(join(times, name))) || expired(info, clock)) {
        const session = openSession(root, name, false);
        if (!session.before || !meta(join(times, name)) || expired(session.before, clock))
          publish(session, null);
      } else {
        if (lstatSync(dir + nextPath, optional)) openSession(root, name, false);
        active.push(name);
      }
    } catch { failed = true; }
  }
  // Rotate the starting point so large ledgers cannot starve the same suffix.
  for (let i = 0; i < active.length && performance.now() < start + (i ? 2 : 20); i++) {
    let session;
    try {
      session = openSession(root, active[(now + i) % active.length], false);
      const data = readToken(session, clock);
      requireLive(session, clock);
      if (!data.on || !data.sights.some(t => fresh(t.at, now, RETENTION))) publish(session, null);
      else {
        const size = data.sights.length;
        for (let i = size - 1; i >= 0; i--) if (now - data.sights[i].at >= RETENTION) forget(data, i);
        if (data.sights.length !== size) publish(session, data, undefined, clock);
      }
    } catch (error) {
      if (error === idle) removeExpired(session);
    }
  }
}

function launch(data, env) {
  const script = fileURLToPath(new URL("./client-report-token-send.mjs", import.meta.url));
  const child = spawn(process.execPath, [script], { detached: true, env, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(data));
  child.unref();
}

function allowed(time, state, now) {
  return time?.cap?.on && state.on && time.cap.at === state.cap && fresh(state.cap, now);
}

function authorized(base, data, env, clock) {
  const access = resolveApiAccessSnapshot(env);
  check(!isUnusableConfigurationSource(access.credential.source) && data.dest === destination(access));
  folder(base);
  const root = join(base, "client-tokens");
  folder(root);
  const session = openSession(root, data.s, false, false);
  const state = readToken(session, clock);
  const time = published(base, data.s, data.dest);
  requireLive(session, clock);
  const now = clock();
  check(state.nonce === data.n && state.stamp === BigInt(data.stamp) && state.dest === data.dest &&
    allowed(time, state, now) && data.cap_at === state.cap && data.slots.length === data.figures.length);
  for (const [i, f] of data.figures.entries()) {
    const t = state.sights[data.slots[i]];
    check(t && !t.changed && t.start !== null && matching(t, time) && fresh(t.at, now, RETENTION) &&
      time.turns.some(row => row.sent !== null && row.sent > (t.watermark ?? -1)) && seen(time, f.report_id));
  }
  session.verify();
  requireLive(session, clock);
  return access;
}

export async function readLaunch(data, env, clock) {
  if (!clientTokensSupported) return null;
  const lock = await tryBinding(STATE);
  if (!lock) return null;
  try {
    lock.verify();
    return authorized(usageDir(env), data, env, clock);
  } finally { lock.close(); }
}

export async function tokenStep(input, options = {}) {
  if (!clientTokensSupported) return;
  const start = performance.now();
  const deadline = start + 20;
  const prompt = input?.hook_event_name === "UserPromptSubmit";
  const stop = input?.hook_event_name === "Stop";
  const observer = input?.hook_event_name === "PostToolUse";
  if ((!prompt && !stop && !observer) || (!observer && input.agent_id) || options.subagent ||
      typeof input.session_id !== "string" || !input.session_id) return;
  const { env = process.env, now: clock = Date.now, pause } = options;
  let lock, sender, session;
  try {
    pause?.("before-state");
    lock = await tryBinding(STATE);
    if (!lock) return;
    pause?.("state");
    lock.verify();
    const base = usageDir(env);
    const root = join(base, "client-tokens");
    const s = sessionHash(input.session_id);
    const now = clock();
    folder(base);
    if (meta(root) && folder(root) && meta(join(root, s))) {
      session = openSession(root, s, false, false);
      if (session.before && expired(session.before, clock)) {
        if (prompt) removeExpired(session, pause);
        session = null;
      }
    }
    const access = resolveApiAccessSnapshot(env);
    const dest = destination(access);
    const time = published(base, s, dest, pause);
    if (session && (!time?.cap?.on || (options.cap && !options.enabled))) {
      session.verify();
      publish(openSession(root, s, false), null, pause);
      session = null;
    }
    if (prompt) sweep(base, root, s, now, start, clock, pause);
    if (!time?.cap?.on || !fresh(time.cap.at, now) || isUnusableConfigurationSource(access.credential.source)) return;
    const freshAnswer = prompt && options.cap && options.enabled && time.cap.at === options.cap.at;
    if (options.cap && !freshAnswer) return;
    if (!session && !freshAnswer) return;
    folder(root, true);
    if (session) {
      session.verify();
      requireLive(session, clock);
      const draft = meta(session.next);
      if (draft) remove(session.next, draft);
    } else {
      check(!meta(join(root, s)));
      session = openSession(root, s, true);
      check(!session.before);
    }
    let state, reset = false;
    if (session.before) {
      try {
        check(session.before.size <= LIMIT);
        state = readToken(session, clock, pause);
        requireLive(session, clock);
        if (state.dest !== dest) reset = true;
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        reset = true;
      }
    }
    requireLive(session, clock);
    if (!state || reset) {
      state = { dest, cap: time.cap.at, on: Boolean(freshAnswer), nonce: null, stamp: 0n, sights: [], reports: [] };
      if (reset) for (const t of time.turns) sight(state, time, t.hid, now, true);
    }
    if (freshAnswer) {
      state.on = true;
      state.cap = time.cap.at;
    }
    reconcile(state, time, now);
    const h = typeof input.prompt_id === "string" && input.prompt_id && !input.agent_id
      ? hash(input.prompt_id).slice(0, 32) : null;
    const enabled = allowed(time, state, now);
    if (stop && enabled) convert(state, time, input, h, options.dispatched);
    state.reports = state.reports.filter(r => r.sent !== null || pending(time, state, r));
    sight(state, time, h, now);
    if (observer && enabled && options.recorded) observe(state, time, input, options.id);
    const waits = state.reports.filter(r => r.sent !== null);
    if (!prompt || !enabled || !waits.length || state.nonce || !input.transcript_path) {
      publish(session, state, pause, clock);
      return;
    }
    const dropped = new Set();
    const windows = waits.map(r => ({ ...r, hid: state.sights[r.slot].h, start: state.sights[r.slot].start }));
    requireLive(session, clock);
    const totals = readWindowTokens(input.transcript_path, windows, start + 7, dropped, pause);
    requireLive(session, clock);
    const discard = new Set([...dropped].map(i => waits[i]));
    const figures = [], slots = [];
    for (const [i, total] of totals.entries()) {
      if (!total) continue;
      const r = waits[i];
      figures.push({ report_id: r.id, ...total, role: r.sub ? "s" : "m" });
      slots.push(r.slot);
    }
    if (figures.length && performance.now() < deadline) {
      pause?.("before-launch-lock");
      requireLive(session, clock);
      sender = await tryBinding(LAUNCH);
    }
    lock.verify();
    requireLive(session, clock);
    if (!sender || performance.now() >= deadline) {
      state.reports = state.reports.filter(r => !discard.has(r));
      publish(session, state, pause, clock);
      return;
    }
    sender.verify();
    pause?.("launch-lock");
    requireLive(session, clock);
    totals.forEach((total, i) => { if (total) discard.add(waits[i]); });
    state.reports = state.reports.filter(r => !discard.has(r));
    state.nonce = randomBytes(16).toString("hex");
    state.stamp = process.hrtime.bigint();
    const data = { dest, cap_at: state.cap, n: state.nonce, s, stamp: String(state.stamp), slots, figures };
    check(Buffer.byteLength(JSON.stringify(data)) <= 8192);
    publish(session, state, pause, clock);
    authorized(base, data, env, clock);
    lock.verify();
    sender.verify();
    check(performance.now() < deadline && fresh(state.cap, clock()));
    pause?.("launch");
    requireLive(session, clock);
    (options.launch ?? launch)(data, env);
    pause?.("pipe");
  } catch (error) {
    if (error === idle && prompt && session) {
      try { removeExpired(session, pause); } catch {}
    }
    // Measurement failure must not affect the host hook.
  } finally {
    sender?.close();
    lock?.close();
  }
}
