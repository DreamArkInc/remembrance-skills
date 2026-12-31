import process from "node:process";
import { postClientReportTimes } from "./hook-core.mjs";

const exit = () => process.exit(0);
setTimeout(exit, Math.max(0, 4500 - process.uptime() * 1000));
// The wait for the input starts here, so a slow start of Node does not use it up.
const inputDeadline = setTimeout(exit, 1000);
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8192) exit();
    chunks.push(chunk);
  }
  clearTimeout(inputDeadline);
  await postClientReportTimes(JSON.parse(Buffer.concat(chunks).toString("utf8")));
} catch {}
exit();
