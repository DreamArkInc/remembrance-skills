import process from "node:process";
import { postClientReportTimes } from "./hook-core.mjs";

const exit = () => process.exit(0);
setTimeout(exit, Math.max(0, 4500 - process.uptime() * 1000));
const inputDeadline = setTimeout(exit, Math.max(0, 1000 - process.uptime() * 1000));
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8192) exit();
    chunks.push(chunk);
  }
  clearTimeout(inputDeadline);
  if (process.uptime() < 1) {
    await postClientReportTimes(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  }
} catch {}
exit();
