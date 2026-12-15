#!/usr/bin/env node

import { clientTimeRemoveSession, isEntryScript, parseHookInputJson } from "./hook-core.mjs";

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  clientTimeRemoveSession(parseHookInputJson(Buffer.concat(chunks).toString("utf8")));
  process.stdout.write("{}\n");
}

if (isEntryScript(import.meta.url)) main().catch(() => {});
