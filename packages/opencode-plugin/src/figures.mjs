import crypto, { createHash, randomBytes } from "node:crypto";
import {
  directSelectionFromResponse,
  toolResponseIndicatesFailure,
  reportIdFromToolResponse,
  clientTimeShares,
  clientTimeDestination,
  resolveApiAccessSnapshot,
  isRecordedMainSession,
  isUnusableConfigurationSource,
} from "../scripts/hook-core.mjs";

import { Sender, accepted } from "./figure-send.mjs";
import {
  begin,
  cut,
  freshUsage,
  inclusive,
  lookup,
  readCut,
  record,
  refuse,
} from "./recorded-usage.mjs";
export function assistantsFull(root) {
  let count = 0;
  for (const session of root.sessions.values())
    count += session.assistants.size;
  return count >= 16;
}

export function invalidate(r) {
  if (r.turn) {
    r.turn.tokens = false;
    if (r.turn.x) refuse(r.turn.x);
  } else for (const c of r.candidates.values()) c.tokens = false;
}

// A slow or unreadable usage record must never cancel a valid time.
export function usage(r, read) {
  const t = r.turn;
  const started = performance.now();
  try {
    return read();
  } catch {
    invalidate(r);
  } finally {
    if (t) {
      t.elapsed = (t.elapsed ?? 0) + performance.now() - started;
      if (t.elapsed > 20) invalidate(r);
    }
  }
}
const DAY = 86400000;
export function project(old, answer, now, dest) {
  if (!dest || !Number.isSafeInteger(now) || now < 0) return null;
  if (answer == null)
    return old?.dest === dest && now >= old.at && now - old.at < 86400000
      ? old
      : null;
  const list =
    answer.enabled === true && Array.isArray(answer.sources)
      ? answer.sources
      : [];
  return list.includes("plugin_observed_opencode")
    ? {
        at: now,
        dest,
        time: true,
        tokens: list.includes("client_report_tokens_opencode"),
      }
    : null;
}
export function place(turns, at, dates) {
  const cur = turns.at(-1);
  if (
    !cur ||
    cur.end !== null ||
    !Number.isSafeInteger(at) ||
    at < cur.start ||
    !dates.every((d) => Number.isSafeInteger(d) && d >= 0 && d <= at)
  )
    return null;
  if (dates.every((d) => d >= cur.start)) return { turn: cur.n, at };
  const hits = turns.filter(
    (k) =>
      k.end !== null &&
      dates.every((d) => k.start <= d && d <= k.end && d < cur.start),
  );
  return hits.length === 1 ? { turn: cur.n, at, def: hits[0].n } : null;
}
export function key(domain, value, scope = "") {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 256 ||
    Buffer.byteLength(value) > 256
  )
    return null;
  const data = JSON.stringify([domain, scope, value]);
  const hash = crypto.hash?.("sha256", data) ?? createHash("sha256").update(data).digest("hex");
  return hash.slice(0, 24);
}
function destination() {
  const access = resolveApiAccessSnapshot();
  if (
    isUnusableConfigurationSource(access.credential.source) ||
    isUnusableConfigurationSource(access.apiConfiguration.source)
  )
    return null;
  return clientTimeDestination(access);
}

// An admission belongs to the first live prompt. A queued prompt cannot take
// over an earlier response just because its search finished first.
export class Figures {
  roots = new Map();
  sessions = new Map();
  constructor(fetchImpl, active, track = (work) => work) {
    this.track = track;
    this.fetchImpl = fetchImpl;
    this.active = active;
  }
  fence = 0;
  sequence = 0;
  generation = 0;
  tokenGeneration = 0;

  dispose() {
    for (const r of this.roots.values()) this.drop(r);
    this.generation++;
  }
  drop(r) {
    clearTimeout(r.timer);
    r.sender.cancel();
    this.retire(r);
    if (this.fence) this.blocked = true;
    r.links.clear();
    r.confirmed.clear();
    for (const s of r.sessions.values()) this.sessions.delete(s.sid);
    this.roots.delete(r.sid);
    r.tickets.clear();
    r.cap = null;
  }
  check(r, now = Date.now()) {
    if (!r || this.roots.get(r.sid) !== r) return false;
    if (
      now < r.clock ||
      now - r.born >= DAY ||
      (r.cap && !project(r.cap, null, now, r.cap.dest))
    ) {
      this.drop(r);
      return false;
    }
    r.clock = now;
    return true;
  }
  live(r) {
    if (!this.check(r) || !r.cap) return false;
    if (r.cap.dest !== destination()) {
      this.dispose();
      return false;
    }
    return true;
  }
  session(sid, parent, resumed) {
    for (const r of this.roots.values()) this.check(r);
    const old = this.sessions.get(sid);
    if (old) {
      if (parent !== old.parent) this.drop(old.root);
      return;
    }
    if (parent) {
      const owner = this.sessions.get(parent),
        root = owner?.root;
      if (!root?.turn || root.turn.ended || owner.ended) return;
      const tasks = [...root.links.values()].filter(
        (slot) =>
          slot.task &&
          slot.sid === parent &&
          !slot.invalid &&
          !slot.entered &&
          (!slot.child || slot.child === sid),
      );
      if (tasks.length !== 1 || root.sessions.size >= 17 || owner.depth >= 8) {
        root.turn.tokens = false;
        return;
      }
      const launch = tasks[0];
      launch.child = sid;
      const child = {
        sid,
        parent,
        root,
        depth: owner.depth + 1,
        launch,
        assistants: new Map(),
      };
      this.sessions.set(sid, child);
      root.sessions.set(sid, child);
      return;
    }
    if (this.roots.size >= 32) return;
    const now = Date.now();
    const root = {
      sid,
      born: now,
      clock: now,
      sessions: new Map(),
      candidates: new Map(),
      tickets: new Set(),
      cap: null,
      turns: [],
      order: 0,
      finished: 0,
      links: new Map(),
      pending: new Map(),
      confirmed: new Map(),
      seen: [],
      next: 0,
      decided: 0,
      book: new Map(),
    };
    root.sender = new Sender(this.fetchImpl, this.active, now);
    root.book.lost = resumed;
    root.timer = setTimeout(() => this.drop(root), DAY);
    root.timer.unref?.();
    this.roots.set(sid, root);
    const s = { sid, parent, root, depth: 0, assistants: new Map() };
    this.sessions.set(sid, s);
    root.sessions.set(sid, s);
  }
  prompt(input, msg) {
    const entry = Date.now();
    if (
      msg?.role !== "user" ||
      input?.sessionID !== msg.sessionID ||
      (input.messageID !== undefined && input.messageID !== msg.id)
    )
      return;
    const sid = key("session", input.sessionID),
      s = this.sessions.get(sid),
      user = key("user", msg.id, sid);
    if (!user || !this.check(s?.root, entry)) return;
    const r = s.root;
    if (r.candidates.has(user)) return;
    if (r.candidates.size >= 16) return this.drop(r);
    const candidate = { user, sid, entry };
    r.candidates.set(user, candidate);
    return candidate;
  }
  query(id, candidate) {
    const sid = key("session", id),
      r = this.sessions.get(sid)?.root;
    const dest = destination();
    if (!dest || (r?.cap && dest !== r.cap.dest)) return this.dispose();
    if (r?.tickets.size >= 16) return this.drop(r);
    const ticket = {
      sid,
      user: candidate?.user,
      dest,
      ordinal: ++this.sequence,
      generation: this.generation,
      tokens: this.tokenGeneration,
    };
    r?.tickets.add(ticket);
    return ticket;
  }
  narrow(cap) {
    if (!cap) return this.dispose();
    if (!cap.tokens) {
      this.tokenGeneration++;
      for (const root of this.roots.values()) {
        root.sender.cancel(true);
        if (root.cap) root.cap.tokens = false;
        invalidate(root);
        for (const t of root.turns) {
          delete t.sum;
          delete t.complete;
        }
        for (const c of root.candidates.values()) c.tokens = false;
      }
    }
  }
  answer(ticket, answer) {
    const now = Date.now();
    if (!ticket || ticket.dest !== destination()) return this.dispose();
    const cap = project(null, answer, now, ticket.dest);
    if (answer !== null) this.narrow(cap);
    const r = this.sessions.get(ticket.sid)?.root;
    if (
      !this.check(r, now) ||
      !r.tickets.delete(ticket) ||
      ticket.generation !== this.generation
    )
      return;
    const c = r.candidates.get(ticket.user);
    if (!c || c.sid !== ticket.sid || ticket.ordinal < r.decided) return;
    const missedStart = c.early && !r.cap;
    if (cap) {
      r.decided = ticket.ordinal;
      cap.tokens &&= ticket.tokens === this.tokenGeneration;
      r.cap = cap;
    }
    c.ready = !!r.cap && !missedStart;
    c.tokens = c.tokens !== false && !!r.cap?.tokens && !c.early;
    this.match(this.sessions.get(c.sid), c);
  }
  params(input) {
    const sid = key("session", input?.sessionID),
      s = this.sessions.get(sid);
    if (!this.check(s?.root)) return;
    const r = s.root;
    const user = key("user", input.message?.id, sid);
    const summary = s.summary;
    if (
      input.agent === "compaction" &&
      summary?.hook &&
      input.message?.sessionID === input.sessionID &&
      summary.parent === user &&
      !summary.params
    ) {
      summary.params = true;
      this.match(s, summary);
      return;
    }
    const c =
      r.candidates.get(user) ?? (summary?.continued === user ? summary : null);
    if (!user || !c || input.message.sessionID !== input.sessionID) {
      invalidate(r);
      return;
    }
    if (input.agent === "title" || input.agent === "compaction") {
      c.title = true;
      if (s.parent || r.turn?.user === user) invalidate(r);
      return;
    }
    if (c === summary) {
      c.user = user;
      c.ready = true;
    }
    if (!c.ready) c.early = true;
    if (c.waiting) {
      c.early = true;
      if (r.turn) r.turn.tokens = false;
    }
    if (r.turn?.tokens && (r.turn.user === user || s.parent || c === summary)) {
      if ([...s.assistants.values()].some((a) => a.bound && !a.done))
        invalidate(r);
      else c.position = begin(r.turn.x);
    }
    c.waiting = true;
    this.match(s, c);
  }
  match(s, c) {
    const r = s.root;
    if (s.summary && c === s.summary && c.params && !c.done) {
      c.user = c.parent;
      c.waiting = c.ready = true;
      if (r.turn?.tokens) c.position ??= begin(r.turn.x);
    }
    if (
      !c?.ready ||
      !c.waiting ||
      (r.turn?.interrupted && r.turn.user === c.user)
    )
      return;
    const pending = [...s.assistants.values()].filter(
      (a) => a.user === c.user && !a.bound,
    );
    if (!pending.length) return;
    if (pending.length !== 1) return this.drop(r);
    if (!r.turn && !this.live(r)) return;
    if (s.parent) {
      if (
        !r.turn ||
        s.ended ||
        s.launch.invalid ||
        s.launch.owner !== r.turn ||
        r.turn.ended
      )
        return;
    } else if (r.turn && r.turn.user !== c.user && c !== s.summary) {
      if (!r.turn.ended) return this.drop(r);
      this.seal(r, c.user);
      if (!this.live(r)) return;
    }
    if (!r.turn) {
      const start = Math.max(c.entry, r.turns.at(-1)?.end ?? 0);
      const t = {
        n: ++r.next,
        hid: randomBytes(16).toString("hex"),
        start,
        end: null,
        sent: null,
        cards: {},
      };
      if (r.turns.length === 16) {
        const oldest = r.turns.shift();
        if ([...r.book.values()].includes(oldest.n)) forgetOpens(r.book);
        for (const card of ["use", "origin"])
          r.confirmed.delete(oldest.n + "/" + card);
      }
      r.turns.push(t);
      r.turn = Object.assign(t, {
        user: c.user,
        tokens:
          c.tokens && !c.title && !c.early && start === c.entry && r.cap.tokens,
      });
    }
    const a = pending[0];
    if (r.turn.tokens) {
      r.turn.x ??= freshUsage();
      a.position = c.position ?? begin(r.turn.x);
      delete c.position;
    }
    c.waiting = false;
    a.bound = true;
    a.owner = r.turn;
    if (!s.parent && !a.summary) {
      r.turn.ended = false;
      r.turn.end = null;
    }
    this.finish(s, a);
  }
  finish(s, a) {
    const r = s.root;
    if (!a.bound || !a.done || a.owner !== r.turn) return;
    if (r.turn.tokens) {
      if (!a.step && ["stop", "tool-calls"].includes(a.finish)) {
        if (a.finish === "stop" && !s.parent && !a.summary) {
          r.turn.end ??= Date.now();
          r.turn.ended = true;
          this.retire(r);
        }
        return;
      }
      if (
        !a.step ||
        a.finish !== a.step.reason ||
        !usage(r, () =>
          record(r.turn.x, a.position, a.id, a.step.part, a.step.n, a.finish),
        )
      )
        invalidate(r);
    }
    s.assistants.delete(a.id);
    if (a.summary) {
      if (s.summary && a.finish === "stop") s.summary.done = true;
      else invalidate(r);
      return;
    }
    if (a.finish !== "tool-calls") {
      this.retire(r, s.parent ? s.sid : null);
      if (s.parent) {
        s.ended = true;
        if (a.finish !== "stop") r.turn.tokens = false;
        return;
      }
      r.turn.ended = true;
      r.turn.end ??= Date.now();
      if (a.finish !== "stop") {
        r.turn.interrupted = true;
        invalidate(r);
      }
    }
  }
  seal(r, nextUser) {
    const t = r.turn;
    if (!t || !this.live(r)) return;
    if (!t.ended || t.end === null) return this.drop(r);
    this.retire(r);
    for (const s of r.sessions.values()) {
      if (
        [...s.assistants.values()].some(
          (a) => !nextUser || a.user !== nextUser || a.bound,
        ) ||
        (s.summary && !s.summary.compacted) ||
        (s.parent && !confirmedChild(s, r))
      )
        invalidate(r);
      delete s.summary;
    }
    if (r.candidates.get(t.user)?.waiting) invalidate(r);
    if (t.tokens && t.x && !t.x.bad && !t.x.open.size && t.x.sum) {
      t.complete = true;
      t.sum = t.x.sum;
    }
    this.handoff(r, t);
    this.forgetUnanswered(r);
    r.order = r.finished = 0;
    for (const child of r.sessions.values())
      if (child.parent) {
        this.sessions.delete(child.sid);
        r.sessions.delete(child.sid);
        for (const [id, c] of r.candidates)
          if (c.sid === child.sid) r.candidates.delete(id);
      }
    r.candidates.delete(t.user);
    r.turn = null;
  }

  compacting(input) {
    const s = this.sessions.get(key("session", input?.sessionID));
    if (s?.summary) s.summary.hook = true;
    else if (s) invalidate(s.root);
  }
  part(s, part) {
    const r = s.root,
      t = r.turn;
    if (part.type === "tool") this.link(s, part);
    if (!r.cap?.tokens || (t && !t.tokens) || !r.candidates.size) return;
    usage(r, () => this.usagePart(s, part));
  }
  usagePart(s, part) {
    const r = s.root,
      t = r.turn;
    if (
      part.sessionID === undefined ||
      key("session", part.sessionID) !== s.sid
    )
      return invalidate(r);
    if (part.type === "compaction") {
      if (!t) return;
      const parent = key("user", part.messageID, s.sid),
        id = key("part", part.id, s.sid);
      if (
        !parent ||
        !id ||
        part.auto !== true ||
        (s.summary && (s.summary.id !== id || s.summary.parent !== parent))
      )
        return invalidate(r);
      s.summary ??= { parent, id };
      return;
    }
    if (
      part.type === "text" &&
      part.synthetic === true &&
      part.metadata?.compaction_continue === true
    ) {
      if (
        !s.summary?.compacted ||
        s.summary.continued ||
        r.candidates.size !== 1
      )
        return invalidate(r);
      s.summary.continued = key("user", part.messageID, s.sid);
      return;
    }
    if (part.type !== "step-finish") {
      if ("tokens" in part) invalidate(r);
      return;
    }
    const mid = key("assistant", part.messageID, s.sid),
      id = key("step", part.id, s.sid);
    const n = inclusive(part.tokens),
      reason = part.reason;
    if (!mid || !id || !n || !["stop", "tool-calls"].includes(reason))
      return invalidate(r);
    const past = lookup(t?.x, mid);
    const a = s.assistants.get(mid);
    const old = past ?? a?.step;
    if (old) {
      if (old.part !== id || old.n !== n || old.reason !== reason)
        invalidate(r);
      return;
    }
    if (
      lookup(t?.x, id, true) ||
      [...s.assistants.values()].some((item) => item.step?.part === id)
    )
      return invalidate(r);
    if (!a && assistantsFull(r)) return invalidate(r);
    const entry = a ?? { id: mid };
    entry.step = { n, part: id, reason };
    if (!a) s.assistants.set(mid, entry);
    this.finish(s, entry);
  }
  select(r, t, n, fs) {
    const measured =
      n === t.n ? t : r.turns.find((previous) => previous.n === n);
    if (!r.cap.tokens || !measured?.complete) return [];
    const list = [];
    for (const { report_id } of fs) {
      const { report, mark } = r.pending.get(report_id);
      if (report_id.startsWith("sufpub_")) continue;
      const total_tokens =
        report.def === undefined ? readCut(t.x, mark) : measured.sum;
      if (total_tokens)
        list.push(
          Object.freeze({
            report_id,
            total_tokens,
            u: measured.hid.slice(0, 12),
            role: !report.def && report.sub ? "s" : "m",
          }),
        );
    }
    return list;
  }
  link(s, part) {
    const r = s.root,
      t = r.turn;
    const task = part.tool === "task";
    if (!task && !part.tool?.startsWith("remembrance_")) return;
    const id = key("part", part.id, s.sid),
      call = key("call", part.callID, s.sid),
      mid = key("assistant", part.messageID, s.sid);
    if (!id || !call || !mid || key("session", part.sessionID) !== s.sid) {
      this.blocked = true;
      return;
    }
    const state = part.state?.status;
    const old = r.links.get(id);
    const childId = task && part.state?.metadata?.sessionId;
    const child = childId ? key("session", childId) : null;
    // A resumed helper has no creation event for this call. Its work
    // cannot be counted, even if the call never returns a result.
    if (childId && (!old || r.sessions.get(child)?.launch !== old))
      invalidate(r);
    if (old) {
      if (
        old.call !== call ||
        old.mid !== mid ||
        old.task !== task ||
        old.method !== methodIndex(part.tool)
      ) {
        old.invalid = true;
        this.blocked = true;
        return;
      }
      if (childId) {
        if (!child || (old.child && old.child !== child)) old.invalid = true;
        old.child = child;
      }
      if (state === "completed" || state === "error") {
        if (state === "error") old.invalid = true;
        if (old.crossed) this.fence--;
        old.terminal = true;
        old.crossed = false;
        if (!task || old.invalid || old.confirmed) r.links.delete(id);
      }
      return;
    }
    if (state !== "pending" && state !== "running") return;
    if (r.links.size >= 32) {
      this.blocked = true;
      return this.drop(r);
    }
    const a = s.assistants.get(mid);
    const collision = [...r.links.values()].find(
      (other) => other.call === call,
    );
    if (collision) collision.invalid = true;
    const invalid = !!(
      this.blocked ||
      this.fence ||
      collision ||
      !t ||
      t.ended ||
      !a?.bound ||
      a.owner !== t ||
      s.ended ||
      !this.live(r)
    );
    r.links.set(id, {
      id,
      call,
      mid,
      sid: s.sid,
      method: methodIndex(part.tool),
      task,
      invalid,
      owner: invalid ? null : t,
      position: a?.position,
      child,
    });
  }
  forgetUnanswered(r) {
    if (r.links.size) {
      this.blocked = true;
      r.links.clear();
    }
  }
  retire(r, sid) {
    for (const slot of r.links.values()) {
      if (sid && slot.sid !== sid) continue;
      slot.invalid = true;
      slot.owner = null;
      if (!slot.entered && !slot.crossed && !slot.terminal) {
        if (this.fence === 32) this.blocked = true;
        else {
          slot.crossed = true;
          this.fence++;
        }
      } else if (!slot.crossed) r.links.delete(slot.id);
    }
  }
  take(input, output, failed, at = Date.now(), issued) {
    const sid = key("session", input?.sessionID),
      s = this.sessions.get(sid),
      r = s?.root;
    const call = key("call", input?.callID, sid);
    if (!this.check(r, at) || !call) return;
    const slot = issued ?? [...r.links.values()].find((item) => item.call === call);
    if (
      !slot ||
      slot.task !== (input.tool === "task") ||
      (!slot.task && !input.tool?.startsWith("remembrance_")) ||
      slot.entered ||
      slot.invalid ||
      slot.owner !== r.turn ||
      r.turn.ended ||
      slot.method !== methodIndex(input.tool) ||
      !this.live(r)
    )
      return;
    slot.entered = true;
    if (failed) {
      slot.invalid = true;
      return;
    }
    if (slot.task) {
      const child = key("session", output?.metadata?.sessionId);
      const edge = r.sessions.get(child);
      slot.confirmed =
        !!edge?.ended &&
        edge.launch === slot &&
        (!slot.child || slot.child === child);
      if (!slot.confirmed) {
        slot.invalid = true;
        invalidate(r);
      }
      return;
    }
    if (r.turn.tokens && reports.has(input.tool.slice(12))) {
      const chain = [slot.position];
      for (
        let current = s;
        current.parent;
        current = r.sessions.get(current.parent)
      )
        chain.push(current.launch.position);
      const x = r.turn.x;
      if (x.marks.length === 32) {
        const oldest = r.pending.values().next().value;
        const index = x.marks.indexOf(oldest?.mark);
        if (index >= 0) x.marks.splice(index, 1);
      }
      slot.mark = usage(r, () => cut(x, chain));
    }
    slot.at = at;
    slot.order = ++r.order;
    if (input.tool === "remembrance_query_skills") {
      let answer;
      try {
        const blocks = Array.isArray(output) ? output : output?.content;
        if (blocks?.length === 1 && blocks[0].type === "text") {
          const data = JSON.parse(blocks[0].text);
          if (data.ok === true && data.status >= 200 && data.status < 300)
            answer = data.body?.token_measurement;
        }
      } catch {}
      this.narrow(project(null, answer, at, r.cap.dest));
    }
    return slot;
  }
  observe(slot, input, output, result, before) {
    const now = Date.now(),
      sid = key("session", input?.sessionID),
      s = this.sessions.get(sid),
      r = s?.root;
    if (!r || !this.live(r)) return;
    const t = r.turn,
      method = input.tool?.startsWith("remembrance_")
        ? input.tool.slice(12)
        : null;
    const changed =
      result.closed.some(relevant) || result.opened.some(relevant);
    if (
      !slot ||
      !t ||
      t.ended ||
      slot.invalid ||
      slot.owner !== t ||
      slot.sid !== sid ||
      slot.call !== key("call", input.callID, sid) ||
      slot.method !== methodIndex(input.tool) ||
      slot.finished ||
      s.ended
    ) {
      if (changed) this.lose(r);
      return;
    }
    if (slot.order !== ++r.finished || now < before || before < slot.at)
      return this.lose(r);
    const opened = result.opened.some(relevant);
    if (opened || opens.has(method)) {
      const overlap = slot.overlap || [...r.links.values()].some(
        (other) =>
          other !== slot && !other.wrapper && !other.task && !other.finished && !other.terminal,
      );
      rememberOpen(
        r.book,
        t.n,
        result.opened,
        before,
        now,
        overlap,
        result.pending,
      );
    }
    if (!reports.has(method)) {
      slot.finished = true;
      if (result.closed.some(relevant)) this.lose(r);
      return;
    }
    const id = newId(method, input.args, output);
    const where = finishObserved(
      r.book,
      slot,
      r.turns,
      slot.at,
      result,
      id,
      method,
    );
    if (t.ambiguous) return this.lose(r);
    const digest = where && seenId(id);
    if (
      !where ||
      r.pending.has(id) ||
      r.seen.some(([prev]) => prev === digest)
    ) {
      if (slot.mark && t.x)
        t.x.marks = t.x.marks.filter((mark) => mark !== slot.mark);
      return;
    }
    if (r.pending.size === 32) {
      const [first, old] = r.pending.entries().next().value;
      r.seen.push([seenId(first), old.report.at]);
      if (r.seen.length > 128) r.seen.shift();
      r.pending.delete(first);
    }
    const report = {
      id,
      card: method === "submit_feedback" ? "use" : "origin",
      sub: s.parent ? 1 : 0,
      ...where,
    };
    r.pending.set(id, { report, mark: slot.mark, edge: s.parent ? s : null });
  }
  lose(r) {
    forgetOpens(r.book);
    if (r.turn) r.turn.ambiguous = true;
    r.confirmed.clear();
  }
  deliver(r, figures, shared) {
    return r.sender.time(figures, r.cap, shared);
  }
  handoff(r, t) {
    const pending = r.pending;
    const reports = [];
    for (const { report, edge } of pending.values()) {
      if (edge && !confirmedChild(edge, r)) continue;
      reports.push(report);
    }
    const turns = r.turns.map(({ n, hid, start, end, sent, cards }) => ({
      n,
      hid,
      start,
      end,
      sent,
      cards,
    }));
    const { state, figures } = clientTimeShares(
      { turns, reports, seen: r.seen },
      Date.now(),
    );
    state.turns.at(-1).sent = Date.now();
    for (const [index, prior] of r.turns.entries()) {
      if (prior.complete)
        Object.assign(state.turns[index], { complete: true, sum: prior.sum });
    }
    r.turns = state.turns;
    r.seen = state.seen;
    const groups = new Map();
    for (const f of figures) {
      const { report } = pending.get(f.report_id);
      const n = report.def ?? report.turn;
      if (!groups.has(n)) groups.set(n, []);
      groups.get(n).push(f);
    }
    for (const [n, fs] of groups) {
      const keys = new Map();
      let safe = !t.ambiguous;
      for (const f of fs) {
        const k = n + "/" + pending.get(f.report_id).report.card;
        if (
          !keys.has(k) &&
          f.share_ms !== f.span_ms &&
          r.confirmed.get(k) !== true
        )
          safe = false;
        keys.set(k, {});
      }
      for (const [k, attempt] of keys) r.confirmed.set(k, attempt);
      if (!safe) continue;
      const shared = {};
      const receipt = this.track(this.deliver(r, fs, shared));
      const ids = fs.map((f) => f.report_id);
      confirmTime(receipt, ids, keys, r.confirmed);
      try {
        const list = this.select(r, t, n, fs);
        if (list.length) this.track(r.sender.tokens(receipt, ids, list, r.cap, shared));
      } catch {
        invalidate(r);
      }
    }
    pending.clear();
  }
  event({ type, properties: p }) {
    if (!p) return;
    const { info, part } = p;
    const session =
      p.sessionID ?? info?.sessionID ?? part?.sessionID ?? info?.id;
    const sid = key("session", session);
    if (!sid) return;
    const s = this.sessions.get(sid),
      r = s?.root;
    if (type === "session.created" || type === "session.updated") {
      const parent =
        info?.parentID == null ? null : key("session", info.parentID);
      if (session !== info?.id || (info.parentID != null && !parent)) return;
      if (type === "session.updated" && !s && !isRecordedMainSession(session))
        return;
      return this.session(sid, parent, type === "session.updated");
    }
    if (!this.check(r)) return;
    if (type === "session.deleted") return this.drop(r);
    if (type === "message.part.updated" && part) return this.part(s, part);
    if (
      type === "message.part.removed" ||
      type === "message.removed" ||
      (type === "session.status" && p.status?.type === "retry")
    )
      invalidate(r);
    if (type === "session.compacted") {
      if (s.summary?.done) s.summary.compacted = true;
      else invalidate(r);
    }
    if (type === "session.idle") {
      if (s.parent) {
        if (!s.ended && r.turn) r.turn.tokens = false;
        this.retire(r, s.sid);
        s.ended = true;
        return;
      }
      this.retire(r);
      this.seal(r);
      this.forgetUnanswered(r);
      s.assistants.clear();
      r.candidates.clear();
    }
    if (type === "session.error" && r.turn) {
      this.retire(r, s.parent ? s.sid : null);
      r.turn.tokens = false;
      if (s.parent) {
        s.ended = true;
        return;
      }
      r.turn.interrupted = true;
      r.turn.ended = true;
      r.turn.end ??= Date.now();
    }
    if (
      type !== "message.updated" ||
      info?.role !== "assistant" ||
      session !== info.sessionID
    )
      return;
    const user = key("user", info.parentID, sid),
      id = key("assistant", info.id, sid);
    const summary = s.summary;
    const c =
      r.candidates.get(user) ??
      (summary && (summary.continued === user || summary.parent === user)
        ? summary
        : null);
    if (!c || !id || (info.summary === true && summary?.parent !== user)) {
      if (r.turn) invalidate(r);
      return;
    }
    const past = r.turn?.tokens && usage(r, () => lookup(r.turn.x, id));
    if (past) {
      if (info.error || (info.finish && info.finish !== past.reason))
        invalidate(r);
      return;
    }
    let a = s.assistants.get(id);
    if (!a) {
      if (assistantsFull(r)) return this.drop(r);
      a = { id, user };
      s.assistants.set(id, a);
    }
    a.user ??= user;
    if (a.user !== user) return this.drop(r);
    a.summary = info.summary === true;
    if (info.error) invalidate(r);
    if (info.error || (info.finish && info.time?.completed != null)) {
      a.done = true;
      a.finish = info.error
        ? "error"
        : info.finish === "tool-calls"
          ? "tool-calls"
          : info.finish === "stop"
            ? "stop"
            : "other";
    }
    if (a.bound) this.finish(s, a);
    else this.match(s, c);
  }
}

const reports = new Set([
  "submit_feedback",
  "submit_suggestion",
  "propose_skill_idea",
  "submit_private_lesson_candidate",
  "retry_private_lesson_candidate",
]);
const opens = new Set([
  "get_skill",
  "get_resource",
  "invoke_skill",
  "prepare_private_lesson_candidate",
  "capture_learning",
]);
const methods = [...reports, ...opens, "query_skills"].map(
  (name) => "remembrance_" + name,
);
// Both hosts must reserve report order only for results the observer handles.
export function toolOutcome(tool, output) {
  const failed = toolResponseIndicatesFailure(output);
  const invoked = tool.endsWith("invoke_skill");
  const selection = invoked && !failed && directSelectionFromResponse(output);
  const ignored = (invoked && !selection) || tool.endsWith("submit_preference_compatibility_feedback");
  return { failed, invoked, selection, ignored };
}
export function methodIndex(tool) {
  return methods.indexOf(tool);
}
function seenId(id) {
  return createHash("sha256").update(id).digest("hex").slice(0, 12);
}
function confirmedChild(s, r) {
  while (s.parent) {
    if (
      !s.ended ||
      !s.launch.confirmed ||
      s.launch.invalid ||
      (s.launch.child && s.launch.child !== s.sid)
    )
      return false;
    s = r.sessions.get(s.parent);
  }
  return true;
}
function newId(method, args, output) {
  const id = reportIdFromToolResponse(method, args, output);
  if (!id) return null;
  try {
    const block = (Array.isArray(output) ? output : output.content)[0];
    const data = JSON.parse(block.text);
    const lesson =
      method === "submit_private_lesson_candidate" ||
      method === "retry_private_lesson_candidate";
    return (
      lesson
        ? data.status === "accepted_private_candidate"
        : data.body?.created === true
    )
      ? id
      : null;
  } catch {
    return null;
  }
}
function relevant(o) {
  return o?.kind === "post_use_feedback" || o?.kind === "private_lesson";
}
function witness(o) {
  if (
    !relevant(o) ||
    typeof o.id !== "string" ||
    !o.id ||
    Buffer.byteLength(o.id) > 420 ||
    typeof o.created_at !== "string" ||
    o.created_at.length !== 24 ||
    !Number.isSafeInteger(Date.parse(o.created_at))
  )
    return null;
  return createHash("sha256")
    .update(JSON.stringify(["open", o.kind, o.id, o.created_at]))
    .digest("hex")
    .slice(0, 24);
}
function forgetOpens(book) {
  book.clear();
  book.lost = true;
}
function rememberOpen(book, n, opened, before, after, overlap, pending) {
  if (book.lost) return;
  if (
    !Array.isArray(opened) ||
    opened.length > 64 ||
    !opened.some(relevant) ||
    !Array.isArray(pending) ||
    pending.length > 64 ||
    !Number.isSafeInteger(n) ||
    !Number.isSafeInteger(before) ||
    !Number.isSafeInteger(after) ||
    after < before
  )
    return forgetOpens(book);
  for (const o of opened) {
    if (!relevant(o)) continue;
    const key = witness(o);
    if (!key) return forgetOpens(book);
    if (book.has(key)) continue;
    const d = Date.parse(o.created_at);
    if (overlap !== false || d < before || d > after || book.size >= 32)
      return forgetOpens(book);
    book.set(key, n);
  }
  const remaining = new Set(book.keys());
  for (const o of pending) {
    if (!relevant(o)) continue;
    const key = witness(o);
    if (!key || (book.has(key) && !remaining.delete(key)))
      return forgetOpens(book);
  }
  if (remaining.size) forgetOpens(book);
}
function finishObserved(book, slot, turns, at, result, id, method) {
  const { closed, pending } = result ?? {};
  const kind =
    method === "submit_feedback"
      ? "post_use_feedback"
      : [
            "submit_private_lesson_candidate",
            "retry_private_lesson_candidate",
          ].includes(method)
        ? "private_lesson"
        : null;
  const refuse = () => finishReport(slot, turns, at, null, id);
  if (!Array.isArray(closed) || closed.length > 32) return refuse();
  if (!kind)
    return !closed.length &&
      ["submit_suggestion", "propose_skill_idea"].includes(method)
      ? finishReport(slot, turns, at, closed, id)
      : refuse();
  if (book.lost || !Array.isArray(pending) || pending.length > 64)
    return refuse();
  const remaining = new Set(book.keys());
  let owner;
  for (const o of closed) {
    const key = witness(o);
    if (o?.kind !== kind || !remaining.delete(key)) return refuse();
    const n = book.get(key);
    if (owner !== undefined && owner !== n) return refuse();
    owner = n;
  }
  for (const o of pending) {
    if (!relevant(o)) continue;
    const key = witness(o);
    if (!key || (book.has(key) && !remaining.delete(key))) return refuse();
  }
  if (
    remaining.size ||
    (closed.length &&
      (!slot ||
        slot.invalid ||
        slot.finished ||
        slot.owner !== turns.at(-1) ||
        slot.owner?.ended ||
        slot.owner?.end !== null))
  ) {
    forgetOpens(book);
    return refuse();
  }
  if (id && !closed.length) return refuse();
  for (const o of closed) book.delete(witness(o));
  const where = finishReport(slot, turns, at, closed, id);
  if (where && owner !== undefined && (where.def ?? where.turn) !== owner) {
    turns.at(-1).ambiguous = true;
    return null;
  }
  return where;
}
function finishReport(slot, turns, at, closed, id) {
  const t = turns.at(-1);
  if (
    !slot ||
    !t ||
    slot.owner !== t ||
    t.ended ||
    t.end !== null ||
    t.ambiguous ||
    slot.invalid ||
    slot.finished
  )
    return null;
  slot.finished = true;
  if (!Array.isArray(closed)) {
    t.ambiguous = true;
    return null;
  }
  const where =
    id &&
    place(
      turns,
      at,
      closed.map((o) => Date.parse(o.created_at)),
    );
  if (!where && closed.length) t.ambiguous = true;
  return where || null;
}

async function confirmTime(receipt, ids, keys, confirmed) {
  try {
    if (accepted(await receipt, ids).size === ids.length)
      for (const [key, attempt] of keys)
        if (confirmed.get(key) === attempt) confirmed.set(key, true);
  } catch {
    /* A later share needs proof of the earlier one. */
  }
}
