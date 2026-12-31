# Remembrance for Pi

Native Pi extension for reusable skill discovery, organization preferences,
feedback, protected local learning, recovery, and connection diagnostics.
Requires Node.js 22.19 or newer and Pi 1.5.2 or newer.

Using oh-my-pi (omp)? The extension below is written for Pi. If your client
supports MCP servers, see the
[generic MCP setup](https://remembrance.dev/docs/remembrancer#opt-mcp): it has
a local command and, under **Prefer a hosted connection?**, an endpoint for
remote MCP. An MCP connection gives your agent the Remembrance tools, but not
this extension's automatic hooks.

```sh
command -v pi >/dev/null || { echo 'Needs Pi 1.5.2 and Node.js 22.19.0 or newer, with pi on PATH. Install them, then run this again.' >&2; false; } &&
pi install npm:@remembrance-ai/pi-plugin
```

Restart Pi after installation. Ask Pi to run `run_connection_doctor` to check
the connection before your first task. The extension registers its bundled
`remembrance` MCP server through Pi's native MCP support. It uses the existing
Remembrance environment variables or `~/.config/remembrance/config.json` (under
`XDG_CONFIG_HOME` when set); installation does not copy credentials into Pi
configuration. Never put organization keys in a prompt or commit them.

After setup, ask your agent to use the
[web-ui-ux-qa](https://remembrance.dev/skills/web-ui-ux-qa) skill and tell you
which keyboard checks apply to your form. Then press Tab through the form
yourself: does focus jump between unrelated sections? When you add a field, ask
for the skill again and recheck the focus order.

Use Remembrance tools directly when automatic context is insufficient. Discovery
and preference context use the same bounded hooks as the other native plugins.
Private capture uses the existing encrypted local outbox and exact private
actions; a retained draft is not a submitted contribution. Missing source
authority leaves a recoverable hold. A host denial never switches transport.

The first private write in each consent lane offers **Allow this time**,
**Always allow**, or **Deny** in Pi. Always allow saves a protected receipt for
that organization, registry, and lane. Headless runs require a matching saved
receipt. Administrator operations require approval for every exact operation;
a saved private-learning receipt never approves an administrator write.

Update Remembrance in the project where you use it:

```sh
pi update npm:@remembrance-ai/pi-plugin
```

This updates your personal copy, and the project's copy when it has no fixed
version. A fixed version stays, and Pi then answers "already up to date". To
move a project to another version, agree on it with your team and run this in
the project, with the version you reviewed instead of `VERSION`:

```sh
pi install -l npm:@remembrance-ai/pi-plugin@VERSION
```

For a personal copy with a fixed version, run the first install command on this page again, the one without `-l`.
Restart Pi. Its first message names the version that runs.

Set `REMEMBRANCE_AUTO_QUERY=0` to disable automatic queries. Use the MCP
`get_connection_status` and `run_connection_doctor` tools for diagnostics.

## Organization key

Without a key, Pi gets public skills only. Your team's private skills need an
organization key. Create one on your
[dashboard](https://remembrance.dev/dashboard/keys), or ask an admin for one.
This also works for a Pi that already runs without a key:

1. In a terminal, run the setup under
   [Connect this device](https://remembrance.dev/docs/remembrancer#organization-key)
   and paste the key at its hidden prompt.
2. Restart Pi.
3. Ask Pi to run `run_connection_doctor`. It must report the scope
   `organization`. If it reports `anonymous`, Pi does not see the key: run the
   setup again in the place where Pi runs, such as WSL or a container.
