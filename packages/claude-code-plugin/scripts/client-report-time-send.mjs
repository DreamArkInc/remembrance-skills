import { rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  hookRegistryHeaders,
  postClientReportTimes,
  requestHookRegistry,
  resolveApiAccessSnapshot,
  usageDir,
} from "./hook-core.mjs";
import { readWindowTokens } from "./client-token-read.mjs";

// Without Windows here, Windows sends times alone.
const tokenPlatforms = ["darwin", "linux", "win32"];
const env = process.env;

const exit = () => process.exit(0);
setTimeout(exit, Math.max(0, 4500 - process.uptime() * 1000));
// The wait for the input starts here, so a slow start of Node does not use it up.
const inputDeadline = setTimeout(exit, 1000);
// At the end of a turn the last response may not be in the file yet. This wait runs beside the sending of the times.
const settled = delay(Math.max(0, 500 - process.uptime() * 1000));

// Send the times. Count the tokens only after the server has the times, and send them only with its grant.
async function deliver({ calls = [], path, ...times }) {
  // On Windows each read of the access data takes most of a second, so one read serves all three requests.
  const access = resolveApiAccessSnapshot(env);
  const { headers, principalSession } = hookRegistryHeaders(access, "claude_code", env, "@remembrance/claude-code-plugin");
  if (!(await postClientReportTimes(times, { access, headers }))) return;
  if (!principalSession || !tokenPlatforms.includes(process.platform)) return;
  // The timer above cannot interrupt the reader. This deadline leaves time for the two requests.
  await settled;
  const counted = readWindowTokens(path, calls, 3000);
  const figures = calls.flatMap(({ report_id, sub }, i) =>
    counted[i] ? [{ report_id, ...counted[i], role: sub ? "s" : "m" }] : [],
  );
  if (!figures.length) return;
  const ask = async (method, body) => {
    const url = access.apiConfiguration.apiUrl + "/api/v1/agent/client-report-tokens";
    const response = await requestHookRegistry(fetch, url, { method, headers, body: JSON.stringify(body) });
    return response.ok ? response.json() : null;
  };
  const grant = (await ask("PUT", { report_ids: figures.map((f) => f.report_id) }))?.grant;
  if (/^[a-f0-9]{32}$/.test(grant)) await ask("POST", { grant, figures });
}

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8192) exit();
    chunks.push(chunk);
  }
  clearTimeout(inputDeadline);
  await deliver(JSON.parse(Buffer.concat(chunks).toString("utf8")));
} catch {}
try {
  // Earlier versions kept a token record of their own.
  rmSync(join(usageDir(env), "client-tokens"), { recursive: true, force: true });
} catch {}
exit();
