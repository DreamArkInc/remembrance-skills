import {
  clientTimeDestination,
  hookRegistryHeaders,
  isUnusableConfigurationSource,
  requestHookRegistry,
  resolveApiAccessSnapshot,
  validClientReportId,
} from "../scripts/hook-core.mjs";

function exact(o, keys) {
  return (
    o !== null &&
    typeof o === "object" &&
    !Array.isArray(o) &&
    Object.keys(o).length === keys.length &&
    keys.every((k) => Object.hasOwn(o, k))
  );
}
export function accepted(v, ids) {
  const left = new Set(ids),
    ok = new Set();
  if (
    !exact(v, ["figures"]) ||
    !Array.isArray(v.figures) ||
    v.figures.length !== ids.length ||
    left.size !== ids.length
  )
    return ok;
  for (const f of v.figures) {
    if (
      !exact(f, ["report_id", "attached"]) ||
      !left.delete(f.report_id) ||
      typeof f.attached !== "boolean"
    )
      return new Set();
    if (f.attached) ok.add(f.report_id);
  }
  return ok;
}
const amount = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
function valid(rows, token) {
  return (
    rows.length > 0 &&
    rows.length <= 32 &&
    rows.every(
      (f) =>
        validClientReportId(f?.report_id) &&
        (token
          ? exact(f, ["report_id", "total_tokens", "u", "role"]) &&
            !f.report_id.startsWith("sufpub_") &&
            amount(f.total_tokens, 1e9) &&
            typeof f.u === "string" &&
            /^[a-f0-9]{12}$/.test(f.u) &&
            (f.role === "m" || f.role === "s")
          : exact(f, ["report_id", "span_ms", "share_ms"]) &&
            amount(f.span_ms, 2592000000) &&
            Number.isSafeInteger(f.share_ms) &&
            f.share_ms >= 0 &&
            f.share_ms <= f.span_ms),
    ) &&
    new Set(rows.map((f) => f.report_id)).size === rows.length
  );
}

async function read(response, signal) {
  if (!response.ok || !response.body || signal.aborted) {
    void response.body?.cancel()?.catch(() => {});
    return null;
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 8192 || signal.aborted) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// A synchronous file check can stall the event loop. Charge at most one
// 100 ms step when callbacks resume, so queued responses can be handled.
export function deliveryTimer(ms, expire, background = false) {
  let timer;
  function schedule() {
    timer = setTimeout(() => {
      ms -= 100;
      if (ms > 0) schedule();
      else expire();
    }, 100);
    if (background) timer.unref?.();
  }
  schedule();
  return () => clearTimeout(timer);
}

// One sender belongs to one root. A token withdrawal leaves time requests alone.
export class Sender {
  attempts = new Set();
  bytes = 0;
  constructor(fetchImpl = fetch, active = () => true, born = Date.now()) {
    this.fetchImpl = fetchImpl;
    this.active = active;
    this.born = born;
  }
  cancel(tokensOnly = false) {
    for (const attempt of this.attempts)
      if (!tokensOnly || attempt.token) {
        attempt.controller.abort();
        this.release(attempt);
      }
  }
  live(cap, token) {
    const now = Date.now();
    return (
      this.active() &&
      cap.time &&
      (!token || cap.tokens) &&
      Number.isSafeInteger(cap.at) &&
      now >= cap.at &&
      now - cap.at < 86400000 &&
      now >= this.born &&
      now - this.born < 86400000
    );
  }
  // Keep the destination and principal fixed for this delivery only.
  access(cap) {
    const access = resolveApiAccessSnapshot();
    if (
      isUnusableConfigurationSource(access.apiConfiguration.source) ||
      isUnusableConfigurationSource(access.credential.source) ||
      cap.dest !== clientTimeDestination(access)
    )
      return null;
    const { headers, principalSession } = hookRegistryHeaders(
      access,
      "opencode",
      process.env,
      "@remembrance-ai/opencode-plugin",
    );
    return principalSession
      ? { apiUrl: access.apiConfiguration.apiUrl, headers }
      : null;
  }
  async request(attempt, cap, method, body, ms, access) {
    const { token, controller } = attempt;
    const { signal } = controller;
    if (
      !access ||
      signal.aborted ||
      !this.live(cap, token) ||
      Buffer.byteLength(body) > 8192
    )
      return null;
    const stop = deliveryTimer(ms, () => controller.abort(), true);
    try {
      const url =
        access.apiUrl +
        "/api/v1/agent/client-report-" +
        (token ? "tokens" : "times");
      const response = await requestHookRegistry(this.fetchImpl, url, {
        method,
        body,
        headers: access.headers,
        redirect: "error",
        signal,
      });
      const answer = await read(response, signal);
      return !signal.aborted &&
        this.live(cap, token)
        ? answer
        : null;
    } finally {
      stop();
    }
  }
  reserve(token, body) {
    const bytes = Buffer.byteLength(body);
    if (!token && this.bytes + bytes > 12288) this.cancel(true);
    if (
      this.bytes + bytes > 12288 ||
      [...this.attempts].filter((a) => a.token === token).length >=
        (token ? 1 : 2)
    )
      return;
    const attempt = { token, bytes, controller: new AbortController() };
    this.bytes += bytes;
    this.attempts.add(attempt);
    return attempt;
  }
  release(attempt) {
    if (this.attempts.delete(attempt)) {
      this.bytes -= attempt.bytes;
      delete attempt.figures;
    }
  }
  async time(figures, cap, shared = {}) {
    let attempt;
    try {
      if (!valid(figures, false)) return null;
      const body = JSON.stringify({ figures });
      attempt = this.reserve(false, body);
      if (!attempt || !this.live(cap, false)) return null;
      shared.access = this.access(cap);
      return await this.request(
        attempt,
        cap,
        "POST",
        body,
        3000,
        shared.access,
      );
    } catch {
      return null;
    } finally {
      this.release(attempt);
    }
  }
  async tokens(receipt, ids, figures, cap, shared = {}) {
    let attempt;
    try {
      if (!valid(figures, true) || !cap.tokens) return;
      attempt = this.reserve(
        true,
        JSON.stringify({ grant: "0".repeat(32), figures }),
      );
      if (!attempt) return;
      attempt.figures = figures;
      figures = null;
      const ok = accepted(await receipt, ids);
      if (
        !attempt.figures ||
        ok.size !== ids.length ||
        !attempt.figures.every((f) => ok.has(f.report_id))
      )
        return;
      const access = shared.access;
      const report_ids = attempt.figures.map((f) => f.report_id);
      const reply = await this.request(
        attempt,
        cap,
        "PUT",
        JSON.stringify({ report_ids }),
        1500,
        access,
      );
      if (
        !exact(reply, ["grant"]) ||
        typeof reply.grant !== "string" ||
        !/^[a-f0-9]{32}$/.test(reply.grant)
      )
        return;
      await this.request(
        attempt,
        cap,
        "POST",
        JSON.stringify({ grant: reply.grant, figures: attempt.figures }),
        3000,
        access,
      );
    } catch {
      // A failed grant or attachment leaves the confirmed time intact.
    } finally {
      this.release(attempt);
    }
  }
}
