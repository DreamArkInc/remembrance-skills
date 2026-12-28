// Codex token state per session: `cap`, sighting slots s.00-s.31,
// anchor slots a.00-a.31 and the access name `cap.tmp`. Only the holder of the access
// name opens, creates, renames, removes or lists anything in a session folder, and it
// closes every file before a rename, a removal or its release. Nothing breaks the name.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  ensureSecureHookDirectory,
  readSecureHookFile,
  sessionHash,
  usageDir,
  writePrivateHookFile,
} from "../hook-runtime/hook-core.mjs";

const DAY = 86_400_000;
const RETENTION = 30 * DAY;
const SLOTS = 32;
const SIZES = { cap: 78, s: 110, a: 45 };
const NAME = /^(?:cap|cap\.tmp|[sa]\.(?:[0-2][0-9]|3[01]))$/;
const hex = (n, width) => n.toString(16).padStart(width, "0");
const slot = (kind, i) => kind + "." + String(i).padStart(2, "0");
const noop = () => {};
const digest = (value) => createHash("sha256").update(value).digest("hex");
export const reportDigest = (reportId) => digest(reportId).slice(0, 32);

export const tokenBase = (env) => join(usageDir(env), "client-tokens-codex");
export const tokenFolder = (env, sessionId) => join(tokenBase(env), sessionHash(sessionId));

/** The exact content of a slot, or null; a short, long, foreign or stale file is never valid. */
function readSlot(folder, name, size, now, pause) {
  const path = join(folder, name);
  try {
    if (now - lstatSync(path).mtimeMs >= RETENTION) return null;
    pause("read");
    const text = readSecureHookFile(path, size);
    return text.length === size && /^1[0-9a-f]+$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

function present(folder) {
  try {
    return readdirSync(folder);
  } catch {
    return null;
  }
}

/**
 * Whether `path` is a directory itself (never a link to one) that belongs to the current user and is closed to
 * every other user. With `create`, an absent one is made first; one that exists is only checked, never changed.
 */
function ownFolder(path, create = false) {
  try {
    // On Windows the core's helper only checks a directory that exists; elsewhere it would reset that directory's mode.
    if (create && (process.platform === "win32" || !lstatSync(path, { throwIfNoEntry: false }))) ensureSecureHookDirectory(path);
    const found = lstatSync(path);
    return found.isDirectory() &&
      (typeof process.getuid !== "function" || (found.uid === process.getuid() && (found.mode & 0o077) === 0));
  } catch {
    return false;
  }
}

/**
 * `ownFolder` for the usage folder, the token folder in it and, when given, a session folder, in that order.
 * The usage folder is time reporting's to make: it is only checked here.
 */
const ownPath = (base, folder, create) =>
  ownFolder(join(base, "..")) && [base, ...(folder ? [folder] : [])].every((path) => ownFolder(path, create));

/**
 * Runs `step(session)` while holding the folder's access name, created exclusively with
 * `next` (the next `cap`, or empty). The session folder and the two folders above it must
 * pass `ownFolder` first: otherwise nothing is created, listed, read or removed. Returns null
 * at once then, and when the name is held or the folder is absent (and `create` is false).
 */
export function withAccess(folder, { create = false, next = "", now = Date.now(), pause = noop } = {}, step) {
  const access = join(folder, "cap.tmp");
  if (!ownPath(join(folder, ".."), folder, create)) return null;
  try {
    writePrivateHookFile(access, next, { flag: "wx", mode: 0o600 });
  } catch {
    return null;
  }
  pause("created");
  let publish = next.length === SIZES.cap;
  let removeAll = false;
  const unlink = (name) => {
    pause("remove");
    try {
      unlinkSync(join(folder, name));
    } catch {}
  };
  const session = {
    /** C's own names in the folder, the access name aside; no other entry is read or removed. */
    names: () => (present(folder) ?? []).filter((name) => name !== "cap.tmp" && NAME.test(name)),
    cap(dest, at) {
      const text = readSlot(folder, "cap", SIZES.cap, now, pause);
      if (!text || text.slice(1, 65) !== dest || text[65] !== "1") return null;
      const capAt = parseInt(text.slice(66), 16);
      return capAt === at && now >= capAt && now - capAt < DAY ? capAt : null;
    },
    /** Valid sightings [{ name, dest, hid, start }], up to the first that `stop` accepts; invalid slots are removed. */
    sightings(stop) {
      const found = [];
      for (const name of session.names().filter((n) => /^s\.\d\d$/.test(n))) {
        const text = readSlot(folder, name, SIZES.s, now, pause);
        if (!text || !/^[01]$/.test(text[97])) {
          unlink(name);
          continue;
        }
        found.push({ name, dest: text.slice(1, 65), hid: text.slice(65, 97),
          start: text[97] === "1" ? null : parseInt(text.slice(98), 16) });
        if (stop?.(found.at(-1))) break;
      }
      return found;
    },
    /** Valid anchors as report digest -> { name, anchor }; invalid or repeated digests are dropped. */
    anchors() {
      const found = new Map();
      const repeated = new Set();
      for (const name of session.names().filter((n) => /^a\.\d\d$/.test(n))) {
        const text = readSlot(folder, name, SIZES.a, now, pause);
        if (!text) {
          unlink(name);
          continue;
        }
        const digest = text.slice(1, 33);
        if (found.has(digest)) repeated.add(digest);
        found.set(digest, { name, anchor: text.slice(33) });
      }
      for (const digest of repeated) found.delete(digest);
      return found;
    },
    /** Takes the first free slot of `kind` with an exclusive create; false when all are taken. */
    take(kind, content) {
      const used = new Set(session.names());
      for (let i = 0; i < SLOTS; i++) {
        if (used.has(slot(kind, i))) continue;
        pause("slot");
        try {
          writePrivateHookFile(join(folder, slot(kind, i)), content, { flag: "wx", mode: 0o600 });
          return true;
        } catch {}
      }
      return false;
    },
    /** `seen`: the valid sightings, when the caller has just read them all. */
    sight(dest, hid, start, seen) {
      if (!/^[0-9a-f]{64}$/.test(dest ?? "") || !/^[0-9a-f]{32}$/.test(hid ?? "")) return;
      if ((seen ?? session.sightings((s) => s.hid === hid)).some((s) => s.hid === hid)) return;
      const known = Number.isSafeInteger(start) && start >= 0 && start < 2 ** 48;
      session.take("s", "1" + dest + hid + (known ? "0" + hex(start, 12) : "1" + "0".repeat(12)));
    },
    /** Time reporting records each report once, so its anchor is written once; the Stop drops a repeated digest. */
    anchor(reportDigest, anchor) {
      if (!/^[0-9a-f]{32}$/.test(reportDigest) || !/^[0-9a-f]{12}$/.test(anchor)) return;
      session.take("a", "1" + reportDigest + anchor);
    },
    remove: unlink,
    removeFolder() {
      publish = false;
      removeAll = true;
    },
  };
  try {
    step(session);
  } catch {
    publish = false;
  } finally {
    if (removeAll) for (const name of session.names()) unlink(name);
    pause("release");
    try {
      if (publish) renameSync(access, join(folder, "cap"));
      else unlinkSync(access);
      if (removeAll) rmdirSync(folder);
    } catch {}
  }
  return true;
}

/** The cap content for the committed time view's destination and receipt time. */
export function capContent(dest, capAt) {
  return /^[0-9a-f]{64}$/.test(dest ?? "") && Number.isSafeInteger(capAt) && capAt >= 0 && capAt < 2 ** 48
    ? "1" + dest + "1" + hex(capAt, 12) : null;
}

const startOf = (view, hid) => view?.turns.find((t) => t.hid === hid)?.start ?? null;

/**
 * The main prompt's step, after time reporting's: a fresh answer without the Codex value (codex false) removes
 * the folder; with it and the committed time view, `cap` is replaced. Then one sighting of the turn,
 * pruning of turns that time reporting no longer keeps, and the sweep of other sessions.
 */
export function promptTokens({ env, sessionId, codex, view, hid, dest, now = Date.now() }) {
  const folder = tokenFolder(env, sessionId);
  if (codex === false) withAccess(folder, { now }, (session) => session.removeFolder());
  else {
    const next = codex && view ? capContent(view.dest, view.cap_at) : null;
    withAccess(folder, { create: Boolean(next), next: next ?? "", now }, (session) => {
      const found = view ? session.sightings() : undefined;
      session.sight(dest, hid, startOf(view, hid), found);
      if (!view) return;
      for (const s of found) {
        if (s.hid !== hid && !view.turns.some((t) => t.hid === s.hid)) session.remove(s.name);
      }
    });
  }
  sweep(env, sessionHash(sessionId), { now });
}

/** After time reporting's observer step: one sighting, and an anchor when it recorded the report. */
export function observeTokens({ env, sessionId, view, hid, dest, reportId, toolUseId, recorded, now = Date.now() }) {
  withAccess(tokenFolder(env, sessionId), { now }, (session) => {
    session.sight(dest, hid, startOf(view, hid));
    if (recorded && typeof toolUseId === "string" && toolUseId)
      session.anchor(reportDigest(reportId), digest(toolUseId).slice(0, 12));
  });
}

/** Removes other session folders whose newest entry (the access name aside) is 30 days old. */
export function sweep(env, own, { now = Date.now(), pause = noop } = {}) {
  const base = tokenBase(env);
  if (!ownPath(base)) return;
  for (const name of present(base) ?? []) {
    if (name === own || !/^[0-9a-f]{16}$/.test(name)) continue;
    const folder = join(base, name);
    // Every step creates and removes the access name, so a folder changed within 30 days is skipped unread.
    try {
      if (now - lstatSync(folder).mtimeMs < RETENTION) continue;
    } catch {
      continue;
    }
    withAccess(folder, { now, pause }, (session) => {
      let newest = 0;
      for (const entry of present(folder) ?? []) {
        if (entry === "cap.tmp") continue;
        if (!NAME.test(entry)) return;
        newest = Math.max(newest, lstatSync(join(folder, entry)).mtimeMs);
      }
      if (now - (newest || lstatSync(folder).mtimeMs) >= RETENTION) session.removeFolder();
    });
  }
}
