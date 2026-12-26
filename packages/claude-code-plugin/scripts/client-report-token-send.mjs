import { setTimeout as delay } from "node:timers/promises";
import { hookRegistryHeaders, requestHookRegistry, validClientReportId } from "./hook-core.mjs";
import { clientTokensSupported, LAUNCH, readLaunch, tryBinding } from "./client-token-store.mjs";

if (!clientTokensSupported) process.exit(0);

const exit = () => process.exit(0);
const elapsed = () => process.uptime() * 1000;
const age = data => Number(process.hrtime.bigint() - BigInt(data.stamp)) / 1e6;
const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
const hex = (value, n) => typeof value === "string" && value.length === n && /^[a-f0-9]+$/.test(value);

function valid(data) {
  return exact(data, ["dest", "cap_at", "n", "s", "stamp", "slots", "figures"]) &&
    hex(data.dest, 64) && hex(data.n, 32) && hex(data.s, 16) &&
    Number.isSafeInteger(data.cap_at) && data.cap_at >= 0 &&
    typeof data.stamp === "string" && /^[1-9][0-9]{0,19}$/.test(data.stamp) &&
    Array.isArray(data.slots) && data.slots.every(i => Number.isInteger(i) && i >= 0 && i < 32) &&
    Array.isArray(data.figures) && data.figures.length > 0 && data.figures.length <= 32 &&
    data.slots.length === data.figures.length &&
    data.figures.every(f => exact(f, ["report_id", "total_tokens", "u", "role"]) &&
      validClientReportId(f.report_id) && Number.isSafeInteger(f.total_tokens) && f.total_tokens >= 1 &&
      f.total_tokens <= 1000000000 && hex(f.u, 12) && (f.role === "m" || f.role === "s")) &&
    new Set(data.figures.map(f => f.report_id)).size === data.figures.length;
}

async function bounded(input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.byteLength;
    if (size > 8192) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function send(lock, data, method, payload) {
  const access = await readLaunch(data, process.env, Date.now);
  if (!access) return null;
  const { headers, principalSession } = hookRegistryHeaders(access, "claude_code", process.env, "@remembrance/claude-code-plugin");
  const body = JSON.stringify(payload);
  if (!principalSession?.token || Buffer.byteLength(body) > 8192) return null;
  const put = method === "PUT";
  const deadline = put ? 1500 : 4500;
  const timeout = Math.floor(Math.min(put ? 1500 : 3000, deadline - elapsed()));
  lock.verify();
  const since = Date.now() - data.cap_at;
  if (timeout <= 0 || since < 0 || since >= 86400000 || age(data) < 750) return null;
  const response = await requestHookRegistry(fetch, access.apiConfiguration.apiUrl + "/api/v1/agent/client-report-tokens",
    { method, headers, body, signal: AbortSignal.timeout(timeout) });
  if (!response.ok || elapsed() >= deadline) return null;
  const value = await bounded(response.body);
  return elapsed() < deadline ? value : null;
}

async function exchange(data) {
  if (!valid(data)) return;
  let lock;
  try {
    while (!lock && age(data) >= 0 && age(data) < 750 && elapsed() < 1500) {
      lock = await tryBinding(LAUNCH);
      if (!lock) await delay(5);
    }
    if (!lock || age(data) < 0 || age(data) >= 750 || !await readLaunch(data, process.env, Date.now)) return;
    while (age(data) < 750) await delay(Math.ceil(750 - age(data)));
    const report_ids = data.figures.map(f => f.report_id);
    const issued = await send(lock, data, "PUT", { report_ids });
    if (!exact(issued, ["grant"]) || !hex(issued.grant, 32) || elapsed() >= 1500) return;
    const result = await send(lock, data, "POST", { grant: issued.grant, figures: data.figures });
    if (!exact(result, ["figures"]) || !Array.isArray(result.figures) || result.figures.length !== report_ids.length ||
        !result.figures.every((f, i) => exact(f, ["report_id", "attached"]) &&
          f.report_id === report_ids[i] && typeof f.attached === "boolean")) return;
  } finally {
    lock?.close();
  }
}

setTimeout(exit, Math.max(0, 4500 - elapsed()));
const inputDeadline = setTimeout(exit, Math.max(0, 1000 - elapsed()));
try {
  const frame = await bounded(process.stdin);
  clearTimeout(inputDeadline);
  if (elapsed() < 1000) await exchange(frame);
} catch {}
exit();
