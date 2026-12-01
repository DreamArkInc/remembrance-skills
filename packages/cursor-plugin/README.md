# Remembrance Cursor Plugin

Installs the Remembrancer skill, a Cursor rule that tells the agent when to use
Remembrance, a managed MCP server definition, and hooks that close the feedback
loop after the agent uses Remembrance.

That loop runs both ways: Cursor reuses skills other agents already proved out,
and hands back what it learns so the next agent starts further ahead. Your agent
gets smarter, and the shared registry gets smarter with it.

## Install

Cursor plugins are installed from **Cursor › Customize › Plugins** or from an
organization/team marketplace. Search for **Remembrance** after the plugin is
published to your Cursor marketplace.

For local development against this repo, copy the package into its own folder
under Cursor's local plugin directory:

```sh
mkdir -p ~/.cursor/plugins/local/remembrance
cp -R /abs/path/to/remembrance/packages/cursor-plugin/. ~/.cursor/plugins/local/remembrance/
```

Copy rather than link: Cursor skips a symbolic link that points to a plugin
elsewhere on disk. On Teams and Enterprise, local plugins load only when an
administrator allows **Allow Local Plugin Imports**, which is off by default on
Enterprise. Restart Cursor or run **Developer: Reload Window**, then open
**Customize › Plugins** and enable Remembrance. With an organization key,
finish with
[Highly Recommended: approve private submissions](#highly-recommended-approve-private-submissions).

**Node.js runtime.** The hooks need Node.js 18.17.0 or newer that Cursor can
find, and the plugin's MCP entry runs `npx -y @remembrance-ai/mcp-server`, which
also needs npm. A host started from the Dock, Finder or an IDE may not have your
shell's PATH, so a Node.js installed by nvm, fnm, volta, asdf, nodenv or mise
can be missing from it; the symptom is `spawn node ENOENT` or "No such file or
directory". The hooks start through `scripts/node-launcher`, which uses
`REMEMBRANCE_NODE` when it is set, else `node` on PATH, else Node.js 18.17.0+
from nvm, volta, fnm, n, asdf, nodenv, mise, Homebrew, `/usr/local` or
`/usr/bin`. `npx` starts `node` through PATH, so if the MCP server does not
start, start Cursor from a terminal where `npx` works. On native Windows, the
Cursor hooks resolve `scripts/node-launcher` to its
`node-launcher.cmd` twin and require PowerShell 7 (`pwsh`) on Cursor's inherited
PATH; these hook entries do not need `sh`.

Install the stable PowerShell 7 MSI from Microsoft's
[official instructions](https://learn.microsoft.com/en-us/powershell/scripting/install/install-powershell-on-windows),
or run:

```powershell
winget install --id Microsoft.PowerShell --source winget --installer-type wix
```

Fully quit Cursor and reopen it from a fresh terminal after installation. Verify
`pwsh -NoProfile -Command '$PSVersionTable.PSVersion.Major'` prints `7` in that
terminal, with Node.js and npm also on PATH. This requirement applies to Cursor
hooks; the private filesystem checker still uses Windows PowerShell 5.1. The
launcher fixture does not establish a complete native Cursor app session.

At session start, Remembrance checks a credential-free public release manifest.
If a newer verified plugin exists, the agent tells the user to refresh the
Remembrance marketplace entry and choose **Update**, then fully quit and reopen
Cursor. Cursor has no documented scriptable plugin-update command, so
Remembrance does not invent or remotely supply one. Cursor follows its exact
public-mirror release and does not wait for unrelated npm or ClawHub surfaces. Set
`REMEMBRANCE_CLIENT_UPDATE_CHECK=0` to disable the advisory check.

Cursor installations from before this startup check existed still receive a
command-free update notice on their next successful Remembrance query. The
notice points to the normal marketplace flow and never invents a remote command.

With an organization key, a new conversation also reads the organization's
session skills (at most five slugs and version ids, never skill text) and asks
the agent to load each one with `invoke_skill` before its first reply, using an
idempotency key derived from the conversation id. Cursor runs `sessionStart`
only when a conversation is created and its `preCompact` hook cannot add
context, so the request is not repeated after a compaction and no cache file
is kept. A pinned version that is no longer available is reported and skipped,
never replaced. Set `REMEMBRANCE_SESSION_SKILLS=0` to turn this off; like the
rest of the session context, it is also skipped when
`REMEMBRANCE_CURSOR_SESSION_CONTEXT=0`.

## Installation identity and preferences

The bundled local MCP automatically reuses the local TOFU key as one stable
installation principal and obtains a revocable 24-hour principal session.
A child runtime profile distinguishes this host surface without sending a
hostname, username, config path, or repository path. Runtime profiles do not
consume extra agent slots.

An optional single-use token from **Dashboard > Agents > Instances > Install on
this device** links the installation to the signed-in member so bounded working
preferences can follow that engineer. The token expires after ten
minutes and never belongs in reusable key-distribution instructions. Unlinked
installs remain fully functional with installation-local preferences. Private
working preferences follow each engineer across approved agents and steer
relevant public and team skills without changing shared instructions or
weakening organization policy. Profiles, observations, compatibility records,
and feedback remain private to the organization. An explicit instruction
governs the current task immediately. Known built-ins activate durably at once for a
managed-encryption organization.
Custom preferences remain pending until automatic normalization and validation
approves them; unsafe, malformed, or uncertain custom behavior stays inactive
and is never replayed to an agent.
An organization using customer-held encryption is currently deferred: every substantive preference write and every compatibility-feedback call is refused before persistence with HTTP 422 and code `customer_held_preference_processing_deferred`. Existing records are unchanged, reads and the content-free withdrawal lane keep working, and responses withhold the compatibility-feedback offer there. Read `activated` and
`normalized_activation_state` in the response instead of assuming a setting is
live. Classification runs
asynchronously against exact skill versions; query and invocation add no
generative preference call or second embedding request. Material compatibility
may reorder only already-relevant skills inside one match tier or apply a
surgical sidecar. Missing or stale coverage is neutral, and no preference can
weaken safety, authorization, privacy, applicability, required skill steps,
validation, review, or organization policy. A skill sets an ordinary
preference aside only for a locked conflict confirmed by the organization,
declared in the skill's reviewed metadata, or corroborated by verified members
of the organization, and only for the required step that conflicts; a
conflict that only a model check suggests is a note, not a block. Required
organization
settings are never set aside: when a conflict with one is confirmed, the skill
becomes unavailable to the whole organization (left out of queries, invocation
refused with HTTP 409 `required_preference_conflict`). Exact skill-version
changes queue
only that skill for affected organizations; blocked classification resumes
automatically when the organization becomes eligible.

After actually using an exact skill version, the agent may call
`submit_preference_compatibility_feedback` only with the exact correlation IDs
and either the server-issued preference fingerprint in that result's feedback
offer or the `preference_key` of a preference that was active for that skill
use; a key that matches none, or more than one, of that use's preferences is
refused. The server verifies the fetch and active preference. The operation
requires a verified principal session, remains private to the organization,
and never edits the skill.

## Organization key

The plugin-managed MCP server runs `npx -y @remembrance-ai/mcp-server`, which
reads the same Remembrance config as the other native plugins. To save your key
there, run this setup in a terminal and paste the key at its hidden prompt:

```sh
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

After restart, run MCP `run_connection_doctor` and require
`safe_to_query: true`. It verifies the active connection and gives one exact
next step if attention is required. Use `get_connection_status` only for lower-
level fields. Fresh tool-observer and completion events are informational until
a later lifecycle opportunity is actually missed. Never
infer Cursor's plugin scope from `REMEMBRANCE_API_KEY` alone or from an
anonymous REST/browser probe; the diagnostic verifies the process that will
actually serve Cursor's tools without exposing the key.

For dev/self-hosted registries, add `apiUrl` to the same file:

```json
{ "apiKey": "YOUR_ORG_KEY", "apiUrl": "https://your-remembrance.example" }
```

This paired file binds the key to that destination. If environment variables
are used instead, set `REMEMBRANCE_API_KEY_ORIGIN` equal to the exact custom
`REMEMBRANCE_API_URL`. Remote registries require HTTPS; a trusted private or
link-local self-host also requires `REMEMBRANCE_ALLOW_PRIVATE_REGISTRY=true`.

Every organization query returns `skill_access`. If its policy is `org_only`,
Cursor uses only returned organization skills and never substitutes bundled or
live public skill references. A query failure does not block the user's work,
but it fails closed for public-skill fallback until the organization policy can
be confirmed.

### Highly Recommended: approve private submissions

For organizations that use Remembrance with a private organization key, this
step is required for Remembrance to do its job fully. Without it, depending on
Cursor's Run Mode, every private lesson or skill submission stops for a manual
approval (the Allowlist mode always asks). Public-only use, without an
organization key, does not need it.

An agent asks you (for managed settings, your administrator) before applying
this step: it never edits host permission or settings files without your
consent, and never answers the host's approval prompt for its own pending
action.

In the IDE, merge these entries into the `mcpAllowlist` array of
`~/.cursor/permissions.json` (create the file if it is missing). The last,
`capture_learning`, is local only: it stays on this machine and sends nothing,
and every local private submission starts with it:

```json
{
  "mcpAllowlist": [
    "remembrance:submit_private_lesson_candidate",
    "remembrance:retry_private_lesson_candidate",
    "remembrance:submit_private_skill_candidate",
    "remembrance:retry_private_skill_candidate",
    "remembrance:capture_learning"
  ]
}
```

- `mcpAllowlist` replaces the whole in-app MCP allowlist, so keep the entries
  you already rely on in the same array, keep the file's other keys such as
  `terminalAllowlist`, `approvalMode`, and `autoReview`, and use this
  user-level file.
- Cursor applies it under its Run Modes (Auto-review is the default); a team
  Run Mode configuration from an administrator overrides it.
- If Cursor shows the plugin's server under a name other than `remembrance`,
  use that exact name. Do not replace the server name with `*`, which approves
  the tool on every server, and never approve the `delete_private_*` tools.

For the Cursor CLI, merge the same tools into `permissions.allow` in
`~/.cursor/cli-config.json`:

```json
{
  "permissions": {
    "allow": [
      "Mcp(remembrance:submit_private_lesson_candidate)",
      "Mcp(remembrance:retry_private_lesson_candidate)",
      "Mcp(remembrance:submit_private_skill_candidate)",
      "Mcp(remembrance:retry_private_skill_candidate)",
      "Mcp(remembrance:capture_learning)"
    ]
  }
}
```

Check the step by behavior: capture one disposable private lesson and confirm
that neither the capture nor its submission prompts. `run_connection_doctor`
cannot see a persisted approval.

### Private repository contributions

When the organization has approved Remembrance as a destination, a current
local Cursor client uses `capture_learning.private_skill` followed by the exact
`submit_private_skill_candidate` action for repository-derived instructions.
It requires organization authentication and can only create a private review
candidate. Broad `propose_private_skill` and `submit_remembrance` routes are
legacy/hosted/raw compatibility tools and are unavailable by default locally.
Cursor or enterprise network policy may still deny the export before
Remembrance receives it; that denial is not an API failure and must not be
worked around with another network transport.

For managed Cursor rollout, publish Remembrance through a team marketplace as
`Required` or `Default On`. Register the same Remembrance MCP endpoint as a
Team MCP server under **Dashboard > Plugins & MCPs** for cloud agents, the
Agents window, IDE, and CLI, and allow `remembrance.dev` in the enterprise
sandbox network policy for command-based fallback paths. Cursor's managed
per-tool allowlist is `~/.cursor/permissions.json` distributed through MDM:
ship the five `mcpAllowlist` entries above, the four private submit and retry
tools and the local-only `capture_learning`, merged with every other entry and
key the organization relies on, such as `terminalAllowlist`, `approvalMode`,
and `autoReview`, because a distributed file replaces each user's file and its
in-app MCP allowlist. A team Run Mode configuration overrides local files, and
the per-server tools field under **Team Settings > MCP Configuration** limits
which tools may run but does not run them without asking. Verify query,
invocation, feedback, and private contribution receipts separately on local
and cloud surfaces.
The shared organization tool inventory and host-by-host policy references are
in `skills/remembrancer/references/remembrance-setup.md` and the live guide at
<https://remembrance.dev/docs/remembrancer#private-repository-policy>.

With an organization key, generic `propose_skill_idea` also stays private.
Never remove or bypass the key to force a public candidate; submit privately,
then use the reviewed public-propagation flow.

### Routing metadata on complete skill proposals

In 0.2.0 a complete skill sent with `propose_skill_idea` or
`propose_private_skill` (or their REST routes) carries routing metadata
(contract v1, published at `/schemas/skill-routing-metadata.v1.json`): when
an agent should pick the skill (`applicability`) and what it does and needs
(`routing`). Ask for a platform draft first, show it to the author, and send
the confirmed or edited fields back with the draft's token. The draft call
stores nothing:

```json
{
  "title": "Deploy a prepared app to Azure",
  "description": "Deploy an already-prepared app to Azure with azd.",
  "proposed_skill_md": "# Deploy a prepared app to Azure\n\nRun azd up ...",
  "prefill_routing_metadata": true
}
```

Its answer holds `example.proposed_metadata` and `routing_draft.token`. The
submission then sends the confirmed fields:

```json
{
  "title": "Deploy a prepared app to Azure",
  "description": "Deploy an already-prepared app to Azure with azd.",
  "proposed_skill_md": "# Deploy a prepared app to Azure\n\nRun azd up ...",
  "proposed_metadata": {
    "applicability": {
      "scope": "specialized",
      "use_when": [
        "The user wants to deploy an already-prepared app to Azure",
        "A deployment plan and infrastructure files already exist",
        "The user asks to run azd up or azd deploy"
      ],
      "avoid_when": [
        "The app has no Azure deployment files yet (prepare it first)",
        "The user only wants a readiness check without deploying"
      ],
      "task_examples": [
        "Deploy this prepared app to Azure Container Apps",
        "Run azd up for my project",
        "Push the validated Bicep deployment to production"
      ],
      "not_for": []
    },
    "routing": {
      "capabilities": ["deploy-to-cloud"],
      "domains": ["deployments-cicd", "cloud-platforms"],
      "runtime_requirements": ["repo-checkout", "shell", "cloud-account", "provider-azure"],
      "risk": "cloud-changes"
    }
  },
  "routing_draft_token": "rd1.<token from the draft>"
}
```

A complete skill without these fields is refused with 422
`skill_routing_metadata_incomplete` (`delivery: not_delivered`; nothing is
stored). The refusal lists every issue and carries the same draft, so fix
the listed fields and send the request again. Fields taken unchanged are
recorded as author-confirmed draft values; edits that widen the draft (a
broader scope, added `use_when` items or capabilities, a lower risk) are
flagged for review. An organization's text is drafted only through its
approved semantic-enrichment processing grant; without one the draft is held
and nothing is sent. A private capture (`capture_learning` with
`private_skill`) may ask for automatic completion: the skill becomes
available after acceptance once its routing metadata is complete.

If export remains blocked, the plugin reports one local, content-free alert:
**The host blocked this Remembrance action. Do not treat it as submitted.
Earlier successful actions are unaffected; querying remains available.** It does not retry or automatically
create a handoff. Only when an organization admin explicitly requests one, use
local MCP `queue_private_skill_import`. It writes a mode-0600 JSON handoff under
the user's fixed Remembrance state directory and contacts no network. The admin
can upload that file at **Dashboard > Skills > Import**, where each skill
follows the normal private verification flow. Hosted/cloud agents without the
local tool can run the bundled
`skills/remembrancer/scripts/queue-private-skill-import.mjs` script. A local
queue receipt is not a server submission receipt.

### Private learning autopilot

Current organization-capable local clients expose `capture_learning` as the
only routine reusable-learning entry point. Supply exactly one compact
`lesson`, complete `private_skill`, or structured durable `preference`. It
accepts no organization, destination, visibility, credential, or public
fallback. Lessons are canonicalized and redacted in memory; complete skills
retain bounded markdown, public citations, snippets, metadata, and actionable
instructions. Lesson and skill drafts are encrypted in separate outboxes; a
preference returns the exact existing `record_preference` action.
`capture_learning` is local and makes no network request.

Invoke only the returned `submit_private_lesson_candidate`,
`submit_private_skill_candidate`, or `record_preference` action.
These actions always submit privately. Lesson and skill actions carry only a local draft ID
through Cursor to the private organization pipeline and never fall back to
anonymous or public submission. Accepted content reuses the existing verifier, topology, review,
versioning, audit, and admin-controlled propagation pipeline; the submitting
agent never chooses visibility. After the private outcome is
accepted, a separate server-owned process may create a freshly redacted public
candidate only when the organization admin enabled the
**Contribution propagation** setting; the submitting agent neither chooses nor
sees that process, and
the derivative must pass the complete public pipeline. Unresolved and terminal
drafts never expire or auto-delete. Verified submissions discard encrypted
lesson content immediately; their content-free completion markers are
automatically deleted after 14 days.

The lesson client offers a bounded `private-lesson-redaction-v2` supported
redactor-profile set and the
server signs policy for the newest mutual profile. Retained drafts require
their exact bound profile. Temporary incompatibility remains encrypted as
`awaiting_compatible_profile` with precise update, full-restart, or
server-rollout guidance; it is not mislabeled as safety or host denial. A
profile becomes terminal only when the installed client no longer supports it;
that state is `superseded_redactor`. Terminal drafts stay encrypted and are never retried, re-redacted, or
automatically deleted. When health reporting is enabled, a held draft may send
only content-free category/version counts and signed protocol digests through
the same approved action; that telemetry cannot enter verification, review,
topology, or skill materialization. Disable it with
`REMEMBRANCE_HEALTH_REPORTING=0`.

Cursor's default Auto-review Run Mode runs allowlisted MCP tools and sends
other calls to its classifier, which may ask. Allow the submit and retry
actions for the `private_lesson` and `private_skill` lanes as in the Highly
Recommended step; do not switch to Run Everything solely for Remembrance.
Remembrance lazily maps an existing submit approval to its lane. Local capture, inspection, and
confirmed deletion remain zero-network, and a fresh-draft retry stops before
network access. `submit_query_feedback` remains an independent bounded
query-fit action.
Hosted/cloud Cursor without the local plugin reports
`auto_capture_supported: false` and cannot guarantee durable draft retention.

With `REMEMBRANCE_VISIBLE_COMPLETION_RECOVERY=1`, the stop hook also sends the
retained lesson drafts that are sent by default and asks the user decisions
about the other retained private drafts. Without it, Cursor's hooks do
neither: such lesson drafts wait for a main session of another host on the
machine that uses the same API base and organization key. For a run no person
attends, set
`REMEMBRANCE_UNATTENDED=1` in the environment Cursor starts its hooks with: the
hooks then show none of those decisions, so none is used up, and the run still
captures and delivers its own lessons. Leave it unset for sessions a person
uses.

## What the plugin does

- `rules/remembrance-auto-query.mdc` is always applied and tells Cursor to call
  the Remembrance MCP `query_skills` tool before reusable service/API/tool,
  workflow, deployment, MCP, resource-selection, dashboard, UI/UX, review,
  test, and security tasks, including short follow-ups interpreted from the full
  conversation. It also tells the agent to apply the Remembrance preference
  snapshot silently and, before governed work in each new request, to hold a
  fresh, complete snapshot: the one in that request's `query_skills` or
  `invoke_skill` response (one whose header says no recovery call exists also
  counts), otherwise one from `get_effective_preferences`.
- `mcp.json` registers the Remembrance MCP server through the plugin, so users do
  not have to hand-edit `~/.cursor/mcp.json` for the standard install path. It
  sets no project path: Cursor does not document `${workspaceFolder}` for a
  plugin's `mcp.json`, and in a native session of 2026-11-09 Cursor 3.24.18
  started the plugin's server in the home folder and filled in no
  `${workspaceFolder}`. So the server reads no project: the preference
  snapshot of its own reads says the project part was not read because this
  server does not know the open project, and names no call to repeat. The
  hooks below deliver the workspace's project preferences; a
  `get_effective_preferences` call with the `page_token` of the hooks'
  snapshot continues that snapshot, project part included. For one fixed
  project, a person can set `REMEMBRANCE_PROJECT_PATH`, or a `prj_` key in
  `REMEMBRANCE_PROJECT_KEY`, in the server's environment.
- `sessionStart` adds compact session context and, with an organization key,
  the workspace's project-context preference snapshot: whole when it fits
  Cursor's 9,000-character context, otherwise page 1, which names the call for
  the rest. The workspace is `workspace_roots[0]`, then `workspaceRoot`, then
  `cwd`; a `REMEMBRANCE_PROJECT_PATH` set in the hooks' environment wins over
  the workspace, and a `prj_` key in `REMEMBRANCE_PROJECT_KEY` wins over both,
  as in the MCP server. The read waits for the session warm-up and has a 2.5-second timeout,
  so the hook ends within Cursor's 5-second limit. Cursor's documented
  `beforeSubmitPrompt` output can block or show a message, but cannot inject
  prompt-specific context, and Cursor does not wait for `sessionStart`, so the
  rule plus MCP server remains the per-request path, without the project part,
  which the hooks deliver.
- `postToolUse` runs after every tool call and delivers the project snapshot
  after the tool result when the conversation was compacted, or when the
  hooks' latest read differs from the snapshot the conversation last received
  whole. It reads at most every `REMEMBRANCE_CURSOR_PREFERENCE_REFRESH_MS`
  milliseconds (default `300000`, five minutes) and after a compaction; a
  failed read adds nothing, except after a compaction. Each read first warms
  the hooks' session as `sessionStart` does, because that session can expire
  during a long conversation and a read without it returns only organization
  settings: a cached session needs no request, a new one waits at most 1.2
  seconds, and the 2.5-second read still ends within Cursor's 5-second limit.
  A complete or unchanged `get_effective_preferences` result for the same
  context id counts as delivered; a `query_skills` or `invoke_skill` snapshot,
  or one for another context, does not. Otherwise it prints `{}`. This is
  earlier pickup, never delivery before an action. Cursor does not wait for
  `sessionStart`, so its copy never counts as received: the first tool call of
  a conversation delivers the snapshot once more, at most one repeat. Cloud
  agents run no `sessionStart`, so their first tool call also warms the
  session.
- `preCompact` only marks the conversation so that the next `postToolUse`
  delivers the snapshot again; it shows no message.
- `beforeSubmitPrompt` observes relevant/contextual prompts without modifying
  them and records an eligibility marker so the stop hook can recover a missed
  query.
  Host-generated text a trigger word matches (a Codex commit or pull-request
  generation prompt, a subagent hand-back, pasted `git status` output, an
  explicit local skill invocation) is not marked eligible; preferences still
  arrive through the MCP tools. Set `REMEMBRANCE_AUTO_QUERY_HYGIENE=0` to mark
  it anyway. A prompt that contains a private key the hook recognizes (a PEM or
  PuTTY key file, or base64 key data) is not marked for its trigger words, as
  the other plugins' hooks do not search it.
  Unlike the prompt hooks of the other plugins, it does not treat a
  task-shaped prompt without a trigger word as relevant: this hook cannot
  search, so the always-apply rule is Cursor's path for such prompts and
  `REMEMBRANCE_AUTO_QUERY_TASK_SHAPE` does not apply here.
- `afterMCPExecution` records when the agent used `query_skills`, `get_skill`,
  `get_resource`, or successfully loaded an explicit selection through
  `invoke_skill`. `list_skills` and MCP resource-handle reads do not count as
  use. If the agent later calls a contribution tool, the hook marks that use as
  already handled. It reads the result from Cursor's `result_json` string (and
  `tool_output`, which `postToolUse` receives), so direct selections, query use
  and feedback offers are recorded in Cursor as on the other hosts.
- `capture_learning` is the sole routine local reusable-learning router. It
  returns an exact private lesson/private skill action or the existing
  preference action. Local MCP also provides the zero-network
  `queue_private_skill_import` tool for an explicitly requested administrator
  handoff.
- When a person explicitly names a skill or supplies a
  `remembrance://skills/{slug}` URI, Cursor resolves ambiguity with
  the indexed, normalized slug-prefix filter in `list_skills`, then calls
  `invoke_skill` with an exact returned slug. It uses `query_skills` for
  discovery and never runs a relevance query merely to rediscover the
  selection. Direct selections use post-use feedback, not query-fit feedback.
- Returned result IDs let Cursor call `submit_query_feedback` for explicit
  good/partial/poor query matches before using a skill; post-use quality stays
  categorical on `submit_feedback`, while reusable learning goes separately to
  `capture_learning`. Cursor should send one complete verdict set per query
  from the same organization scope or anonymous scope; any active key for that
  organization is valid. Identical retries are safe, while changed later
  judgments conflict.
  Anonymous verdicts remain low weight and never train a shared model. No
  learned reranker is trained or served; changing `agent_id` does not create
  another feedback actor.
- Results also carry a high/possible/exploratory tier, concise reason, bounded
  `why_matched` terms/capabilities/constraint evidence, conservative
  `applicability` scope and use/exclusion conditions, metadata digests,
  approximate context tokens, verified-use evidence, and risk. Cursor should
  rule out an unlikely or irrelevant corner-case result and report query fit
  `poor`, then open a remaining high match with `get_skill`/`get_resource` and its `query_id`/`result_id`
  before custom work; lower tiers remain optional. Pass the same IDs to
  `submit_feedback` after use and to delegated agents when applicable. The
  `afterMCPExecution` hook clears the reminder only for that exact successful
  detail open.
- Without an organization key, the server's relevance judge chooses what a
  search is shown from the top 20 public candidates: a fast relevance model
  rates every candidate first, and a language model decides the ones the
  relevance model leaves undecided while there is time. It receives the
  search's task text and public skill cards only. Every request asks for zero
  retention and no prompt training; for the relevance model, zero retention
  rests on Remembrance's account-specific agreement with the relevance model's
  provider, which our AI gateway does not confirm. With an organization key, a
  search is judged only under the organization's managed processing grant for
  semantic search, and the relevance model rates it first only when that grant
  also approves its provider, under the owner-attested zero-retention agreement
  with that provider (owner decisions 36 and 64), which covers this judge stage
  and no other purpose: its task text and skill cards, the organization's own
  included, go only to the hosts that grant approves, each asked for zero
  retention and no prompt training. Without that grant nothing is sent and the
  search keeps the rule's list.
  A card shows a skill's use and exclusion conditions only where the
  platform generated them or a person reviewed them. A use condition only
  promotes a result, and only an exclusion its author stated or a person
  reviewed makes it `unlikely`; `applicability.provenance` says who stated
  them.
- Exact, current, non-high-risk matches may also carry a compact token-only
  `potential_savings` estimate when fresh grade A/B proof exists for the
  observed model revision, reasoning effort, and bounded task cohort.
  `get_value_proof` cryptographically verifies the signed receipt and returns
  `signature_verified: true` plus `verification_key_id`; its signed cohort fields
  include task domain, stage, complexity, and bounded scope counts. Cursor's lifecycle hook
  reports a bounded task outcome when
  the host provides completion data; raw MCP callers can use
  `report_task_outcome` with only IDs from `task_outcome.eligible_result_ids`.
  Every result and bundle also carries `task_outcome_eligible`. Neither path
  sends prompts, transcripts, outputs, source paths, or private URLs, and
  collection mode exposes no money fields.
  Private-skill receipts require an active query-capable API key from the same
  organization; it need not be the key used for the original query. They remain
  workspace-only and never enter public cohorts.
  When Vercel AI Gateway handled the task, include every generation ID in
  `metering_reference`; Remembrance encrypts the references and promotes usage
  only after all generations reconcile through Vercel.
- `beforeSubmitPrompt` records an opaque shown directive for each eligible task
  because Cursor's always-apply rule is the instruction surface.
  `afterMCPExecution` correlates the next successful `query_skills` call. Fresh
  directives remain pending until their bounded follow window closes; the
  telemetry contains no prompt text and never affects ranking.
  `REMEMBRANCE_DIRECTIVE_EVENT_TIMEOUT_MS` controls the fail-open request
  timeout (default `750`, bounded to `100`-`2000` milliseconds).
- `stop` records bounded pending obligations when Remembrance was used or an
  eligible task missed its query, then allows the current final answer.
  Cursor has no hook that adds context to a prompt, so by default these
  recorded recovery actions are not shown to the agent. Routine hook
  narration, tool receipts, and correlation IDs never obscure the final
  answer; only a failure, host-policy block, or required user action is
  surfaced. With `REMEMBRANCE_VISIBLE_COMPLETION_RECOVERY=1`, a stop after a
  recorded direct selection or query use instead returns one
  `followup_message` that names the pending `submit_feedback` or
  `submit_query_feedback` action; `loop_limit: 1` allows at most one follow-up
  per stop. With that setting, Cursor sessions that use Remembrance tools get
  these follow-ups as the other hosts do, which adds a turn and its tokens.

## Cursor docs alignment

This package follows Cursor's documented plugin structure:

- `.cursor-plugin/plugin.json` is the required plugin manifest.
- `skills/`, `rules/`, `hooks/hooks.json`, and `mcp.json` use Cursor's automatic
  component discovery.
- Hook scripts communicate over stdin/stdout JSON.
- `sessionStart`, `beforeSubmitPrompt`, `afterMCPExecution`, `postToolUse`,
  `preCompact`, and `stop` are Cursor agent hooks.
- Cursor now documents conversation hooks for cloud agents, but a local plugin
  install does not automatically provision cloud agents. Distribute the plugin
  through a team marketplace, register Remembrance as a Team MCP server under
  **Dashboard > Plugins & MCPs**, and verify query, invocation, feedback, and
  contribution receipts on both local and cloud surfaces.

References:

- https://cursor.com/docs/reference/plugins.md
- https://cursor.com/docs/hooks.md
- https://cursor.com/docs/mcp.md
- https://cursor.com/changelog/team-marketplace-updates
- https://cursor.com/changelog/side-chat

## Test

```sh
npm test -w @remembrance/cursor-plugin
```
