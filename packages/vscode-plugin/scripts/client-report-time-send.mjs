// The Stop hook starts this program and does not wait for it. It sends the
// figures of the finished turn, or nothing. It prints nothing and keeps nothing.
import process from "node:process";
import { clientTimeDestination, hookRegistryHeaders, isUnusableConfigurationSource, requestHookRegistry, resolveApiAccessSnapshot } from "./hook-core.mjs";
import { allowedFigures, finishedFigures } from "./turn-figures.mjs";

const env = process.env;

async function deliver(input) {
  const access = resolveApiAccessSnapshot(env);
  const dest = clientTimeDestination(access);
  if (isUnusableConfigurationSource(access.credential.source) || !allowedFigures(input, dest, env)?.time) return;
  const { headers, principalSession } = hookRegistryHeaders(access, "vs_code", env, "@remembrance/vscode-plugin");
  if (!principalSession) return;
  // The server's answer can change while this program waits, so each request asks for it again.
  const ask = async (kind, method, route, body) => {
    if (!allowedFigures(input, dest, env)?.[kind]) return null;
    const url = `${access.apiConfiguration.apiUrl}/api/v1/agent/${route}`;
    const response = await requestHookRegistry(fetch, url, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
    return response.ok ? response.json() : null;
  };
  const figures = await finishedFigures(input);
  if (!figures.length) return;
  const times = figures.map(({ report_id, span_ms, share_ms }) => ({ report_id, span_ms, share_ms }));
  const timed = await ask("time", "POST", "client-report-times", { figures: times });
  const taken = (timed?.figures ?? []).filter((figure) => figure.attached === true).map((figure) => figure.report_id);
  const counted = figures.filter((figure) => figure.total_tokens && taken.includes(figure.report_id) && !figure.report_id.startsWith("sufpub_"));
  if (!counted.length) return;
  const grant = (await ask("tokens", "PUT", "client-report-tokens", { report_ids: counted.map((figure) => figure.report_id) }))?.grant;
  if (!/^[a-f0-9]{32}$/.test(grant)) return;
  const tokens = counted.map(({ report_id, total_tokens, u }) => ({ report_id, total_tokens, u, role: "m" }));
  await ask("tokens", "POST", "client-report-tokens", { grant, figures: tokens });
}

try {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  await deliver(JSON.parse(text));
} catch {
  // A figure that cannot be sent is missing.
}
process.exit(0);
