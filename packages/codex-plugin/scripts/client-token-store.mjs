// Earlier versions kept token records of their own, one folder for each session. Nothing reads them any more: only a turn
// that begins in the time record of this version can have a token figure, so an older turn stays without a further one.
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { usageDir } from "../hook-runtime/hook-core.mjs";

const RECORD = /^(?:cap|cap\.tmp|[sa]\.(?:[0-2][0-9]|3[01]))$/;
const entries = (folder) => lstatSync(folder).isDirectory() ? readdirSync(folder) : [];

/** Removes the earlier versions' own records and the folders that this leaves empty. Anything else stays. */
export function removeTokenFolder(env) {
  const base = join(usageDir(env), "client-tokens-codex");
  try {
    for (const name of entries(base)) {
      if (!/^[0-9a-f]{16}$/.test(name)) continue;
      const folder = join(base, name);
      try {
        for (const file of entries(folder)) if (RECORD.test(file)) unlinkSync(join(folder, file));
        rmdirSync(folder);
      } catch {}
    }
    rmdirSync(base);
  } catch {}
}
