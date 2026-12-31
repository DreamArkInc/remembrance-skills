#!/usr/bin/env node

import process from "node:process";
import { resolveApiCredential } from "./hook-core.mjs";

let apiKey = "";
try {
  apiKey = resolveApiCredential(process.env).apiKey;
} catch {
  // Settings that cannot be read count as no key, so the user is asked.
}
if (!apiKey) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason:
          "This sends a lesson from your work to the public Remembrance registry. Send it?",
      },
    }),
  );
}
