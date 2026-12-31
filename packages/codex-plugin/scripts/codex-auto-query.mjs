import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { disabled } from "../hook-runtime/hook-core.mjs";

const limit = 128;
const metadata = (path) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

function verify(stat, directory = false) {
  if (
    !stat || stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() :
      !stat.isFile() || stat.nlink !== 1n || stat.size > limit) ||
    (process.platform !== "win32" &&
      (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) !== 0n))
  ) throw new Error();
}

// This file holds only the switch. Credential paths and their readers are separate.
function savedSearchAllowed() {
  try {
    const directory = join(homedir(), ".remembrance-codex");
    if (!isAbsolute(directory)) throw new Error();
    const parent = metadata(directory);
    if (!parent) return true;
    verify(parent, true);
    const file = join(directory, "auto-query.json");
    const before = metadata(file);
    let enabled = true;
    if (before) {
      verify(before);
      const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0));
      try {
        const opened = fstatSync(fd, { bigint: true });
        verify(opened);
        if (!same(before, opened)) throw new Error();
        const bytes = Buffer.alloc(limit + 1);
        const count = readSync(fd, bytes, 0, bytes.length, 0);
        const current = metadata(file);
        verify(current);
        if (!same(opened, current) || BigInt(count) !== opened.size ||
            current.size !== opened.size || current.ctimeNs !== opened.ctimeNs) throw new Error();
        // Accept exactly one boolean field, including no duplicate keys.
        const text = bytes.toString("utf8", 0, count);
        const match = /^[ \t\r\n]*\{[ \t\r\n]*"codexAutoQuery"[ \t\r\n]*:[ \t\r\n]*(true|false)[ \t\r\n]*\}[ \t\r\n]*$/.exec(text);
        if (!match) throw new Error();
        enabled = match[1] === "true";
      } finally {
        closeSync(fd);
      }
    }
    const after = metadata(directory);
    verify(after, true);
    if (!same(parent, after)) throw new Error();
    return enabled;
  } catch {
    process.stderr.write("Remembrance could not verify the Codex setting. Automatic search and preferences are off.\n");
    return false;
  }
}

// Once suppressed, discard the entire automatic result for this invocation,
// including any fallback the core may assemble from a cached snapshot.
export function codexAutoQuery(env, fetchImpl = fetch) {
  let enabled = !disabled(env.REMEMBRANCE_AUTO_QUERY) && savedSearchAllowed();
  function allowed() {
    enabled &&= savedSearchAllowed();
    return enabled;
  }
  return {
    allowed,
    // Inherit Windows' case-insensitive process.env lookups without changing it.
    env: enabled ? env : Object.create(env, { REMEMBRANCE_AUTO_QUERY: { value: "0" } }),
    async fetchImpl(url, init) {
      if (!allowed()) throw new DOMException("Automatic search is off", "AbortError");
      return fetchImpl(url, init);
    },
  };
}
