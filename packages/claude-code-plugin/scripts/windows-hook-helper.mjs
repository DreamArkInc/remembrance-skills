import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

export const hookScripts = Object.freeze([
  "session-start.mjs", "query-on-prompt.mjs", "record-detail-open.mjs", "report-host-policy-denial.mjs",
  "route-local-memory.mjs", "contribute-on-stop.mjs", "subagent-start.mjs", "session-end.mjs",
  "client-report-time-send.mjs",
]);

export function isHookEntry(path) {
  if (!path) return false;
  const scripts = dirname(fileURLToPath(import.meta.url));
  if (hookScripts.includes(relative(scripts, path))) return true;
  try {
    return hookScripts.includes(relative(scripts, realpathSync(path)));
  } catch {
    return false;
  }
}

export const hookProcess = isMainThread && process.platform === "win32" && isHookEntry(process.argv[1]);
export let helperAvailable = true;
let failures = 0;
let worker;
let bootstrap;
let sequence = 0;

function closeWorker() {
  const previous = worker;
  worker = undefined;
  previous?.postMessage(null);
}

export function discardHelper() {
  if (!worker) return;
  helperAvailable = ++failures < 2;
  closeWorker();
}

export function askHelper(executable, args, env, metadata, limits) {
  const deadline = performance.now() + limits.timeoutMs;
  const key = JSON.stringify(env);
  if (worker && bootstrap !== key) closeWorker();
  if (!helperAvailable) throw new Error("Windows helper unavailable");
  if (!worker) {
    bootstrap = key;
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: { type: "windows-hook-checks", executable, args, env, limits },
        env, execArgv: [], stdout: true, stderr: true,
      });
    } catch (error) {
      helperAvailable = ++failures < 2;
      throw error;
    }
    const current = worker;
    current.on("error", () => { if (current === worker) discardHelper(); });
    current.unref();
  }

  // A retired worker cannot signal or overwrite the next request.
  const id = ++sequence;
  const buffer = new SharedArrayBuffer(4 + limits.outputBytes);
  const state = new Int32Array(buffer, 0, 1);
  try {
    worker.postMessage({ id, metadata, buffer });
    Atomics.wait(state, 0, 0, Math.max(0, deadline - performance.now()));
    const size = Atomics.load(state, 0);
    if (size <= 0 || size > limits.outputBytes || performance.now() > deadline) {
      throw new Error("Windows helper unavailable");
    }
    const line = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 4, size));
    if (!line.startsWith(id + ":")) throw new Error("Unexpected Windows helper reply");
    const reply = line.slice(String(id).length + 1);
    if (/^WINDOWS_ACL_ERROR:\{[^\r\n]{1,1024}\}$/u.test(reply)) {
      const failure = JSON.parse(reply.slice("WINDOWS_ACL_ERROR:".length));
      if (!Number.isInteger(failure.win32) || !Number.isInteger(failure.hresult)) throw new Error("Bad native error");
      throw Object.assign(new Error("Windows check refused"), { stderr: reply, status: 1, nativeRefusal: true });
    }
    return reply;
  } catch (error) {
    if (!error?.nativeRefusal) discardHelper();
    throw error;
  }
}

if (!isMainThread && workerData?.type === "windows-hook-checks") {
  const { executable, args, env, limits } = workerData;
  let child, pending, timer;
  let dead = false;
  let used = 0;
  function finish(size) {
    clearTimeout(timer);
    if (!pending) return;
    const state = new Int32Array(pending, 0, 1);
    pending = undefined;
    Atomics.store(state, 0, size);
    Atomics.notify(state, 0);
  }
  // Keep the port open to refuse a request arriving after a failed start or idle exit.
  function stop() {
    if (!dead) {
      dead = true;
      child?.kill();
    }
    finish(-1);
  }
  process.on("uncaughtException", stop);
  parentPort.on("message", request => {
    if (!request || pending) {
      stop();
      parentPort.close();
      return;
    }
    pending = request.buffer;
    if (dead) return finish(-1);
    used = 0;
    timer = setTimeout(stop, limits.timeoutMs);
    child.stdin.write(request.id + ":" + request.metadata + "\n", "ascii");
  });
  try {
    child = spawn(executable, args, { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    child.on("error", stop);
    child.on("exit", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.on("end", stop);
    child.stdout.on("data", chunk => {
      if (!pending || used + chunk.length > limits.outputBytes) return stop();
      const end = chunk.indexOf(10);
      if (end !== -1 && end !== chunk.length - 1) return stop();
      new Uint8Array(pending, 4).set(chunk, used);
      used += chunk.length;
      if (end !== -1) finish(used - 1);
    });
  } catch {
    stop();
  }
}
