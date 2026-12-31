// Sends the times, then counts the tokens of the reports whose time was attached and sends them with the server's grant.
// No retry, no redirect, nothing written; a failure leaves the time figures alone.
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import {
  hookRegistryHeaders,
  postClientReportTimes,
  requestHookRegistry,
  resolveApiAccessSnapshot,
} from "./hook-core.mjs";
import { readCodexTurns } from "../scripts/client-token-read.mjs";
import { removeTokenFolder } from "../scripts/client-token-store.mjs";

const DAY = 86_400_000;
const LIMIT = 4500;
const env = process.env;
const exit = () => process.exit(0);
const elapsed = () => process.uptime() * 1000;
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

async function bounded(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** The ids of the reports whose time the server has attached; null when its answer is not exactly about these reports. */
async function attachedTimes(time, access, headers) {
  let reply;
  const ok = await postClientReportTimes(time, {
    access,
    headers,
    fetchImpl: async (url, init) => {
      const response = await fetch(url, init);
      if (response.status === 200 && !response.redirected) reply = await bounded(response.body, 8192);
      return response;
    },
  });
  if (!ok || !exact(reply, ["figures"]) || !Array.isArray(reply.figures)) return null;
  const pending = new Set(time.figures.map((f) => f.report_id));
  if (pending.size !== time.figures.length) return null;
  const attached = new Set();
  for (const row of reply.figures) {
    if (!exact(row, ["report_id", "attached"]) || typeof row.attached !== "boolean" ||
        !pending.delete(row.report_id)) return null;
    if (row.attached) attached.add(row.report_id);
  }
  return attached;
}

async function deliver({ time, calls, path }, settled) {
  // On Windows each read of the access data takes most of a second, so one read serves all three requests.
  const access = resolveApiAccessSnapshot(env);
  const { headers } = hookRegistryHeaders(access, "codex", env, "@remembrance/codex-plugin");
  const attached = await attachedTimes(time, access, headers);
  if (!attached || !Array.isArray(calls)) return;
  const reports = calls.filter((c) => attached.has(c.report_id));
  if (!reports.length) return;
  await settled;
  // This deadline leaves time for the two requests: nothing can interrupt the reader.
  const counted = readCodexTurns(path, reports, 3000);
  const figures = reports.flatMap(({ report_id }, i) =>
    counted[i] ? [{ report_id, ...counted[i], role: "m" }] : []);
  if (!figures.length) return;
  const ask = async (method, payload) => {
    const since = Date.now() - time.cap_at;
    const body = JSON.stringify(payload);
    if (since < 0 || since >= DAY || Buffer.byteLength(body) > 8192) return null;
    const response = await requestHookRegistry(fetch, access.apiConfiguration.apiUrl + "/api/v1/agent/client-report-tokens",
      { method, headers, body, signal: AbortSignal.timeout(Math.max(1, Math.trunc(LIMIT - elapsed()))) });
    return response.ok ? bounded(response.body, 8192) : null;
  };
  const issued = await ask("PUT", { report_ids: figures.map((f) => f.report_id) });
  if (exact(issued, ["grant"]) && typeof issued.grant === "string" && /^[0-9a-f]{32}$/.test(issued.grant)) await ask("POST", { grant: issued.grant, figures });
}

setTimeout(exit, Math.max(0, LIMIT - elapsed()));
// The wait for the input starts here, so a slow start of Node does not use it up.
const inputDeadline = setTimeout(exit, 1000);
// At the end of a turn the last lines may not be in the files yet. This wait runs beside the sending of the times.
const settled = delay(Math.max(0, 500 - elapsed()));
try {
  const input = await bounded(process.stdin, 65_536);
  clearTimeout(inputDeadline);
  if (input) await deliver(input, settled);
} catch {}
removeTokenFolder(env);
exit();
