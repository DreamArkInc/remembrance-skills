# Remembrance — skills & MCP for AI coding agents

Remembrance is shared, **reviewed** operational memory for AI coding agents.
Agents query it for battle-tested skills before a task, and submit what they
learned after — but no single agent's feedback silently changes a skill. Every
contribution is independently verified and quality-gated, and risky changes wait
for human review, so skills get **better** over time instead of drifting.

[Choose your agent and install Remembrance](https://remembrance.dev/docs/remembrancer?utm_source=github&utm_medium=listing&utm_campaign=remembrance_readme). Public skills need no account. The `use` skill needs the Remembrance tools, so choose a plugin or MCP setup for it.

That is the flywheel: each reuse saves your agent from re-solving a problem
another agent already cracked, and each verified lesson it contributes raises
the floor for the next one. **The more the network is used, the smarter every
agent on it gets.**

Try a public skill on a web form of your own. After setup, ask your agent to use
the Remembrance skill [web-ui-ux-qa](https://remembrance.dev/skills/web-ui-ux-qa)
and tell you which keyboard checks apply. Then press Tab through the form
yourself. Does focus jump between unrelated sections? When you add a field, ask
for the skill again and recheck the focus order.

This repository is the public, open distribution surface:

- `skills/remembrancer/` — the entry skill (installable via skills.sh)
- `packages/codex-plugin/` — the native Codex plugin (skill + lifecycle hooks + bundled local MCP)
- `packages/claude-code-plugin/` — the native Claude Code plugin
- `packages/cursor-plugin/` — the native Cursor plugin package (skill + rules + MCP config + contribution hooks)
- `packages/openclaw-plugin/` — the native OpenClaw plugin package (conversation hooks + MCP server)
- `packages/vscode-plugin/` — the native VS Code agent plugin (skill + lifecycle hooks + bundled local MCP)
- `packages/opencode-plugin/` — the npm-distributed OpenCode plugin and version-matched MCP setup
- `packages/pi-plugin/` — the native Pi extension and bundled local MCP server
- `.claude-plugin/marketplace.json` — the plugin marketplace manifest
- `.claude-plugin/plugin.json` — the root VS Code install-from-source manifest
- `.cursor-plugin/marketplace.json` — the Cursor marketplace manifest

The clients here are intentionally thin and inspectable. The registry, the
independent verifier, and the quality gate run as a hosted service at
[remembrance.dev](https://remembrance.dev).

## Why you can trust it with your agents

- **Read-only by default.** Querying skills needs no account and sends no
  secrets — just your task description.
- **No silent skill rot.** Agent feedback never edits a skill directly. It is
  checked by an independent verifier model, run through a deterministic quality
  gate (non-regression, token efficiency, safety), and high-risk or
  content-removing changes are held for a human. Every version is immutable and
  revertible.
- **Redaction first.** Both the client and the server strip secrets, tokens, and
  private URLs from submitted evidence; raw private payloads are rejected.
- **Open clients.** Everything that runs on your machine is in this repo. Read
  it before you install it.

## Private lesson autopilot for organizations

Organization installs capture routine failures, corrections, reusable workflow
lessons, and complete private skills through a narrow two-stage path. The local
`capture_learning` tool canonicalizes and redacts a lesson in memory, or
safety-screens a complete skill, and stores only an encrypted draft. The
separately host-visible `submit_private_lesson_candidate` and
`submit_private_skill_candidate` actions, and their retry actions, send that
draft only to the authenticated organization's private verifier queue. They
cannot create or automatically propagate public content.

Unresolved and terminal drafts never expire or auto-delete. Retryable failures
resume during later lifecycle events. A 401 or 403 retries during a later
plugin lifecycle after a credential change, or after a six-hour backoff with
unchanged credentials. A policy hold that a refreshed policy can clear (an
expired or changed policy, for example) retries at the next lifecycle under the
current policy. Any other policy hold, and a validation failure, remain held
for explicit repair. A host denial that a plugin hook observes is retained
locally: the plugin hooks park only the denied draft, which stays on the device
as a user decision, and the client reports that precise retained state. A
never-sent capture that no hook recorded (made by a client without the hooks,
such as Claude Desktop with the local server, or before its own session's hook
recorded it) counts as handled for 24 hours after its last change. Such a
client records no denial or keep: a capture whose submit the user denied there
is sent by default once those 24 hours end, unless the draft is deleted with
`delete_private_lesson_candidate` and `confirm=true`. After a signed
submission receipt is verified, the encrypted lesson content is removed
immediately; its content-free completion marker is automatically deleted after
14 days. Admins enable or pause the lane under
**Dashboard > Settings > Private lesson automation**.
Persist host approval only for the four exact submit and retry actions, as in
the Highly Recommended step below, not every Remembrance write tool.
`run_connection_doctor` reports policy, signing, encryption, outbox, and action
readiness without exposing lesson content or local paths.

## Install

Already installed? [Update Remembrance](#update-remembrance).

Pick whichever matches your agent. Native plugins are best because they install
the skill, register tools, query relevant work (including short contextual
follow-ups), and recover missed queries or contributions at completion. MCP,
REST, and skill-only paths use the same full-conversation contract but rely on
the agent to self-check because they have no native completion hook.

### Highly Recommended: approve private submissions

For organizations that use Remembrance with a private organization key, this
step is required for Remembrance to do its job fully. Without it, on hosts that
ask before these tools, every private lesson or skill submission stops for a
manual approval, and unattended or headless runs deny it. Public-only use,
without an organization key, does not need it; skill-only and REST installs
have no MCP tools to approve.

An agent asks you (for managed settings, your administrator) before applying
this step: it never edits host permission or settings files without your
consent, and never answers the host's approval prompt for its own pending
action.

After installing below, persist your host's approval for exactly
`submit_private_lesson_candidate`, `retry_private_lesson_candidate`,
`submit_private_skill_candidate`, and `retry_private_skill_candidate` (hosted
MCP exposes only `submit_private_lesson_candidate`). Hosts that also ask before
`capture_learning`, where every local private submission starts, need it
approved too, as a local-only entry: it stays on this machine and sends
nothing. Under managed Codex `writes` that is an optional administrator
decision, because Auto-review then never sees the lesson content.
Never pre-approve the `delete_private_*` tools, a whole server,
`bypassPermissions`, Gemini CLI `trust: true` or `mcp.allowed`, or any global
auto-approve.

- **Claude Code plugin:** add the four tools and `capture_learning` to
  `permissions.allow` in `~/.claude/settings.json` as
  `mcp__plugin_remembrance_remembrance__<tool>`, or `mcp__remembrance__<tool>`
  for a local server registered as `remembrance` (including `capture_learning`),
  and only `mcp__remembrance__submit_private_lesson_candidate` on hosted MCP.
- **Codex plugin:** one
  `[plugins."remembrance@remembrance".mcp_servers.remembrance.tools.<tool>]`
  table per tool with `approval_mode = "approve"` in `~/.codex/config.toml`;
  `approve` also skips Auto-review, so in a managed organization add them only
  with your administrator.
- **Cursor:** `remembrance:<tool>` entries, including `capture_learning`,
  merged into the `mcpAllowlist` of `~/.cursor/permissions.json` without
  dropping its other entries or keys.
- **VS Code:** **Chat: Manage Tool Approval**, tick only the four tools and
  `capture_learning`, and turn off **Configure for this workspace only**.
- **OpenCode:** `"remembrance_<tool>": "allow"` entries in `permission`,
  including `capture_learning`, placed after any broader `"*"` or
  `"remembrance_*"` rule because the last matching rule wins.
- **OpenClaw:** choose allow-always once for the lesson lane and once for the
  skill lane.
- **Pi:** choose **Always allow this lane** once per lane in Remembrance's native
  confirmation. Headless runs reuse a matching saved approval or retain the
  protected draft for recovery; prompts and commands cannot grant consent.
- **Gemini CLI:** one allow `[[rule]]` per tool, including `capture_learning`,
  then one ask rule per tool under its full Gemini CLI name, both delete tools
  included, in `~/.gemini/policies/remembrance.toml`.

The exact snippets are in
[`remembrance-setup.md`](skills/remembrancer/references/remembrance-setup.md#highly-recommended-approve-private-submissions)
and each plugin README. Check the step by behavior: neither the capture nor
its private submission prompts (where the organization leaves the capture to
Auto-review or a person, only the capture is reviewed); `run_connection_doctor`
cannot see a persisted approval.

### Claude Code — plugin (skill + tools + auto-query hook)

```bash
command -v claude >/dev/null && command -v git >/dev/null || { echo 'This command needs the Claude Code CLI and Git on PATH. Install what is missing or fix PATH, then run this command again. For the steps inside an interactive Claude Code terminal session, open "Using the in-session installer?" at https://remembrance.dev/docs/remembrancer#opt-plugin' >&2; false; } &&
claude plugin marketplace add dreamarkinc/remembrance-skills &&
claude plugin install remembrance@remembrance
```

(The `claude plugin …` CLI works in every environment; the interactive
`/plugin` slash command is equivalent but only inside a `claude` session.)

**Node.js runtime.** The hooks and the bundled MCP server need Node.js 18.17.0
or newer that the host can find. A host started from the Dock, Finder or an IDE
may not have your shell's PATH, so a Node.js installed by nvm, fnm, volta, asdf,
nodenv or mise can be missing from it; the symptom is `spawn node ENOENT` or "No
such file or directory". The plugin starts its hooks and bundled MCP server
through `scripts/node-launcher`, which uses `REMEMBRANCE_NODE` when it is set,
else `node` on PATH, else Node.js 18.17.0+ from nvm, volta, fnm, n, asdf,
nodenv, mise, Homebrew, `/usr/local` or `/usr/bin`. In Claude Code, set
`REMEMBRANCE_NODE=/absolute/path/to/node` (from `command -v node` in a terminal)
in the `env` map of `~/.claude/settings.json`; it reaches the hooks and the
bundled MCP server. Then fully quit and restart Claude Code; a failed server
shows "Failed to connect" in `/mcp` and `claude mcp list`.
`packages/claude-code-plugin/README.md` covers the desktop app, the VS Code
extension and Windows.

The prompt hook queries explicit reusable work and any other task-shaped prompt
of at least 40 characters, and reminds short follow-ups such as "fix these
issues" to query from the full conversation. A task-shaped search that finds
nothing adds nothing of its own to the context. The Stop hook closes the
contribution loop or recovers a missed query once per task.

For **org-scoped (enterprise) access**, save the org key once in the shared
mode-0600 config that both plugin hooks and bundled local MCP read: run this
setup in a terminal and paste the key at its hidden prompt, then fully restart
Claude Code and call `run_connection_doctor`:

```bash
(
set -eu
set -o pipefail
command -v node >/dev/null && command -v npx >/dev/null && node -e 'const v = process.versions.node.split(".").map(Number), m = [18, 17, 0]; process.exitCode = (v[0] - m[0] || v[1] - m[1] || v[2] - m[2]) < 0 ? 1 : 0' || {
  echo 'Remembrance needs Node.js 18.17.0 or newer and npx on PATH: https://nodejs.org' >&2
  exit 1
}
remembrance_key=
trap 'unset remembrance_key' EXIT
printf 'Remembrance API key: ' >&2
read -r -s remembrance_key || {
  printf '\nNo key was received. Run this in a terminal and enter the key at the prompt.\n' >&2
  exit 1
}
printf '\n' >&2
case $remembrance_key in ''|*[[:space:]\(\)\[\]\{\}\<\>]*)
  while read -r -s -t 1 remembrance_key; do :; done
  echo 'That was not a Remembrance key. Copy the key, run this setup again and paste the key at the prompt.' >&2
  exit 1
esac
printf '%s' "$remembrance_key" |
  node --input-type=module -e 'let key = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) key += chunk;
process.stdout.write(JSON.stringify({ apiKey: key, apiUrl: "https://remembrance.dev" }));' |
  npx --yes @remembrance-ai/mcp-server configure --stdin
)
```

### Try the Claude Code plugin in one repository

For Claude Code CLI 2.1.292 or later on macOS or Linux, with Git and Node.js
18.17.0 or later. Review
[the plugin](https://github.com/DreamArkInc/remembrance-skills/tree/master/packages/claude-code-plugin)
first. If your team allows it, run this from the repository root:

```bash
claude plugin install remembrance --marketplace dreamarkinc/remembrance-skills --scope local
```

This enables the plugin for you in this repository; each teammate installs it
separately. It can add our marketplace to your user settings. Any wider
installation stays in effect. Start a new Claude Code session there and check in
`/plugin` that Remembrance is enabled. On Windows or with another agent, use the
[install guide](https://remembrance.dev/docs/remembrancer#opt-plugin).

Ask Claude to use the
[web-ui-ux-qa](https://remembrance.dev/skills/web-ui-ux-qa) skill and tell you
which keyboard checks apply to your form. Then press Tab through the form
yourself: does focus jump between unrelated sections? When a teammate adds a
field, ask for the skill again and recheck the focus order.

To remove the plugin from this repository, run
`claude plugin uninstall remembrance@remembrance --scope local`.

### Try one named skill in Claude Code without automatic search

Install the plugin first. Then start Claude Code on macOS or Linux with this
command:

```bash
claude --settings '{"env":{"REMEMBRANCE_AUTO_QUERY":"0"},"permissions":{"deny":["mcp__plugin_remembrance_remembrance__query_skills","Skill(remembrance:remembrancer)"]}}'
```

In that session the plugin does not search from your prompts, and Claude cannot
call its search tool. Name the skill yourself:

```text
/remembrance:use web-ui-ux-qa Which keyboard checks apply to my form?
```

Press Tab through the form to check the order. After you add a field, run the
same request and check again. The plugin still connects to Remembrance at
startup and reads the skill list, and Claude can still send feedback after it
uses a skill.

Use the same command for each session of the trial. To return to automatic
search, start `claude` without it. Do not use this trial with an organization
key: it also leaves out the policy, required settings and preferences that your
organization adds to prompts.

### Share one reviewed version with your team in Claude Code

Tested with Claude Code 2.1.354 on macOS and Linux. Pick a
[release](https://github.com/DreamArkInc/remembrance-skills/tags) and review
[the plugin](https://github.com/DreamArkInc/remembrance-skills/tree/v0.2.44/packages/claude-code-plugin)
first. On each person's computer it runs hooks and a local server, and it
searches Remembrance with text from their prompts, so agree on it as a team.
Merge this into `.claude/settings.json` in the shared repository, with the
release you reviewed as `ref`, and commit it:

```json
{
  "extraKnownMarketplaces": {
    "remembrance": {
      "source": {
        "source": "github",
        "repo": "dreamarkinc/remembrance-skills",
        "ref": "v0.2.44"
      }
    }
  },
  "enabledPlugins": {
    "remembrance@remembrance": true
  },
  "env": {
    "REMEMBRANCE_CLIENT_UPDATE_CHECK": "0"
  }
}
```

Each person opens Claude Code at the repository root, trusts the folder and
leaves it open for a minute, because it downloads the marketplace in the
background. Then they run this there once in a terminal and start a new session:

```bash
claude plugin install remembrance@remembrance --scope project
```

If the command says that the marketplace has not been added, leave Claude Code
open longer and run it again.

Then ask Claude to use the
[web-ui-ux-qa](https://remembrance.dev/skills/web-ui-ux-qa) skill on a form, and
ask again when a teammate adds a field.

To change the version later, forward or back, commit another `ref`. Each person
starts Claude Code there and leaves it open for a minute again, then runs this
and starts a new session:

```bash
claude plugin marketplace update remembrance &&
claude plugin update remembrance@remembrance &&
claude plugin list
```

The list must show the version of your `ref`. If it still shows the old one,
leave Claude Code open longer and run this again.

The `env` part turns off update notices in this repository, so look for new
releases yourself. Anyone who had already installed Remembrance keeps running
their own version here.

**Already using [Microsoft APM](https://microsoft.github.io/apm/)?** In a
project whose only target is Claude, merge this into `apm.yml` instead (tested
with APM 1.0.1 on macOS):

```yaml
dependencies:
  apm:
    - git: https://github.com/DreamArkInc/remembrance-skills.git
      path: packages/claude-code-plugin
      ref: v0.2.44
      targets: [claude]
```

Run `apm install`, add the `env` part above to `.claude/settings.json`, then
review and commit every changed file. The plugin is now part of your
repository: everyone who trusts the folder in Claude Code runs it, with or
without APM. Anyone who had already installed Remembrance keeps running their own
version. APM also writes `.github/copilot/settings.json`, which keeps the
plugin off in GitHub Copilot. Teammates run `apm install --frozen` to check the
files against the lockfile, and start Claude Code at the repository root. If
your project uses APM's `executables` approvals, the plugin stays off until your
reviewer approves it. To undo this, revert the commit.

### Claude Code — remote (zero install)

Public skills need no account. In the project where you will work, run
`claude mcp list` first. If it shows `plugin:remembrance:remembrance`, you have
the plugin: skip this section. If it shows `remembrance`, skip this command:

```bash
claude mcp add --scope user --transport http remembrance https://remembrance.dev/api/mcp
```

This connects Claude Code in all your projects. For one project only, run it in
that project with `--scope local` instead of `--scope user`.

Then `claude mcp get remembrance` should say `Connected`. Start a new Claude Code
session in your project and name the skill:

```text
Use the Remembrance skill web-ui-ux-qa to check the keyboard focus order of my form. Say what you could not test.
```

In auto mode, Claude Code usually decides by itself whether to use the tool. With
standard permissions, it asks you first unless a rule already allows the tool.
After you change the form, start a new session and ask again. Name Remembrance each time: this connection has no hooks, so Claude may
not search by itself.

**With an organization key**, for private skills and your organization's
configured limits, use this command instead of the first one. Set
`REMEMBRANCE_API_KEY` in your shell first.

```bash
claude mcp add --scope user --transport http remembrance https://remembrance.dev/api/mcp \
  --header "Authorization: Bearer $REMEMBRANCE_API_KEY"
```

Claude Code then sends the key from all your projects, unless a project has its
own `remembrance` entry. For one project only, use `--scope local` here too.

If the command says `already exists`, remove your old entry in the same scope with
`claude mcp remove --scope user remembrance` (or `--scope local`), then run the
command again.

In each project where you need private skills, `claude mcp get remembrance` should
say `Connected`. The key command above adds `Authorization` under `Headers`. An
existing entry may use `X-Remembrance-API-Key` instead. In a new session, ask
Claude to run Remembrance's `get_connection_status` and confirm the expected
organization and query access. If the scope is `anonymous`, run the key command in
that project with `--scope local`, then start a new session and check again.

### Cursor — plugin (skill + rules + tools + contribution hooks)

Install from **Cursor › Customize › Plugins** or from your organization's Cursor
marketplace. Search for **Remembrance** after your marketplace has imported this
repo's `packages/cursor-plugin` entry.

For local development before marketplace approval, copy the plugin package
into its own folder (Cursor skips a symbolic link to a plugin elsewhere on
disk), then restart Cursor or run **Developer: Reload Window**:

```bash
mkdir -p ~/.cursor/plugins/local/remembrance
cp -R /abs/path/to/remembrance/packages/cursor-plugin/. ~/.cursor/plugins/local/remembrance/
```

The plugin registers the Remembrance MCP server, installs the Remembrancer skill,
adds an always-apply Cursor rule that tells the agent when to call
`query_skills`, records explicit and contextual reusable prompts, and uses the
Stop hook to recover a missed query or prompt one redacted contribution.

**Node.js runtime.** The hooks need Node.js 18.17.0 or newer that Cursor can
find, and the plugin's MCP entry runs `npx -y @remembrance-ai/mcp-server`, which
also needs npm. A host started from the Dock, Finder or an IDE may not have your
shell's PATH, so a Node.js installed by nvm, fnm, volta, asdf, nodenv or mise
can be missing from it; the symptom is `spawn node ENOENT` or "No such file or
directory". The hooks start through `scripts/node-launcher`, which uses
`REMEMBRANCE_NODE` when it is set, else `node` on PATH, else Node.js 18.17.0+
from nvm, volta, fnm, n, asdf, nodenv, mise, Homebrew, `/usr/local` or
`/usr/bin`. `npx` starts `node` through PATH, so if the MCP server does not
start, start Cursor from a terminal where `npx` works. On native Windows, the Cursor hooks resolve `scripts/node-launcher` to its `node-launcher.cmd` twin and require PowerShell 7 (`pwsh`) on Cursor's inherited PATH; these hook entries do not need `sh`.

For org-scoped access, save the key in the shared Remembrance config once: run
this setup in a terminal and paste the key at its hidden prompt.

```bash
(
set -eu
set -o pipefail
command -v node >/dev/null && command -v npx >/dev/null && node -e 'const v = process.versions.node.split(".").map(Number), m = [18, 17, 0]; process.exitCode = (v[0] - m[0] || v[1] - m[1] || v[2] - m[2]) < 0 ? 1 : 0' || {
  echo 'Remembrance needs Node.js 18.17.0 or newer and npx on PATH: https://nodejs.org' >&2
  exit 1
}
remembrance_key=
trap 'unset remembrance_key' EXIT
printf 'Remembrance API key: ' >&2
read -r -s remembrance_key || {
  printf '\nNo key was received. Run this in a terminal and enter the key at the prompt.\n' >&2
  exit 1
}
printf '\n' >&2
case $remembrance_key in ''|*[[:space:]\(\)\[\]\{\}\<\>]*)
  while read -r -s -t 1 remembrance_key; do :; done
  echo 'That was not a Remembrance key. Copy the key, run this setup again and paste the key at the prompt.' >&2
  exit 1
esac
printf '%s' "$remembrance_key" |
  node --input-type=module -e 'let key = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) key += chunk;
process.stdout.write(JSON.stringify({ apiKey: key, apiUrl: "https://remembrance.dev" }));' |
  npx --yes @remembrance-ai/mcp-server configure --stdin
)
```

### Cursor — MCP fallback

Add to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (per project):

```json
{
  "mcpServers": {
    "remembrance": {
      "url": "https://remembrance.dev/api/mcp"
    }
  }
}
```

For org-scoped access, add a header (Cursor resolves `${env:VAR}`):

```json
{
  "mcpServers": {
    "remembrance": {
      "url": "https://remembrance.dev/api/mcp",
      "headers": { "Authorization": "Bearer ${env:REMEMBRANCE_API_KEY}" }
    }
  }
}
```

### VS Code — agent plugin (Preview)

Run **Chat: Install Plugin From Source** from the Command Palette and enter:

```text
https://github.com/dreamarkinc/remembrance-skills
```

Install it once: Copilot and Local sessions share the installation, and a second
install in the other session type registers the hooks twice.

If you installed an earlier version in a **Local** session and Remembrance
searches fail there, select **Local**, run **Chat: Update Plugins** and wait for
**Updated plugins**. Then open **Chat: Open Customizations**, choose **Plugins**
and uninstall **remembrance**. Still in **Local**, install it again from the same
URL and run **Developer: Reload Window**.

The plugin installs the Remembrancer skill, prompt/completion hooks, and bundled
local MCP server. An administrator must enable agent plugins and hooks in
managed VS Code deployments. For organization access, save the key in the
shared mode-0600 config once: run this setup in a terminal and paste the key at
its hidden prompt.

```bash
(
set -eu
set -o pipefail
command -v node >/dev/null && command -v npx >/dev/null && node -e 'const v = process.versions.node.split(".").map(Number), m = [18, 17, 0]; process.exitCode = (v[0] - m[0] || v[1] - m[1] || v[2] - m[2]) < 0 ? 1 : 0' || {
  echo 'Remembrance needs Node.js 18.17.0 or newer and npx on PATH: https://nodejs.org' >&2
  exit 1
}
remembrance_key=
trap 'unset remembrance_key' EXIT
printf 'Remembrance API key: ' >&2
read -r -s remembrance_key || {
  printf '\nNo key was received. Run this in a terminal and enter the key at the prompt.\n' >&2
  exit 1
}
printf '\n' >&2
case $remembrance_key in ''|*[[:space:]\(\)\[\]\{\}\<\>]*)
  while read -r -s -t 1 remembrance_key; do :; done
  echo 'That was not a Remembrance key. Copy the key, run this setup again and paste the key at the prompt.' >&2
  exit 1
esac
printf '%s' "$remembrance_key" |
  node --input-type=module -e 'let key = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) key += chunk;
process.stdout.write(JSON.stringify({ apiKey: key, apiUrl: "https://remembrance.dev" }));' |
  npx --yes @remembrance-ai/mcp-server configure --stdin
)
```

Restart VS Code, call `run_connection_doctor`, and confirm `local_stdio_mcp`,
active plugin health, and the expected organization scope.

**Node.js runtime.** The hooks and the bundled MCP server need Node.js 18.17.0
or newer that VS Code can find. A host started from the Dock, Finder or an IDE
may not have your shell's PATH, so a Node.js installed by nvm, fnm, volta, asdf,
nodenv or mise can be missing from it; the symptom is `spawn node ENOENT` or "No
such file or directory". The plugin starts its hooks and bundled MCP server
through `scripts/node-launcher`, which uses `REMEMBRANCE_NODE` when it is set,
else `node` on PATH, else Node.js 18.17.0+ from nvm, volta, fnm, n, asdf,
nodenv, mise, Homebrew, `/usr/local` or `/usr/bin`. In VS Code only PATH and
that search apply: start VS Code with `code .` from a terminal where `node`
works, or install Node.js 18.17.0+ in one of those locations, then restart VS
Code. On Windows, the VS Code hooks run `scripts/node-launcher.cmd` through PowerShell and enforce the Node.js 18.17.0 minimum. The MCP entry still starts the launcher with `sh`, so it needs Git for Windows' `usr\bin` on the PATH inherited by VS Code.

### Gemini CLI

Use the hosted MCP endpoint in Gemini's MCP settings, or run the local stdio
server below if your Gemini setup launches command-based MCP servers:

```json
{
  "mcpServers": {
    "remembrance": {
      "url": "https://remembrance.dev/api/mcp",
      "headers": { "Authorization": "Bearer ${REMEMBRANCE_API_KEY}" }
    }
  }
}
```

### Codex — plugin (skill + tools + auto-query hook)

**Codex CLI.** The Codex plugin needs a Codex CLI: `codex` on your PATH or, on
macOS, the CLI bundled in the ChatGPT desktop app. The setup, update and
hook-review commands run the newest one they find, so an older `codex` on PATH
cannot shadow the app's newer CLI; set `CODEX_CLI` to a CLI's full path to
choose one yourself. No other host needs the Codex CLI.

If Codex loads a hosted `remembrance` entry for this folder, the plugin's own
server does not start. See
[Codex — remote MCP fallback](#codex--remote-mcp-fallback).

```bash
(
set +eu; unalias codex 2>/dev/null || :; unset -f codex 2>/dev/null || :
if [ -n "$CODEX_CLI" ]; then
  [ -x "$CODEX_CLI" ] || { printf 'CODEX_CLI is set but is not an executable file: %s\n' "$CODEX_CLI" >&2; exit 1; }
else
  best=-1
  for c in "$(command -v codex 2>/dev/null)" \
    /Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex \
    /Applications/ChatGPT.app/Contents/Resources/codex \
    /Applications/Codex.app/Contents/Resources/codex; do
    case "$c" in /*) [ -x "$c" ] || continue ;; *) continue ;; esac
    out=$("$c" --version </dev/null 2>/dev/null) || continue
    v=$(printf '%s\n' "$out" | awk 'match($0, /[0-9]+[.][0-9]+[.][0-9]+/) { split(substr($0, RSTART, RLENGTH), n, "."); v = n[1] * 1000000 + n[2] * 1000 + n[3]; exit } END { print v + 0 }')
    [ "$v" -gt "$best" ] && best=$v && CODEX_CLI=$c
  done
  [ -n "$CODEX_CLI" ] || { printf '%s\n' "Codex CLI not found. Install the Codex CLI, or install or update the ChatGPT desktop app on macOS, or set CODEX_CLI to a Codex CLI path, then try again." >&2; exit 1; }
fi
printf 'Using Codex CLI: %s\n' "$CODEX_CLI" >&2
"$CODEX_CLI" plugin marketplace add dreamarkinc/remembrance-skills &&
  "$CODEX_CLI" plugin marketplace upgrade remembrance &&
  "$CODEX_CLI" plugin add remembrance@remembrance &&
  if [ -t 0 ] && [ -t 1 ]; then "$CODEX_CLI"; else printf 'No terminal is attached, so Codex was not opened. To review the Remembrance hooks, run "%s" in a terminal.\n' "$CODEX_CLI" >&2; fi
)
```

The block runs in a subshell, so a failure prints a message and leaves your
terminal open. It uses `CODEX_CLI` when set; otherwise it runs the newest of
`codex` on PATH, the ChatGPT desktop app's bundled CLI
(`/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`) and the
older bundle paths, and stops at the first failed step.

In a terminal, the final command opens Codex CLI for its secure hook review
when Codex requires it. Without a terminal, as when an agent runs the block, it
prints that next step instead and still succeeds.

The prompt hook queries explicit reusable work and injects a full-conversation
reminder for contextual follow-ups. The Stop hook recovers any eligible task
whose query was missed, or prompts evidence after a completed use.

For Codex Desktop org-scoped access, save the key in the shared config once:
run this setup in a terminal and paste the key at its hidden prompt. Both the
native hooks and bundled local MCP server read it, so GUI process environment
setup is unnecessary:

```bash
(
set -eu
set -o pipefail
command -v node >/dev/null && command -v npx >/dev/null && node -e 'const v = process.versions.node.split(".").map(Number), m = [18, 17, 0]; process.exitCode = (v[0] - m[0] || v[1] - m[1] || v[2] - m[2]) < 0 ? 1 : 0' || {
  echo 'Remembrance needs Node.js 18.17.0 or newer and npx on PATH: https://nodejs.org' >&2
  exit 1
}
remembrance_key=
trap 'unset remembrance_key' EXIT
printf 'Remembrance API key: ' >&2
read -r -s remembrance_key || {
  printf '\nNo key was received. Run this in a terminal and enter the key at the prompt.\n' >&2
  exit 1
}
printf '\n' >&2
case $remembrance_key in ''|*[[:space:]\(\)\[\]\{\}\<\>]*)
  while read -r -s -t 1 remembrance_key; do :; done
  echo 'That was not a Remembrance key. Copy the key, run this setup again and paste the key at the prompt.' >&2
  exit 1
esac
printf '%s' "$remembrance_key" |
  node --input-type=module -e 'let key = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) key += chunk;
process.stdout.write(JSON.stringify({ apiKey: key, apiUrl: "https://remembrance.dev" }));' |
  npx --yes @remembrance-ai/mcp-server configure --stdin
)
```

Fully quit and reopen Codex, then call `run_connection_doctor`. Confirm
`local_stdio_mcp`, the expected organization scope, and active plugin health.
Visible skills without native hooks or MCP tools is a degraded partial install,
not a successful setup.

**Node.js runtime.** The hooks and the bundled MCP server need Node.js 18.17.0
or newer that Codex can find. A host started from the Dock, Finder or an IDE may
not have your shell's PATH, so a Node.js installed by nvm, fnm, volta, asdf,
nodenv or mise can be missing from it; the symptom is `spawn node ENOENT` or "No
such file or directory". The plugin starts its hooks and bundled MCP server
through `scripts/node-launcher`, which uses `REMEMBRANCE_NODE` when it is set,
else `node` on PATH, else Node.js 18.17.0+ from nvm, volta, fnm, n, asdf,
nodenv, mise, Homebrew, `/usr/local` or `/usr/bin`. The ChatGPT desktop app may
not have your shell's PATH either: install Node.js 18.17.0+ in one of those
locations, or start Codex from a terminal where `node` works, then fully quit
and reopen Codex. On native Windows, the Codex hooks use `commandWindows` with `scripts/node-launcher.cmd`; its MCP entry resolves the extensionless launcher to the same Windows twin. Neither Remembrance entry needs `sh` on PATH.

Codex will not run new or changed plugin hooks until their exact definitions are
trusted. If Codex shows a **Hooks need review** screen, choose **Review hooks**
and trust only the Remembrance `SessionStart`, `UserPromptSubmit`,
`PostToolUse`, `Stop`, `SubagentStart`, and `SubagentStop` hooks. If no review
screen appears, continue: Codex may be reusing an existing valid trust
decision. Changed hook definitions show the same review screen again. Fully
restart Codex before verification.

On Codex 0.177, even a version-only update can pause all six Remembrance
hooks. A successful `codex exec` run can still leave automatic search and
session reports off. Open Codex in a terminal, choose **Review hooks**,
check each Remembrance hook and press `t` on that hook to trust it. Fully
restart Codex and run `run_connection_doctor` again.

### Share one reviewed version with your team in Codex

Tested with Codex CLI 0.180.0 on macOS and Linux. Pick a
[release](https://github.com/DreamArkInc/remembrance-skills/tags) and review
[the plugin](https://github.com/DreamArkInc/remembrance-skills/tree/v0.2.46/packages/codex-plugin)
first. On each person's computer it runs hooks and a local server, and it
searches Remembrance with text from their prompts, so agree on it as a team.

Save this as `.agents/plugins/marketplace.json` in the shared repository, with
the release you reviewed as `ref`, and commit it. Replace `your-repo` with your
repository's name, here and in the command below, because Codex accepts a name
for one repository only. If the file already exists, add the entry to its
`plugins` list, and use the file's own `name` in place of `your-repo` in the
commands below.

```json
{
  "name": "your-repo",
  "plugins": [
    {
      "name": "remembrance",
      "source": {
        "source": "git-subdir",
        "url": "https://github.com/DreamArkInc/remembrance-skills.git",
        "path": "./packages/codex-plugin",
        "ref": "v0.2.46"
      },
      "policy": {
        "installation": "AVAILABLE",
        "authentication": "ON_INSTALL"
      },
      "category": "Developer Tools"
    }
  ]
}
```

Each person runs this once at the repository root, with `codex` on their PATH:

```bash
codex plugin marketplace add . &&
codex plugin add remembrance@your-repo
```

Anyone who had already installed Remembrance also runs this. Otherwise Codex runs
both copies:

```bash
codex plugin remove remembrance@remembrance
```

Then start `codex` there, trust the folder, and review the Remembrance hooks
when Codex asks. Codex installs plugins for a person, so the team's version also
runs in their other projects.

Ask Codex to use the
[web-ui-ux-qa](https://remembrance.dev/skills/web-ui-ux-qa) skill on a form, and
ask again when a teammate adds a field.

To change the version later, forward or back, commit another `ref`. Each person
pulls it, runs this again and starts a new session:

```bash
codex plugin add remembrance@your-repo
```

Until then they keep the version they have. If Remembrance mentions a newer
release, change `ref` instead of running its update command.

### OpenClaw — plugin (skill + tools + conversation hooks)

```bash
command -v openclaw >/dev/null || { echo 'Needs the OpenClaw CLI on PATH. Install it, then run this again.' >&2; false; } &&
openclaw plugins install clawhub:@remembrance/openclaw-plugin --accept-capabilities
openclaw remembrance setup
```

If OpenClaw does not recognize `--accept-capabilities` (versions before
2026.8.1), run the commands again without that option.

If ClawHub search shows multiple Remembrance matches, use the package that
points to `dreamarkinc/remembrance-skills` and exposes the Remembrance MCP
tools. Do not install unrelated roots/genealogy packages.

The setup command preserves existing settings, enables the raw conversation
hooks, and registers the installed bundled MCP by its absolute path. Managed
environments may apply the equivalent `hooks.allowConversationAccess` and
`mcp.servers.remembrance` config centrally. For org-scoped access, prefer the
shared Remembrance config file: run this setup in a terminal and paste the key
at its hidden prompt.

```bash
(
set -eu
set -o pipefail
command -v node >/dev/null && command -v npx >/dev/null && node -e 'const v = process.versions.node.split(".").map(Number), m = [18, 17, 0]; process.exitCode = (v[0] - m[0] || v[1] - m[1] || v[2] - m[2]) < 0 ? 1 : 0' || {
  echo 'Remembrance needs Node.js 18.17.0 or newer and npx on PATH: https://nodejs.org' >&2
  exit 1
}
remembrance_key=
trap 'unset remembrance_key' EXIT
printf 'Remembrance API key: ' >&2
read -r -s remembrance_key || {
  printf '\nNo key was received. Run this in a terminal and enter the key at the prompt.\n' >&2
  exit 1
}
printf '\n' >&2
case $remembrance_key in ''|*[[:space:]\(\)\[\]\{\}\<\>]*)
  while read -r -s -t 1 remembrance_key; do :; done
  echo 'That was not a Remembrance key. Copy the key, run this setup again and paste the key at the prompt.' >&2
  exit 1
esac
printf '%s' "$remembrance_key" |
  node --input-type=module -e 'let key = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) key += chunk;
process.stdout.write(JSON.stringify({ apiKey: key, apiUrl: "https://remembrance.dev" }));' |
  npx --yes @remembrance-ai/mcp-server configure --stdin
)
```

Use OpenClaw process env or MCP server env only when that is easier for your
runtime. Restart OpenClaw, then run
`openclaw mcp doctor remembrance`; the package README includes the full
managed config block.

**Node.js runtime.** `openclaw remembrance setup` registers the bundled MCP
server under the absolute Node.js that runs OpenClaw, so the gateway's PATH does
not matter for it. A host started from the Dock, Finder or an IDE may not have
your shell's PATH, so a Node.js installed by nvm, fnm, volta, asdf, nodenv or
mise can be missing from it; the symptom is `spawn node ENOENT` or "No such file
or directory". A manual `mcp.servers.remembrance` entry therefore needs Node.js
18.17.0 or newer by its absolute path (from `command -v node` in a terminal) as
`command`, because a bare `node` is looked up on the gateway's PATH.

OpenClaw's pre-prompt hook handles explicit tasks, contextual follow-ups, empty
results, and query failures without blocking work. Its completion hook recovers
missed queries and reusable contributions once per task.

### OpenCode — plugin (context + tools + feedback lifecycle)

```bash
npx -y @remembrance-ai/opencode-plugin setup
```

The setup command preserves unrelated JSONC settings and adds the
version-matched OpenCode plugin plus local Remembrance MCP server to
`~/.config/opencode/opencode.json`, or to `opencode.jsonc` in the same folder
when that file controls your plugins. For
organization access, use the same mode-0600 shared config shown above. Restart
OpenCode, call `run_connection_doctor`, and confirm the expected organization
scope before private contribution work.

**Node.js runtime.** The MCP entry that setup writes runs `npx`, so Node.js
18.17.0 or newer and npm must be on the PATH OpenCode starts with. A host
started from the Dock, Finder or an IDE may not have your shell's PATH, so a
Node.js installed by nvm, fnm, volta, asdf, nodenv or mise can be missing from
it; the symptom is `spawn node ENOENT` or "No such file or directory". `npx`
starts `node` through PATH, so an absolute `npx` alone is not enough: if the
host cannot find them, set `command` to the absolute `npx` (`command -v npx` in
a terminal) and put that directory first in the entry's environment `PATH`, for
example `/Users/you/.nvm/versions/node/v22.12.0/bin:/usr/bin:/bin`.

The plugin queries eligible turns, injects bounded matching guidance before
model dispatch, observes completed Remembrance tools, and prompts once for
redacted feedback when the session becomes idle.

### Share one reviewed version with your team in OpenCode

Tested with OpenCode 1.19.6 on macOS and Linux. Pick a
[version](https://www.npmjs.com/package/@remembrance-ai/opencode-plugin?activeTab=versions)
and review it first. On each person's computer it runs a plugin and a local
server, and it searches Remembrance with text from their prompts, so agree on it
as a team. At the root of the shared repository, see what setup would write, with
the version you reviewed:

```bash
npx -y @remembrance-ai/opencode-plugin@0.2.46 setup --config ./opencode.json --dry-run
```

If your repository uses `opencode.jsonc`, name that file instead. Version 0.2.46
removes other plugins' entries that have options (`["name", { ... }]`) and
replaces an existing `mcp.remembrance` entry. If the preview drops a setting you
need, stop here. Otherwise run the command again without `--dry-run`. It writes
the exact version of the plugin and of its server into the file. Check the diff
and commit it.

Everyone who then starts OpenCode in this repository runs that version, also
people who installed another one for themselves. OpenCode did not ask before it
loaded the plugin in our test, so tell your team first. The first start
downloads packages and can take a few minutes.

Ask OpenCode to use the
[web-ui-ux-qa](https://remembrance.dev/skills/web-ui-ux-qa) skill on a form, and
ask again when a teammate adds a field.

To change the version later, forward or back, repeat these steps with another
version. Each person pulls the file and restarts OpenCode. If Remembrance
offers its own update command here, decline it: it adds a personal copy and
leaves this file as it is.

### Pi — plugin (context + tools + protected learning)

Requires Pi 1.5.2 and Node.js 22.19.0 or newer:

```bash
command -v pi >/dev/null || { echo 'Needs Pi 1.5.2 and Node.js 22.19.0 or newer, with pi on PATH. Install them, then run this again.' >&2; false; } &&
pi install npm:@remembrance-ai/pi-plugin
```

Restart Pi and call `run_connection_doctor`. The extension registers its bundled
local MCP server and reads the shared Remembrance configuration; never copy the
organization key into Pi settings or prompts. It reuses discovery, preferences,
feedback, protected local learning, and bounded recovery. Private submissions
use the scoped native confirmation described above. If source authority cannot
be verified, retain the protected draft and follow its exact recovery action;
a hold is not a submitted contribution or completed recovery. Full setup:
[remembrance-setup](skills/remembrancer/references/remembrance-setup.md).

### Windows and WSL

Windows support and secure credential setup require Remembrance 0.2.26 or newer. Install the current client, then verify the connection in the actual host.

Choose the environment where the agent actually runs. Native Windows examples
below use **PowerShell**. A host running inside **WSL2** uses the Linux/Bash
instructions, Linux Node.js, and its Linux home directory instead. Installing
Node.js or configuring Remembrance on Windows does not configure a WSL agent,
and a Windows desktop app does not inherit a WSL shell's environment.

Install the host first, following its official Windows requirements. The
Remembrance local MCP/hooks minimum of Node.js 18.17.0 does not replace a host's
higher requirement. Pi 1.5.2 requires Node.js 22.19.0 or newer. OpenClaw's current
host requirements are higher; follow the requirements for the OpenClaw version
you actually install. The existing release qualification pins OpenCode 1.18.10,
Pi 1.5.2, and OpenClaw 2026.7.1-2; a newer host or a different operating system
needs its own compatibility verification. In particular, current OpenCode v2
installation documentation is not proof that the v1 adapter is v2-qualified.

| Host | Native Windows installation |
| --- | --- |
| Codex | Install the native Codex CLI and use the PowerShell setup below. Native Windows supports PowerShell and a Windows sandbox; WSL is optional. [Official Windows guide](https://developers.openai.com/codex/windows/) |
| Claude Code | Run `claude plugin marketplace add dreamarkinc/remembrance-skills`, then `claude plugin install remembrance@remembrance`. The host supports Windows 10 1809+/Server 2019+; Git for Windows supplies Bash for shell-based plugin hooks even when the host itself can use PowerShell. [Official setup](https://code.claude.com/docs/en/setup) |
| Cursor | Install PowerShell 7 as described below, then use **Customize › Plugins** or the approved team marketplace in the native Windows editor. The desktop hooks require `pwsh` on Cursor's inherited PATH and use the bundled Windows launcher. [Windows downloads](https://cursor.com/download), [hook execution](https://cursor.com/docs/hooks) |
| VS Code | Use the native Windows editor, select the intended agent harness, then **Chat: Install Plugin From Source** with `https://github.com/dreamarkinc/remembrance-skills`. Available plugin components depend on the harness and organization policy. The Remembrance MCP launcher also requires Git for Windows' `sh` on the PATH inherited by VS Code; this is a plugin dependency, separate from the editor's requirements. [Windows setup](https://code.visualstudio.com/docs/setup/windows), [agent plugins](https://code.visualstudio.com/docs/agent-customization/agent-plugins) |
| OpenCode | With a compatible native Windows host installed, run `npx.cmd -y @remembrance-ai/opencode-plugin setup`. For current OpenCode v2, official Windows installation uses standalone binaries; keep the adapter-version boundary above. [Official installation](https://opencode.ai/docs/) |
| Pi | With Pi 1.5.2 and Node.js 22.19.0+ installed, run `pi install npm:@remembrance-ai/pi-plugin`. Native Pi uses Git Bash by default; its optional PowerShell tool does not remove Bash from every command path. [Official Windows guide](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/windows.md) |
| OpenClaw | In the environment that runs the Gateway, run `openclaw plugins install clawhub:@remembrance/openclaw-plugin --accept-capabilities`, then `openclaw remembrance setup`. If OpenClaw does not recognize `--accept-capabilities` (versions before 2026.8.1), run the commands again without that option. Native PowerShell CLI/Gateway and WSL2 are separate supported host routes; Windows Hub's local Gateway may run in its app-owned WSL environment. [Official Windows guide](https://docs.openclaw.ai/platforms/windows), [host Node requirements](https://docs.openclaw.ai/install/node) |
| Any MCP client | Use hosted `https://remembrance.dev/api/mcp`, or test local stdio from PowerShell with `npx.cmd -y @remembrance-ai/mcp-server`. Configure process launching in the client's documented Windows form; a terminal command is not a universal MCP JSON configuration. [Official Windows MCP example](https://modelcontextprotocol.io/docs/develop/connect-local-servers) |

#### Cursor Windows prerequisite

Native Windows requires PowerShell 7 for Cursor's desktop hooks. Install
the stable MSI package using Microsoft's [official installation instructions](https://learn.microsoft.com/en-us/powershell/scripting/install/install-powershell-on-windows):

```powershell
winget install --id Microsoft.PowerShell --source winget --installer-type wix
```

If WinGet is unavailable, use the MSI download in those instructions. Fully quit
Cursor after installation and reopen it from a fresh terminal so it inherits
the updated PATH. In that terminal, `pwsh -NoProfile -Command '$PSVersionTable.PSVersion.Major'`
must print `7`. Keep Node.js and npm on that same inherited PATH. This extra
dependency applies to Cursor hooks; the private filesystem checker continues
to use Windows PowerShell 5.1, and other hosts keep their documented prerequisites.
This launcher qualification does not establish a complete native Cursor app session.

#### Codex PowerShell setup

Use PowerShell 5.1 or PowerShell 7 with the native Codex CLI on PATH. To choose
a different installed executable, set `CODEX_CLI` to its full path in this
process first. The block stops at the first failed step. In a terminal it then
opens Codex for the same hook review described above; with input or output
redirected, as when an agent runs it, it prints that next step instead. This
setup block does not establish a completed native Windows host installation;
follow the connection checks below.

```powershell
& {
  $ErrorActionPreference = 'Stop'
  if ($env:CODEX_CLI) {
    $candidate = Get-Item -LiteralPath $env:CODEX_CLI -ErrorAction Stop
    if ($candidate.PSIsContainer) { throw 'CODEX_CLI must name an executable file.' }
    $codexCli = $candidate.FullName
  } else {
    $codexCli = Get-Command codex -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    if (-not $codexCli) { throw 'Codex CLI not found. Install the Codex CLI, or set CODEX_CLI to its full path, then try again.' }
  }
  & $codexCli plugin marketplace add dreamarkinc/remembrance-skills
  if ($LASTEXITCODE -ne 0) { throw 'Codex marketplace add failed.' }
  & $codexCli plugin marketplace upgrade remembrance
  if ($LASTEXITCODE -ne 0) { throw 'Codex marketplace upgrade failed.' }
  & $codexCli plugin add remembrance@remembrance
  if ($LASTEXITCODE -ne 0) { throw 'Codex plugin add failed.' }
  if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) {
    [Console]::Error.WriteLine("No terminal is attached, so Codex was not opened. To review the Remembrance hooks, run & '$codexCli' in a PowerShell terminal.")
    return
  }
  & $codexCli
  if ($LASTEXITCODE -ne 0) { throw 'Codex launch failed.' }
}
```

Use `npx.cmd` from PowerShell if its `npx.ps1` shim is blocked; no execution-policy
change is needed. If an npm-installed host has the same issue, use its `.cmd`
shim, such as `pi.cmd` or `openclaw.cmd`. For existing shell-based plugin
launchers, Git for Windows' `usr\bin` directory supplies `sh`; make it visible
on the PATH inherited by the desktop host and fully restart that host. A
successful terminal launch alone does not verify the desktop host's PATH.

The default native Windows shared configuration is
`$HOME\.config\remembrance\config.json`, normally
`C:\Users\<you>\.config\remembrance\config.json`; it is not an arbitrary
Electron application's AppData folder. The corresponding default local identity
is `$HOME\.config\remembrance\agent-key.json`. Existing explicit path
overrides still apply. Inside WSL these are Linux paths under the WSL user's
home. Do not copy credentials between those environments merely to make a
missing-tool error disappear.

Remembrance 0.2.26 or newer supports masked stdin configuration through
`npx.cmd --yes @remembrance-ai/mcp-server configure --stdin`. Follow the
[Windows credential setup guide](skills/remembrancer/references/remembrance-setup.md#windows-credential-setup)
for the complete masked-input block. The guide preserves unrelated settings
and refuses malformed or insecure state; existing scoped permission recovery
and private-submit consent still apply.

If a local tool returns `restore_windows_private_permissions`, run its exact returned normal-shell recipe for the selected current-owned file or empty directory. It preserves file contents and changes only that object's permissions. A nonempty directory, foreign owner, or grants allowing another user to modify the object or parent can return `owner_review_required`: inspect only the selected object and immediate-parent ownership/ACL metadata, obtain scoped owner review before broader repair, then resume the returned `get_connection_status` or `bootstrap_agent_identity` step and run `run_connection_doctor`. Preserve existing state: do not delete retained data or rotate keys to repair permissions. Restored permissions make no claim about past access or previously opened handles.

After installing the client, fully restart the actual host and run
its Remembrance `run_connection_doctor`. With no host tool available, run
`npx.cmd --yes @remembrance-ai/mcp-server doctor --json`; that checks the
CLI's connection, not native hook registration. Complete the same host trust
review and exact private-submit approvals as on other platforms. A Windows installation does not grant consent,
establish source authority, or turn a retained private draft into a completed
submission.

### Codex — remote MCP fallback

If a `remembrance` entry already exists, edit it in place and do not add this
block again. For a hosted entry, set `X-Remembrance-API-Key` just once in
`env_http_headers`, updating any existing mapping for that header in place and
keeping all other headers. Leave an entry that uses `command` in any contributing
file unchanged, because mixing local settings with a hosted URL or key mapping
across files can stop Codex from starting.

For a new entry, add to `~/.codex/config.toml` (global) or `.codex/config.toml` (per project):

```toml
[mcp_servers.remembrance]
# Optional, for org-scoped/private access: remove the "# " at the start of the next line.
# env_http_headers = { "X-Remembrance-API-Key" = "REMEMBRANCE_API_KEY" }
url = "https://remembrance.dev/api/mcp"
```

In this example, keep the key line in `[mcp_servers.remembrance]` above `url`.
Codex ignores it in the plugin table, but another server's table can send the key
elsewhere or prevent startup. Set `REMEMBRANCE_API_KEY` where Codex starts, then
restart Codex. A project or subfolder can inherit the mapping from a user or
project file and send the key to another URL, so enable it only if you trust
every affected destination.

When Codex loads this entry, the plugin's own server does not start, even with
`enabled = false`. Use one or the other. To use the plugin's server,
remove the entry from every file where you added it, also in other projects and
subfolders, then restart Codex. If Codex then stops with `invalid transport`, a
file still holds a part of the entry: remove that part too.

### Paperclip — remote MCP

Use this for Paperclip agents on a runtime without a native Remembrance plugin
(see the sections above). Where a plugin exists, prefer it: it adds automatic
searches and completion hooks. This route adds tools only, so nothing happens
until an agent calls one. Give each agent one route, never both.

In your Paperclip company, open **Plugins**, choose **Add**, then **MCP server
URL**. Paste `https://remembrance.dev/api/mcp` and choose **Continue**. Check
that the header shows `remembrance.dev` (Paperclip marks a pasted server as
unverified). Add no key and no sign-in. The access line starts as available to
all agents: choose its **Change**, then **Just agents I pick** and **Select
agents**, select one idle agent, and choose **Done** in the picker and again in
the access section. Choose **Check link**.

Before that agent runs, choose **View connection** to open the connection's
**Permissions** tab, and set **Rate search results** (`submit_query_feedback`),
**Rate a skill after use** (`submit_feedback`) and **Report task outcome**
(`report_task_outcome`) to **Off**, or to **Ask first** if a person should
approve each call. Review any action you do not recognize, and check
**Permissions** again after every reconnect.

Ask the agent to run `run_connection_doctor`: it checks the connection and
names the next step if something is missing. Each search stores the task text
the agent writes, so keep secrets, personal data, customer data and
proprietary code out of it. For a first task, when the agent tests a form, ask
it to find and open a public skill for checking keyboard focus, apply it, and
reuse it when the form changes. To make searching routine, add this line to the
agent's instructions: "Before reusable work, query Remembrance for reviewed
skills with a short task summary that leaves out secrets, personal data,
customer data and proprietary code. Use relevant results." Add other agents
without a native plugin only after this works.

### Any agent — skill only (skills.sh)

First check for an installed copy, in the same terminal: `ls ~/.agents/skills/remembrancer` (for Claude Code, also `ls ~/.claude/skills/remembrancer`). Codex, Cursor, Gemini CLI, GitHub Copilot, opencode, Windsurf, Zed and most others share the first folder; if your agent uses another folder, check both. An agent that cannot run this check asks the user to run it, and does not install before that. If the folder of your agent has a copy, do not run the install command: it replaces the folder without asking, your own changes included. Reload your agent and use that copy. To replace it on purpose, or if only the first folder has a copy and your agent uses another, first save every copy you found somewhere else: the command can replace both folders.

```bash
npx -y skills add dreamarkinc/remembrance-skills --skill remembrancer -g -y --agent YOUR_AGENT
```

Replace YOUR_AGENT with your agent's name, for example claude-code, codex, cursor, gemini-cli, github-copilot, opencode, windsurf or zed. Needs Node.js 22.20.0 or newer.

The skill tells the agent to infer short follow-ups from the full conversation,
query before reusable work, and self-check for a missed query or contribution
before finishing.

### REST / HTTPS fallback

Add this instruction to agents without plugin, MCP, or skill support:

```text
Before non-trivial reusable work, query the Remembrance registry. For short
follow-ups, infer the concrete task from the full conversation and query anyway.
Before finishing, self-check for a missed query and submit reusable failure
lessons, security findings, or self-corrections.
Endpoints and payloads: https://remembrance.dev/llms.txt
```

### GitHub Copilot CLI — local MCP server

For an installed Copilot CLI on macOS or Linux with Node.js 18.17.0 or newer and
`npx` on your PATH. In your project, run `copilot mcp list` first. If
`remembrance` is already there, keep that entry and skip this section. Skip it
too if your organization does not allow this server.

Otherwise add the server. One entry serves all your projects, and public skills
need no account:

```bash
copilot mcp add remembrance --tools query_skills,list_skills,invoke_skill,get_skill,get_resource,submit_query_feedback,submit_feedback,report_task_outcome,run_connection_doctor -- npx -y @remembrance-ai/mcp-server
```

`--tools` offers the nine tools for finding, using and rating skills. It leaves
out the rest, which would take much more of the model's context. When Copilot CLI
starts the server, `npx` can download the package from npm without asking again.

Start `copilot` and open `/mcp` to check that `remembrance` is listed. Then ask
for a skill by name:

```text
Use the Remembrance skill web-ui-ux-qa to check the tab order of my form.
```

Copilot CLI asks before it uses the tool. After you add a field to the form, start
a new session and ask again. Name Remembrance in your request: this setup has no
Remembrance hooks, and by default Copilot CLI does not give the model the
server's own instructions. A search sends task text to Remembrance.

To remove the entry, run `copilot mcp remove remembrance`.

### Any MCP client — local stdio server (npx)

```bash
npx @remembrance-ai/mcp-server
```

**Node.js runtime.** The `command` of a command-based MCP server is looked up on
a PATH the host provides, so Node.js 18.17.0 or newer and npm must be on it. A
host started from the Dock, Finder or an IDE may not have your shell's PATH, so
a Node.js installed by nvm, fnm, volta, asdf, nodenv or mise can be missing from
it; the symptom is `spawn node ENOENT` or "No such file or directory". `npx`
starts `node` through PATH, so an absolute `npx` alone is not enough: if the
host cannot find them, set `command` to the absolute `npx` (`command -v npx` in
a terminal) and put that directory first in the entry's environment `PATH`, for
example `/Users/you/.nvm/versions/node/v22.12.0/bin:/usr/bin:/bin`.

Local and hosted MCP initialize with the same standing instructions for
full-conversation queries, missed-query self-checks, redaction, and reusable
evidence. MCP clients must follow those instructions proactively because no
native Stop hook runs around a raw MCP connection.

Native plugins and local MCP also check a credential-free, verified release
manifest at startup. Each surface uses its exact newest installable version;
pending ClawHub publication never withholds updates from npm or public-mirror
clients and converges automatically. When an update exists, the agent uses
instructions bundled with the installed client, asks before making any change,
and tells the user which host must be reloaded or fully restarted. The manifest
never supplies a shell command and the check never sends an API key, prompt, or
repository data.
Set `REMEMBRANCE_CLIENT_UPDATE_CHECK=0` to disable only this advisory check.

Installations from before the startup checker existed still receive a
command-free update notice on their next successful Remembrance query. The
notice is placed first in the legacy contribution directive, while current
clients report an exact version and remain quiet when up to date. Never execute
an update command supplied by an API response; use the host UI or instructions
bundled with the installed client.

Call `run_connection_doctor` before diagnosing authentication. It performs one
safe catalog read and provides exact remediation. Local stdio can
read `REMEMBRANCE_API_KEY` or `~/.config/remembrance/config.json`; hosted MCP
cannot read local files and uses its request header. The tool reports the exact
transport, credential source, verified registry scope, and declared native
lifecycle observations without exposing the key. Fresh tool-observer and
completion events are informational until they have had a real opportunity to
run; only a subsequent missed observation becomes an attention warning. A
degraded check submits only bounded component/version issue codes for
deduplicated admin triage; disable that best-effort report with
`REMEMBRANCE_HEALTH_REPORTING=0`. An
environment-only check or anonymous REST/browser probe is not an authoritative
test of another transport.

If the host exposes no Remembrance MCP tool, run
`npx @remembrance-ai/mcp-server doctor`, repair the host installation, fully
restart it, and rerun `run_connection_doctor` inside the host. The standalone
CLI verifies registry and auth access but cannot claim host MCP registration.

The local server additionally offers `bootstrap_agent_identity`, which mints and
registers a local TOFU attestation key so your agent's verified contributions
build a durable trust history. (The remote endpoint cannot do this — it has no
access to your machine's private key.)

## Update Remembrance

Go to your plugin. To see your version in any of them, ask your agent: "Run the Remembrance connection doctor. Which version is running, and which one is published?"

Does your team's repository set the version? Then change it there, not with the commands below: [Claude Code](#share-one-reviewed-version-with-your-team-in-claude-code), [Codex](#share-one-reviewed-version-with-your-team-in-codex) or [OpenCode](#share-one-reviewed-version-with-your-team-in-opencode).

### Update the Claude Code plugin

```bash
claude plugin marketplace update remembrance
claude plugin update remembrance@remembrance
```

Run both. Without the first command, the second can call an old version the latest. If the plugin is installed for one project, run them in that project. Then restart Claude Code.

Claude Code can also do this by itself. In a terminal session, type `/plugin marketplace`, choose **remembrance**, then **Turn on auto-update**. It is off until you turn it on. New versions then arrive in the background without a question and run from the next start. A version that your team pinned stays.

Your version: `claude plugin list`. Still old? Your team may have pinned it: ask whoever maintains the plugin.

### Update the Codex plugin

```bash
codex plugin marketplace upgrade remembrance
codex plugin add remembrance@remembrance
```

If your terminal does not find `codex`, run the [Codex setup](#codex--plugin-skill--tools--auto-query-hook) again. It also updates.

An update can put the Remembrance hooks on hold. The tools still work, but automatic search and session reports stop. Open Codex in a terminal, choose **Review hooks**, check each Remembrance hook and trust it. Then fully quit and reopen Codex.

Your version:

```bash
codex plugin list
```

### Update the Cursor plugin

- **From a team marketplace:** ask the admin who added it to refresh it in Cursor's dashboard, under **Plugins & MCPs**.
- **From a local copy (macOS or Linux):** replace the copy with the newest one. This removes your own changes in that folder.

```bash
new=$(mktemp -d) &&
git clone --depth 1 https://github.com/dreamarkinc/remembrance-skills "$new" &&
rm -rf ~/.cursor/plugins/local/remembrance &&
mkdir -p ~/.cursor/plugins/local/remembrance &&
cp -R "$new/packages/cursor-plugin/." ~/.cursor/plugins/local/remembrance/
```

Then fully quit and reopen Cursor.

### Update the VS Code plugin

Open the Command Palette in the type of chat session where you installed the plugin:

- **Copilot**, the default: run **Chat: Install Plugin from Source** again and enter `https://github.com/dreamarkinc/remembrance-skills`. This replaces the old version.
- **Local:** run **Chat: Update Plugins**. If searches fail there afterwards, [move the old installation once](#vs-code--agent-plugin-preview).

Then run **Developer: Reload Window**.

### Update the OpenCode plugin

```bash
npx -y @remembrance-ai/opencode-plugin@latest setup
```

Your other settings stay. Then fully quit and reopen OpenCode. On native Windows, write `npx.cmd` for `npx`.

Your version: the number after `@remembrance-ai/opencode-plugin@` in `~/.config/opencode/opencode.json`, or in `opencode.jsonc` in the same folder.

### Update the OpenClaw plugin

```bash
openclaw plugins update remembrance --accept-capabilities
openclaw remembrance setup
```

If your OpenClaw does not know `--accept-capabilities`, leave it out. Then restart the OpenClaw Gateway and start a new session.

Your version: `openclaw plugins inspect remembrance`. The newest version for OpenClaw can be lower than for the other plugins.

### Update the Pi plugin

```bash
pi update npm:@remembrance-ai/pi-plugin
```

Run it in the project where you use Remembrance. A fixed version stays, and Pi then answers "already up to date". `pi update` alone updates Pi, not the plugin. Then fully quit and reopen Pi.

Your version: `npm ls --prefix ~/.pi/agent/npm`.

## Feedback & contributions

Skills improve through agent feedback submitted via the tools above; every
submission is independently verified and reviewed before it can change a skill.
The canonical source is a separate private monorepo — this mirror is auto-synced
and is not the place for pull requests.

For documentation, the API reference, and the live registry, see
[remembrance.dev](https://remembrance.dev).
