// Send time immediately. Request permission only for counts whose time was attached.
// No retry, no redirect, nothing written; a failure leaves the time figures alone.
import process from "node:process";
import {
  clientTimeDestination,
  hookRegistryHeaders,
  isUnusableConfigurationSource,
  postClientReportTimes,
  requestHookRegistry,
  resolveApiAccessSnapshot,
  validClientReportId,
} from "./hook-core.mjs";

const DAY = 86_400_000;
const exit = () => process.exit(0);
const elapsed = () => process.uptime() * 1000;
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const hex = (value, n) => typeof value === "string" && value.length === n && /^[0-9a-f]+$/.test(value);

function valid(data) {
  return exact(data, ["dest", "cap_at", "figures"]) && hex(data.dest, 64) && Number.isSafeInteger(data.cap_at) &&
    data.cap_at >= 0 && Array.isArray(data.figures) && data.figures.length >= 1 && data.figures.length <= 32 &&
    data.figures.every((f) => exact(f, ["report_id", "total_tokens", "u", "role"]) && validClientReportId(f.report_id) &&
      Number.isSafeInteger(f.total_tokens) && f.total_tokens >= 1 && f.total_tokens <= 1_000_000_000 &&
      hex(f.u, 12) && f.role === "m") &&
    new Set(data.figures.map((f) => f.report_id)).size === data.figures.length;
}

async function bounded(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 8192) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** One request with the time sender's headers, after its destination and capability checks; null on any failure. */
async function send(data, method, payload, timeout, deadline) {
  const access = resolveApiAccessSnapshot(process.env);
  const since = Date.now() - data.cap_at;
  if (isUnusableConfigurationSource(access.credential.source) || data.dest !== clientTimeDestination(access) ||
      since < 0 || since >= DAY) return null;
  const { headers } = hookRegistryHeaders(access, "codex", process.env, "@remembrance/codex-plugin");
  const body = JSON.stringify(payload);
  const limit = Math.floor(Math.min(timeout, deadline - elapsed()));
  if (limit <= 0 || Buffer.byteLength(body) > 8192) return null;
  const response = await requestHookRegistry(fetch, access.apiConfiguration.apiUrl + "/api/v1/agent/client-report-tokens",
    { method, headers, body, signal: AbortSignal.timeout(limit) });
  if (!response.ok) return null;
  const value = await bounded(response.body);
  return elapsed() < deadline ? value : null;
}

async function confirm(time) {
  let reply;
  const ok = await postClientReportTimes(time, {
    fetchImpl: async (url, init) => {
      const response = await fetch(url, init);
      if (response.status === 200 && !response.redirected) reply = await bounded(response.body);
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
  return { attached, deadline: Math.min(4500, elapsed() + 1500) };
}

async function exchange(time, confirmation, data) {
  if (!confirmation || !valid(data) || data.dest !== time.dest || data.cap_at !== time.cap_at) return;
  const figures = data.figures.filter((f) => confirmation.attached.has(f.report_id));
  if (!figures.length) return;
  const report_ids = figures.map((f) => f.report_id);
  const issued = await send(data, "PUT", { report_ids }, 1500, confirmation.deadline);
  if (!exact(issued, ["grant"]) || !hex(issued.grant, 32)) return;
  await send(data, "POST", { grant: issued.grant, figures }, 3000, 4500);
}

setTimeout(exit, Math.max(0, 4500 - elapsed()));
// Closing the input window discards only the optional frame, never the time request.
const inputDeadline = setTimeout(() => process.stdin.destroy(), Math.max(0, 1000 - elapsed()));
let time;
let confirmation;
let counts;
try {
  let buffer = Buffer.alloc(0);
  let size = 0;
  for await (const chunk of process.stdin) {
    if (elapsed() >= 1000) break;
    size += chunk.length;
    buffer = Buffer.concat([buffer, chunk.subarray(0, 8192)]);
    if (!confirmation) {
      const end = buffer.indexOf(10);
      if (end >= 0 && end < 8192) {
        time = JSON.parse(buffer.subarray(0, end).toString("utf8"));
        confirmation = confirm(time);
        buffer = buffer.subarray(end + 1);
      }
    }
    if (size > 8192) break;
  }
  if (confirmation && size <= 8192 && elapsed() < 1000 && buffer.length && !buffer.includes(10))
    counts = JSON.parse(buffer.toString("utf8"));
} catch {} finally {
  clearTimeout(inputDeadline);
}
try {
  await exchange(time, await confirmation, counts);
} catch {}
exit();
