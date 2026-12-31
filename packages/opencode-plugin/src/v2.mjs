// Bounded V2 translation prototype for the audited @opencode/plugin 2.3.0 API.
// Factories honor isActive and fetchImpl at post-await effects. Native private
// source authority stays held until a separate admitted-source contract exists.
import { Figures, assistantsFull, invalidate, key, methodIndex, toolOutcome, usage } from "./figures.mjs";
import { deliveryTimer } from "./figure-send.mjs";
import { lookup, record, sumFields } from "./recorded-usage.mjs";
import { createHash } from "node:crypto";
import { resolveApiAccessSnapshot, sessionSkillsDirective } from "../scripts/hook-core.mjs";

function registryScope() {
  return createHash("sha256").update(JSON.stringify(resolveApiAccessSnapshot())).digest("hex");
}

// Every response branch owns a guarded, zero-prefetch byte stream. Native
// cloning can buffer a tee independently of its source, so clones are wrapped
// recursively and native method results cross the same before/after fence.
// This is a host adapter boundary, not containment of arbitrary same-user JS.
function scopedResponse(response, isActive, inheritedMetadata) {
  const assertActive = () => {
    if (!isActive()) throw new Error("OpenCode session scope changed.");
  };
  const protectStream = body => {
    let reader, released = false;
    const release = () => { if (reader && !released) { reader.releaseLock(); released = true; } };
    return new ReadableStream({
      async pull(controller) {
        try {
          assertActive();
          reader ??= body.getReader();
          const chunk = await reader.read();
          assertActive();
          if (chunk.done) { controller.close(); release(); } else controller.enqueue(chunk.value);
        } catch (error) {
          let failure = error;
          try { assertActive(); } catch (scopeError) { failure = scopeError; }
          controller.error(failure);
          if (reader) void reader.cancel().catch(() => {}).finally(release);
        }
      },
      async cancel(reason) {
        if (released) return;
        reader ??= body.getReader();
        try { await reader.cancel(reason); } finally { release(); }
      },
    }, { highWaterMark: 0 });
  };
  const metadata = inheritedMetadata ?? Object.fromEntries(["url", "redirected", "type"].map(key => [key, response[key]]));
  const initialStream = response.body ? protectStream(response.body) : null;
  const target = new Response(initialStream, { status: response.status, statusText: response.statusText, headers: response.headers });
  const streams = new WeakMap();
  if (initialStream) streams.set(initialStream, initialStream);
  return new Proxy(target, {
    get(native, key) {
      if (Object.hasOwn(metadata, key)) return metadata[key];
      const value = Reflect.get(native, key, native);
      if (key === "body" && value) {
        // clone() replaces the original's body with a native tee branch too.
        // Protect that new branch, including bytes the sibling already read.
        if (!streams.has(value)) streams.set(value, protectStream(value));
        return streams.get(value);
      }
      if (typeof value !== "function") return value;
      return (...args) => {
        assertActive();
        if (key === "clone" && streams.get(native.body)?.locked) throw new TypeError("Response body is locked.");
        const result = Reflect.apply(value, native, args);
        if (result instanceof Response) return scopedResponse(result, isActive, metadata);
        if (result && typeof result.then === "function") return Promise.resolve(result).then(output => {
          assertActive();
          return output;
        }, error => {
          assertActive();
          throw error;
        });
        assertActive();
        return result;
      };
    },
  });
}

export function createOpenCodeV2Setup(createHandlers, { scope = registryScope, sessionSkills = sessionSkillsDirective, log = (level, message) => console.info(`[remembrance:${level}] ${message}`) } = {}) {
  return async function setup(ctx) {
    const controller = new AbortController(), states = new Map(), registrations = [];
    let disposed = false;
    const pending = new Set();
    function track(work) {
      pending.add(work);
      const remove = () => pending.delete(work);
      work.then(remove, remove);
      return work;
    }
    const figures = new V2Figures(fetch, () => !disposed, track);
    function measure(run) {
      try { return run(); } catch { figures.dispose(); }
    }
    function measurements(state) {
      return {
        prompt: () => state.candidate,
        query: (_, candidate) => candidate?.ticket,
        answer: (ticket, answer) => { if (ticket) figures.answer(ticket, answer); },
        take: (_input, _output, failed) => failed ? undefined : state.slot,
        observe: (...args) => figures.observed(...args),
        event() {}, // The subscription owns structural events.
        dispose: () => { if (!state.closed) figures.reset(state.id); },
      };
    }
    const invalidate = state => { state.closed = true; state.startupSkills = null; state.clear?.(); };
    const live = state => !disposed && !state.closed && states.get(state.id) === state;
    const active = state => {
      if (!live(state)) return false;
      if (state.scope !== scope()) { figures.reset(state.id); invalidate(state); return false; }
      return true;
    };
    const validId = value => typeof value === "string" && value.trim().length > 0;
    function stateFor(id, create = false) {
      if (!validId(id) || disposed) return null;
      let state = states.get(id);
      if (state && !active(state)) {
        state.closed = true;
        if (!create || state.deleted) return null;
        state = null;
      }
      if (!state && create) {
        state = { id, scope: scope(), closed: false, deleted: false, tail: Promise.resolve() };
        states.set(id, state);
      }
      return state;
    }
    async function handlers(state) {
      if (!state.handlers) state.handlers = (async () => {
        const info = await ctx.session.get({ sessionID: state.id });
        if (!active(state) || info?.id !== state.id || !validId(info.location?.directory)) return null;
        measure(() => figures.lineage(info));
        const fetchImpl = async (...args) => {
          if (!active(state)) throw new Error("OpenCode session scope is no longer active.");
          const result = await fetch(...args);
          if (!active(state)) throw new Error("OpenCode session scope is no longer active.");
          return scopedResponse(result, () => active(state));
        };
        state.startupSkills = await sessionSkills({ source: "startup", nativeSessionId: state.id, fetchImpl }, process.env);
        if (!active(state)) return null;
        const client = { app: { log: async ({ body }) => { if (active(state)) log(body.level, body.message); } } };
        const hooks = await createHandlers({
          directory: info.location.directory, client, isActive: () => active(state),
          nativeContextAuthority: false, measurements: measurements(state),
          onInvalidate: clear => { state.clear = clear; if (!active(state)) clear(); },
          fetchImpl,
        });
        if (!active(state)) return null;
        await hooks.event?.({ event: { type: "session.created", properties: { info: { id: state.id, parentID: info.parentID } } } });
        return active(state) ? hooks : null;
      })();
      const pending = state.handlers;
      try {
        const result = await pending;
        if (!result && active(state) && state.handlers === pending) state.handlers = null;
        return result;
      } catch (error) {
        if (active(state) && state.handlers === pending) state.handlers = null;
        throw error;
      }
    }
    function enqueue(state, run) {
      if (!state) return Promise.resolve();
      const task = state.tail.then(async () => {
        if (!active(state)) return;
        const hooks = await handlers(state);
        if (hooks && active(state)) await run(hooks, state);
      });
      // A failed optional hook must not break the host or poison later turns.
      state.tail = task.catch(() => {});
      return state.tail;
    }
    async function cleanup() {
      // One-shot hosts exit at idle. Wait only for sends the turn already started.
      if (pending.size) {
        let stop;
        await Promise.race([
          Promise.allSettled(pending),
          new Promise(resolve => { stop = deliveryTimer(3000, resolve); }),
        ]);
        stop();
        pending.clear();
      }
      disposed = true;
      figures.dispose();
      for (const state of states.values()) invalidate(state);
      states.clear();
      controller.abort();
    }
    try {
      registrations.push(await ctx.session.hook("prompt", event => {
        if (event.metadata?.synthetic === true || event.metadata?.ignored === true) return;
        const at = Date.now();
        const state = stateFor(event.sessionID, true);
        // Hooks check the scope. An open delivery keeps its original destination.
        const candidate = state && measure(() => figures.reserve(event, () => live(state), !state.handlers, at));
        return enqueue(state, async hooks => {
          if (typeof event.prompt?.text !== "string") return;
          // A reset loses the old lineage even if the guidance hooks survived.
          if (candidate && !figures.find(state.id)?.verified) {
            try {
              const info = await ctx.session.get({ sessionID: state.id });
              if (active(state) && info?.id === state.id) measure(() => figures.lineage(info));
            } catch { measure(() => figures.reset(state.id)); }
          }
          state.candidate = candidate;
          try {
            await hooks["chat.message"]?.(
              { sessionID: event.sessionID, messageID: event.messageID },
              { message: { id: event.messageID, role: "user", sessionID: event.sessionID }, parts: [{ type: "text", text: event.prompt.text }] },
            );
          } finally { delete state.candidate; }
        });
      }));
      for (const kind of ["context", "title", "generate", "compaction"]) {
        registrations.push(await ctx.session.hook(kind, event => {
          measure(() => figures.context(event.sessionID, kind));
          return enqueue(stateFor(event.sessionID), async (hooks, state) => {
            if (!Array.isArray(event.system)) return;
            const output = { system: [] };
            await hooks["experimental.chat.system.transform"]?.({ sessionID: event.sessionID }, output);
            if (!active(state)) return;
            event.system.push(...[state.startupSkills, ...output.system].filter(text => typeof text === "string" && text.trim()).map(text => ({ type: "text", text })));
          });
        }));
      }
      registrations.push(await ctx.session.hook("experimental.idle", event => {
        measure(() => figures.context(event.sessionID, "experimental.idle", event.background));
        return enqueue(stateFor(event.sessionID), async hooks => {
          await hooks.event?.({ event: { type: "session.idle", properties: { sessionID: event.sessionID } } });
        });
      }));
      registrations.push(await ctx.tool.hook("execute.before", event => {
        measure(() => figures.before(event));
      }));
      registrations.push(await ctx.tool.hook("execute.after", event => {
        const at = Date.now();
        const state = stateFor(event.sessionID);
        if (!state || !["completed", "error"].includes(event.status)) return;
        const input = { sessionID: event.sessionID, messageID: event.messageID, callID: event.id, tool: event.tool, args: event.input };
        let output = event.status === "completed" ? event.result : { isError: true, error: event.error };
        const slot = measure(() => {
          if (!own(event.tool) && event.tool !== "subagent") return;
          if (own(event.tool) && output?.output && typeof output.output === "object")
            output = { content: [{ type: "text", text: JSON.stringify(output.output) }] };
          return figures.after(event, input, output, at);
        });
        return enqueue(state, async hooks => {
          state.slot = slot;
          try { await hooks["tool.execute.after"]?.(input, output); }
          finally { delete state.slot; }
        });
      }));
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
            if (disposed) break;
            const id = event.data?.sessionID;
            if (!validId(id)) continue;
            measure(() => figures.receive(event));
            if (event.type === "session.deleted") {
              const state = states.get(id);
              if (state) { invalidate(state); state.deleted = true; }
              continue;
            }
            if (event.type === "session.created") { void enqueue(stateFor(id, true), async () => {}); continue; }
            if (["session.execution.failed", "session.execution.interrupted"].includes(event.type)) {
              const state = states.get(id);
              if (state && active(state)) {
                invalidate(state);
                try { log("info", "OpenCode execution ended without successful completion. Remembrance retains pending work and refreshes guidance on the next prompt."); } catch {}
              }
              continue;
            }
            // Message/part events are intentionally not interpreted as native
            // prompts; the V2 prompt callback owns this admission boundary.
            if (event.type !== "permission.replied") continue;
            void enqueue(stateFor(id), async hooks => {
              await hooks.event?.({ event: { type: event.type, properties: { ...event.data } } });
            });
          }
        } catch {
          // Abort and host event-stream failures are advisory, content-free.
        } finally {
          figures.dispose();
        }
      })();
    } catch (error) {
      await cleanup();
      await Promise.allSettled(registrations.map(registration => registration.dispose()));
      throw error;
    }
    return cleanup;
  };
}


const own = tool => typeof tool === "string" && tool.startsWith("remembrance_");
const queue = delivery => delivery === "queue";
const matches = (slot, call, mid, sid) => slot.call === call && slot.mid === mid && slot.sid === sid;

function clearStream(s) {
  delete s.last;
  delete s.event;
  delete s.current;
  delete s.stopped;
  delete s.background;
  delete s.wake;
  delete s.title;
  delete s.compaction;
  s.contexts = 0;
}

// The durable inbox gives a step its user. The session callback gives it
// permission. Neither the newest prompt nor a host usage snapshot does both.
export class V2Figures extends Figures {
  find(id) {
    return this.sessions.get(key("session", id));
  }
  reset(id) {
    const s = this.find(id);
    if (s) this.drop(s.root);
  }
  answer(ticket, answer) {
    const c = this.sessions.get(ticket?.sid)?.root.candidates.get(ticket?.user);
    if (c && c.ticket === ticket) delete c.ticket;
    super.answer(ticket, answer);
  }
  reserve(e, active, fresh = true, at = Date.now()) {
    const sid = key("session", e.sessionID);
    if (!sid || !["queue", "steer"].includes(e.delivery)) return;
    if (!this.sessions.has(sid)) {
      this.session(sid, null, true);
      const s = this.sessions.get(sid);
      if (!s) return;
      s.first = fresh;
    }
    const c = this.prompt(e, { role: "user", id: e.messageID, sessionID: e.sessionID });
    if (c) {
      const s = this.sessions.get(sid);
      if (active && !s.parent) s.root.sender.active = active;
      c.entry = at;
      c.queued = queue(e.delivery);
      c.ticket = this.query(e.sessionID, c);
    }
    return c;
  }
  lineage(info) {
    const s = this.find(info.id);
    if (!s) return;
    const parent = info.parentID == null ? null : key("session", info.parentID);
    const fork = info.fork == null ? null : key("session", info.fork.sessionID);
    if ((info.parentID != null && !parent) || (info.fork && !fork) ||
        (s.parent && s.parent !== parent) || (s.fork && s.fork !== fork) ||
        (s.created && !s.parent && parent)) return this.drop(s.root);
    // A helper prompt (and this read) can precede the creation event.
    if (!s.parent && parent) s.expected = parent;
    if (fork) { s.first = false; s.root.book.lost = true; }
    delete s.fork;
    s.verified = true;
  }
  created(sid, parent) {
    let s = this.sessions.get(sid);
    if (!parent) {
      if (!s) this.session(sid, null, false);
      s = this.sessions.get(sid);
      if (s && !s.created && !s.parent && !s.current && !s.expected && !s.fork) {
        s.created = true;
        s.root.book.lost = false;
      }
      return;
    }
    if (s?.parent) return;
    const pending = s?.root;
    if (pending && (s.current || (s.verified && s.expected !== parent))) return this.drop(pending);
    const prompts = pending ? [...pending.candidates.values()] : [];
    if (pending) this.drop(pending);
    this.session(sid, parent, false);
    const child = this.sessions.get(sid);
    if (!child) return;
    child.created = true;
    child.verified = s?.verified;
    const r = child.root;
    child.title = s?.title;
    if (s?.title || prompts.some(c => c.title || c.early)) invalidate(r);
    for (const c of prompts) {
      if (r.candidates.size >= 16 || r.tickets.size >= 16) return this.drop(r);
      r.candidates.set(c.user, c);
      if (c.ticket && !c.ready) r.tickets.add(c.ticket);
    }
  }
  context(id, kind, background) {
    const s = this.find(id);
    if (!this.check(s?.root)) return;
    const r = s.root;
    if (kind === "experimental.idle") {
      if (background?.length && !s.parent) {
        s.background = true;
        if (background.length !== 1 || r.sessions.size !== 2) this.incomplete(r);
      }
      return;
    }
    if (kind === "title" || kind === "compaction") {
      if (kind === "title") s.title = true;
      invalidate(r);
      for (const c of r.candidates.values()) c.title = true;
      return;
    }
    if (kind !== "context" || !r.candidates.size) return;
    if (!r.cap) for (const c of r.candidates.values()) c.early = true;
    s.contexts = (s.contexts ?? 0) + 1;
    if (s.contexts > 16) return this.drop(r);
    this.pair(s);
  }
  pair(s) {
    if (!s.contexts || !s.current || !s.verified || (s.expected && !s.parent)) return;
    const c = s.current;
    if (!s.assistants.size) return;
    const a = [...s.assistants.values()].find(a => !a.bound && a.user === c.user);
    if (!a) return;
    s.contexts--;
    c.waiting = true;
    this.match(s, c);
  }
  incomplete(r) {
    invalidate(r);
    if (r.turn) r.turn.unsettled = true;
  }
  // At a provisional stop only the issuing session stops. A background
  // helper can still finish, and its proved wake continues the same turn.
  finish(s, a) {
    if (!a.bound || !a.done) return;
    const r = s.root, t = r.turn;
    if (!t || a.owner !== t) return;
    if (t.tokens && (!a.step || !usage(r, () => record(t.x, a.position, a.id, a.step.part, a.step.n, a.finish))))
      invalidate(r);
    s.assistants.delete(a.id);
    if (a.finish === "tool-calls") return;
    if (a.finish !== "stop") invalidate(r);
    s.stopped = a.at;
    this.retire(r, s.sid);
  }
  retire(r, sid) {
    for (const slot of r.links.values()) {
      if (sid && slot.sid !== sid) continue;
      // Only outstanding callbacks can collide with later answers. A
      // host script alone, or a returned helper, cannot do that.
      if (slot.task) {
        invalidate(r);
        slot.invalid = true;
        r.links.delete(slot.id);
      } else if (slot.wrapper) {
        if (![...r.links.values()].some(other => !other.task && !other.wrapper &&
            other.sid === slot.sid && other.mid === slot.mid && !other.entered))
          r.links.delete(slot.id);
      } else if (!slot.proven && slot.entered) this.lose(r);
    }
    super.retire(r, sid);
  }
  seal(r, nextUser) {
    const s = r.sessions.get(r.sid);
    if (!r.turn || !s) return;
    if (s.contexts && !nextUser) invalidate(r);
    if (s.wake) this.incomplete(r);
    r.turn.end = s.stopped;
    r.turn.ended = true;
    const incomplete = r.turn.unsettled;
    super.seal(r, nextUser);
    // Keep the stop time for waiting prompts, but discard deferred proof.
    if (incomplete) {
      r.book.clear();
      r.book.lost = true;
      r.confirmed.clear();
    }
    delete s.merged;
    s.assistants.clear();
    delete s.current;
    delete s.stopped;
    delete s.title;
    delete s.background;
    delete s.wake;
    if (!nextUser && !r.candidates.size) clearStream(s);
  }
  ordered(s, e) {
    const { durable, data, type } = e;
    const r = s.root;
    const n = durable?.seq;
    if (durable?.aggregateID !== data.sessionID || !Number.isSafeInteger(n) || n < 0 || !e.id)
      return this.drop(r);
    const id = key("event", e.id, s.sid + type);
    const digest = i => key("seq", String(i), s.sid);
    if (!id) return this.drop(r);
    if (s.last && digest(n - 1) !== s.last) {
      if (s.last === digest(n) && s.event === id) {
        if (type === "session.step.ended" && r.turn?.tokens) usage(r, () => {
          const past = lookup(r.turn.x, key("assistant", data.assistantMessageID, s.sid));
          if (!past || past.n !== sumFields(data.tokens) || past.reason !== data.finish) invalidate(r);
        });
        return false;
      }
      invalidate(r);
      if (s.title && digest(n - 2) === s.last) s.title = false;
      else if (s.compaction) {
        // Prove a forward gap without retaining a raw sequence number.
        let gap = 2;
        while (gap <= 1025 && gap <= n && digest(n - gap) !== s.last) gap++;
        if (gap > n || gap > 1025) return this.drop(r);
      } else return this.drop(r);
    }
    s.last = digest(n);
    s.event = id;
    return true;
  }
  inbox(s, e) {
    const { data: d, type } = e, r = s.root;
    const user = key("user", d.inboxID, s.sid);
    if (!user) return this.drop(r);
    const c = r.candidates.get(user);
    if (type === "session.inbox.enqueued") {
      if (s.copyNext && !r.candidates.size) {
        s.copyNext = false;
        s.copy = user;
        return;
      }
      if (d.item?.type === "synthetic") {
        const m = d.item.payload?.metadata;
        const child = r.sessions.get(key("session", m?.childID));
        if (m?.source === "subagent" && m.state === "completed" && child?.parent === s.sid &&
            child.launch.confirmed && !child.launch.invalid && child.launch.owner === r.turn && !child.woken && !s.wake) {
          s.wake = user;
          child.woken = true;
        }
        return;
      }
      if (!c || c.enqueued || d.item?.type !== "user" ||
          !["queue", "steer"].includes(d.item.delivery) || c.queued !== queue(d.item.delivery))
        return this.drop(r);
      if (s.first && e.durable.seq === 1 && !s.parent && !s.expected && !s.fork && s.verified) r.book.lost = false;
      s.first = false;
      c.enqueued = true;
      return;
    }
    if (!s.executing) return this.drop(r);
    if (s.copy === user && !s.current) { delete s.copy; return; }
    if (s.wake === user && s.current) {
      delete s.wake;
      delete s.stopped;
      delete s.background;
      return;
    }
    if (s.current) {
      if (!s.stopped || !c?.enqueued || c === s.current || s.parent) {
        this.incomplete(r);
        s.merged = true;
        return;
      }
      if (s.background) this.incomplete(r);
      this.seal(r, user);
    }
    if (!c?.enqueued || s.copy || c.sid !== s.sid || !this.check(r)) return this.drop(r);
    s.current = c;
  }
  step(s, e) {
    const { data: d } = e, r = s.root;
    const mid = key("assistant", d.assistantMessageID, s.sid);
    if (!mid || !s.executing || !s.current || s.stopped) return invalidate(r);
    const a = s.assistants.get(mid);
    if (e.type === "session.step.started") {
      if (a?.anticipated) { delete a.anticipated; return; }
      if (a || s.assistants.size || assistantsFull(r) || (r.turn?.tokens && usage(r, () => lookup(r.turn.x, mid))))
        return invalidate(r);
      if (!s.current.ready) s.current.early = true;
      s.assistants.set(mid, { id: mid, user: s.current.user });
      this.pair(s);
      return;
    }
    if (!a || a.done || a.anticipated) return invalidate(r);
    a.at = Date.now();
    a.done = true;
    a.finish = d.finish === "stop" || d.finish === "tool-calls" ? d.finish : "other";
    if (r.turn?.tokens && r.cap?.tokens) usage(r, () => {
      const part = s.event;
      const n = sumFields(d.tokens);
      if (!n || !part || lookup(r.turn.x, part, true)) return invalidate(r);
      a.step = { n, part };
    });
    this.finish(s, a);
  }
  receive(e) {
    const { type, data: d } = e;
    const sid = key("session", d?.sessionID);
    if (!sid) return;
    if (type === "session.created" || type === "session.forked") {
      const parent = key("session", d.parentID);
      if (d.parentID != null && !parent) return;
      if (type === "session.created") return this.created(sid, parent);
      if (!parent || this.sessions.has(sid)) return;
      this.session(sid, null, true);
      const fork = this.sessions.get(sid);
      if (fork) { fork.fork = parent; fork.copyNext = true; }
      return;
    }
    const s = this.sessions.get(sid), r = s?.root;
    if (!this.check(r)) return;
    if (type === "session.deleted") return this.drop(r);
    if (type === "session.tool.progress") return this.tool(s, e);
    if (!s.last && type !== "session.inbox.enqueued") {
      if (e.durable) delete s.copyNext;
      return;
    }
    if (!e.durable && !["session.execution.failed", "session.execution.interrupted"].includes(type)) {
      if (["session.step.started", "session.step.ended", "session.inbox.delivered", "session.inbox.enqueued",
        "session.tool.called", "session.tool.input.started", "session.execution.succeeded"].includes(type)) this.drop(r);
      return;
    }
    if (e.durable && !this.ordered(s, e)) return;
    switch (type) {
      case "session.inbox.enqueued":
      case "session.inbox.delivered": return this.inbox(s, e);
      case "session.execution.started": s.executing = true; return;
      case "session.step.started":
      case "session.step.ended": return this.step(s, e);
      case "session.retry.scheduled":
      case "session.step.failed": return invalidate(r);
      case "session.compaction.started": s.compaction = true; invalidate(r); return;
      case "session.compaction.ended":
      case "session.compaction.failed": delete s.compaction; invalidate(r); return;
      case "session.tool.input.started":
      case "session.tool.called":
      case "session.tool.failed":
      case "session.tool.success": return this.tool(s, e);
      case "session.execution.failed":
      case "session.execution.interrupted":
        this.incomplete(r);
        if (s.parent) { s.ended = true; s.launch.invalid = true; return; }
        if (!r.turn) return this.drop(r);
        s.stopped ??= Date.now();
        return this.seal(r);
      case "session.execution.succeeded": {
        s.executing = false;
        if (!s.stopped) return this.drop(r);
        if (s.parent) { s.ended = true; return; }
        const children = [...r.sessions.values()].filter(child => child.parent);
        if (s.background && !r.turn?.unsettled && children.length === 1 &&
            children[0].launch.confirmed && !children[0].launch.invalid) return;
        if (children.some(child => !child.ended || !child.woken)) this.incomplete(r);
        this.seal(r);
      }
    }
  }


  // Host tool IDs describe wrappers. Only our paired callbacks identify an
  // individual call, including two calls made by the same script.
  proof(r, slot) {
    for (const w of r.links.values()) {
      if (!w.wrapper || !w.called || w.sid !== slot.sid || w.mid !== slot.mid || w.invalid) continue;
      if ((w.call === slot.call && w.method === slot.method) || (slot.code && w.execute)) return true;
    }
    return false;
  }
  before(e) {
    if (!own(e.tool)) return;
    const s = this.find(e.sessionID), r = s?.root;
    if (!this.check(r)) return;
    const call = key("call", e.id, s.sid), mid = key("assistant", e.messageID, s.sid);
    let a = s.assistants.get(mid);
    // A callback can outrun the subscription. Reserve only a unique
    // outstanding request. Its step and live tool still have to arrive.
    if (!a && mid && s.executing && s.current?.ready && s.contexts === 1 && !s.stopped &&
        !s.merged && !s.assistants.size && !assistantsFull(r)) {
      a = { id: mid, user: s.current.user, anticipated: true };
      s.assistants.set(mid, a);
      this.pair(s);
    }
    const id = key("pair", e.id, s.sid);
    if (!call || !mid || r.links.has(id) || r.links.size >= 32) {
      this.blocked = true;
      return this.drop(r);
    }
    const slot = { task: false, sid: s.sid, call, mid, id, method: methodIndex(e.tool), code: e.codemode === true,
      owner: a?.owner, position: a?.position, invalid: !!(this.blocked || this.fence || !a?.bound ||
        a.done || a.owner !== r.turn || s.stopped || s.merged || s.ended) };
    for (const other of r.links.values()) {
      if (other.wrapper || other.task || other.finished || other.terminal) continue;
      other.overlap = slot.overlap = true;
    }
    slot.proven = this.proof(r, slot);
    r.links.set(id, slot);
  }
  after(e, input, output, at) {
    const s = this.find(e.sessionID), r = s?.root;
    if (!this.check(r, at)) return;
    const call = key("call", e.id, s.sid), mid = key("assistant", e.messageID, s.sid);
    if (e.tool === "subagent") {
      const w = [...r.links.values()].find(w => w.task && matches(w, call, mid, s.sid));
      return this.helper(r, w, e.result?.metadata?.sessionID, "after", e.status !== "completed");
    }
    const slot = r.links.get(key("pair", e.id, s.sid));
    if (!slot || !matches(slot, call, mid, s.sid) || slot.method !== methodIndex(e.tool) || slot.entered) return;
    if (s.merged || s.stopped || slot.invalid) return;
    const { failed, ignored } = toolOutcome(e.tool.toLowerCase(), output);
    const taken = this.take(input, output, e.status !== "completed" || failed || ignored, at, slot);
    if (taken?.mark && [...r.sessions.values()].some(session => session.contexts ||
        [...session.assistants.values()].some(a => !a.bound))) {
      // An unmatched request may already contribute to this prefix.
      r.turn.x.marks = r.turn.x.marks.filter(m => m !== taken.mark);
      delete taken.mark;
    }
    return taken;
  }
  observed(slot, input, output, result, before) {
    const s = this.find(input.sessionID);
    if (!s) return;
    if (slot && !slot.proven && (result.opened.length || result.closed.length)) return this.lose(s.root);
    this.observe(slot, input, output, result, before);
    if (slot?.finished && slot.proven) s.root.links.delete(slot.id);
  }
  helper(r, w, id, kind, failed) {
    const child = key("session", id), edge = r.sessions.get(child);
    if (!w?.called || !child || failed || !edge || edge.launch !== w || w.child !== child) {
      if (w) {
        w.invalid = true;
        if (failed || kind === "success") r.links.delete(w.id);
      }
      return invalidate(r);
    }
    w[kind] = true;
    if (w.after && w.success && !w.invalid) {
      w.confirmed = true;
      r.links.delete(w.id);
    }
  }
  tool(s, e) {
    const { data: d, type } = e, r = s.root;
    const mid = key("assistant", d.assistantMessageID, s.sid), call = key("call", d.id, s.sid);
    if (!mid || !call) return invalidate(r);
    const a = s.assistants.get(mid);
    const w = [...r.links.values()].find(w => (w.wrapper || w.task) && matches(w, call, mid, s.sid));
    if (type === "session.tool.input.started") {
      const task = d.name === "subagent", execute = d.name === "execute";
      if (!task && !execute && !own(d.name)) return;
      const id = key("part", e.id, s.sid);
      if (!id || w || r.links.size >= 32 || r.links.has(id)) return this.drop(r);
      r.links.set(id, { sid: s.sid, call, mid, id, task, execute, wrapper: !task,
        method: methodIndex(d.name), owner: a?.owner, position: a?.position,
        invalid: !a?.bound || a.owner !== r.turn || s.merged || s.ended || s.stopped });
      return;
    }
    if (!w) return;
    if (type === "session.tool.called") {
      if (w.called || a?.anticipated) return this.drop(r);
      if (w.invalid || !a?.bound) return;
      w.called = true;
      for (const slot of r.links.values()) {
        if (slot.wrapper || slot.task || slot.proven || slot.invalid || !this.proof(r, slot)) continue;
        slot.proven = true;
        if (slot.finished) r.links.delete(slot.id);
      }
      return;
    }
    if (w.task) {
      const id = d.metadata?.sessionID;
      if (type === "session.tool.progress" && id == null) return;
      return this.helper(r, w, id, type === "session.tool.progress" ? "progress" : "success", type === "session.tool.failed");
    }
    if (type === "session.tool.progress") return;
    if (w.crossed) this.fence--;
    r.links.delete(w.id);
    for (const slot of r.links.values()) {
      if (slot.wrapper || slot.task || slot.sid !== s.sid || slot.mid !== mid || this.proof(r, slot)) continue;
      if (!slot.proven && slot.entered) this.lose(r);
      if (slot.crossed) this.fence--;
      r.links.delete(slot.id);
    }
  }
}
