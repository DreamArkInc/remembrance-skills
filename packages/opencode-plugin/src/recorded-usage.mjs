export function inclusive(t) {
  const sum = sumFields(t);
  return sum === t?.total ? sum : null;
}
export function sumFields(t) {
  const fields = [
    t?.input,
    t?.cache?.read,
    t?.cache?.write,
    t?.output,
    t?.reasoning,
  ];
  if (!fields.every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const sum = fields.reduce((a, b) => a + b, 0);
  return Number.isSafeInteger(sum) && sum > 0 && sum <= 1e9
    ? sum
    : null;
}
export function freshUsage() {
  return {
    records: Buffer.alloc(1024 * 32),
    count: 0,
    next: 0,
    sum: 0,
    open: new Set(),
    marks: [],
    bad: false,
  };
}
export function refuse(x) {
  x.bad = true;
  x.records = null;
  x.sum = 0;
  x.open.clear();
  for (const mark of x.marks) {
    mark.owed.clear();
    mark.sum = 0;
  }
  x.marks.length = 0;
  return null;
}
export function begin(x) {
  if (x.bad || x.next >= 1024 || x.open.size >= 16) return refuse(x);
  x.open.add(++x.next);
  return x.next;
}
export function cut(x, chain) {
  if (x.bad || x.marks.length >= 32 || chain.length > 9) return null;
  for (const pos of x.open) if (!chain.includes(pos)) return null;
  const mark = { sum: x.sum, owed: new Set(x.open) };
  x.marks.push(mark);
  return mark;
}
export function complete(x, pos, n) {
  if (
    x.bad ||
    !x.open.delete(pos) ||
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > 1e9 ||
    x.sum + n > 1e9
  )
    return refuse(x);
  x.sum += n;
  if (x.marks.length)
    for (const m of x.marks) if (m.owed.delete(pos)) m.sum += n;
  return true;
}
export function readCut(x, m) {
  if (
    x.bad ||
    x.open.size ||
    !m ||
    !x.marks.includes(m) ||
    m.owed.size ||
    !Number.isSafeInteger(m.sum) ||
    m.sum < 1 ||
    m.sum > 1e9
  )
    return null;
  return m.sum;
}

// A row contains the two session-scoped digests, total and signed position.
// The sign distinguishes the final response from a tool step.
export function record(x, pos, assistant, part, n, reason) {
  if (!complete(x, pos, n)) return null;
  const off = x.count++ * 32;
  x.records.write(assistant, off, 12, "hex");
  x.records.write(part, off + 12, 12, "hex");
  x.records.writeUInt32LE(n, off + 24);
  x.records.writeInt32LE(reason === "stop" ? pos : -pos, off + 28);
  return true;
}
export function lookup(x, id, byPart = false) {
  if (!x?.count || x.bad) return null;
  // Only row boundaries can match. Skip the hex conversion for other
  // prefixes and compare the full digest on every candidate.
  const bytes = x.records;
  const offset = byPart ? 12 : 0;
  const first = Number.parseInt(id.slice(0, 2), 16);
  for (let i = offset; i < x.count * 32; i += 32) {
    if (bytes[i] !== first || bytes.toString("hex", i, i + 12) !== id) continue;
    const row = i - offset;
    return {
      part: bytes.toString("hex", row + 12, row + 24),
      n: bytes.readUInt32LE(row + 24),
      reason: bytes.readInt32LE(row + 28) > 0 ? "stop" : "tool-calls",
    };
  }
  return null;
}
