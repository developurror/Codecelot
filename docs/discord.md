# Discord integration

## What is it?

A Discord bot paired with [headless MCP mode](headless-mcp.md) in one
process. Discord is the human surface headless mode lacks: concise
slash commands for status and checks, and Approve/Deny buttons when
a tool permission is set to **ask**. An agent swarm can run over MCP
while a human watches and approves from Discord; there is still no
web UI, no file API, and no editor in this mode.

Commands (replies are private/ephemeral, one short message each):

```text
/codecelot status    processes + checkpoints
/codecelot files     list project files        (optional folder)
/codecelot search    find literal text         (query required)
/codecelot tests     run the native test suite
/codecelot verify    health + CRUD smoke       (localhost url required)
/codecelot git       git status
/codecelot approvals pending approval requests
/codecelot help      the list above
```

Each project command takes an optional `project`; without one it
uses `CODECELOT_PROJECT`. There is deliberately no chat-with-the-agent
command and no write/delete command: agents write over MCP under the
permission table, humans approve on Discord.

## How is it made?

Discord sends slash commands and button clicks as signed HTTPS
interactions to `POST /discord/interactions` (`server/discord.go`).
Every request's Ed25519 signature is checked against the
application's public key, then the user must be on the allowlist
(guild/channel allowlists too, when set) — fail-closed, before any
tool runs. Commands execute through the same `executeAgentTool`
boundary as MCP and the editor: permission classes, project
confinement, secret refusal, checkpoints first. A command that needs
an **ask** permission posts its Approve/Deny buttons as a private
follow-up and waits; an MCP call that needs ask posts the same
buttons to the approval channel. First click wins, the prompt is
updated with who decided, and nobody answering in 9 minutes refuses
the call. Replies are capped well under Discord's 2000-character
limit and mentions never ping, so tool output cannot `@everyone`.

Setup:

1. In the [Discord developer portal](https://discord.com/developers/applications),
   create an application and a bot. Copy the **application id**,
   **public key**, and **bot token**. Invite the bot to your server
   with the `bot` and `applications.commands` scopes and only the
   View Channel + Send Messages permissions (for the approval
   channel). No privileged intents: the bot never reads messages.
2. Put the secrets in the `discord` block of `headless/config.json`
   (copy `headless/config.example.json`, set `"enabled": true`; the
   file is gitignored, keep it `chmod 600`), then start with
   `./run_headless.sh`. Discord ids in the file (`applicationId`,
   `guildId`, `approvalChannelId`, `allowedUsers`, `allowedGuilds`,
   `allowedChannels`) load as quoted strings or bare numbers. Or put them in the environment instead —
   environment values override the file. Never in a project file,
   never in chat. If a token ever leaks, reset it in the portal.

   ```sh
   export CODECELOT_DISCORD_TOKEN=...            # bot token
   export CODECELOT_DISCORD_PUBLIC_KEY=...       # hex public key
   export CODECELOT_DISCORD_APPLICATION_ID=...   # numeric id
   export CODECELOT_DISCORD_ALLOWED_USERS=...    # your Discord user id(s), comma list
   export CODECELOT_DISCORD_GUILD_ID=...         # your server id (instant commands, guild allowlist)
   export CODECELOT_DISCORD_APPROVAL_CHANNEL_ID=... # private channel for MCP approvals
   export CODECELOT_MCP_TOKEN=...                # bearer token for /mcp
   export CODECELOT_PROJECT=my-app
   export CODECELOT_HEADLESS_PERMISSIONS=read=allow,runChecks=allow,write=ask,runProject=ask,destructive=ask
   ```

   Optional: `CODECELOT_DISCORD_ALLOWED_GUILDS` and
   `CODECELOT_DISCORD_ALLOWED_CHANNELS` (comma lists) narrow where
   commands answer — include the approval channel in the channel
   list, or its button clicks are refused too. Without
   `CODECELOT_DISCORD_GUILD_ID`, commands
   register globally (Discord can take a while to propagate them).
3. Register the slash commands once, then start the bot with the
   agent container (checkpoints/writes need it):

   ```sh
   docker compose --profile discord --profile agent run --rm discord \
     -discord-register-commands
   docker compose --profile discord --profile agent up --build
   ```

   Without Docker: `go run . -discord-register-commands`, then
   `CODECELOT_DISCORD=1 go run .` (or `-discord`).
4. Discord must reach the interactions endpoint over public HTTPS.
   Put your reverse proxy or tunnel in front of the loopback port
   (18082 in Compose) and set the app's **Interactions Endpoint URL**
   to `https://your-host/discord/interactions`. Proxy only that
   path: `/mcp` stays off the public proxy, token or not. Discord
   verifies the endpoint with a signed ping when you save it.

The Compose service defaults every secret to empty so normal and
agent builds interpolate without them; the Discord server itself
refuses to start until token, public key, application id, allowed
users, and the MCP token are set, naming the missing piece.

## Why this way and not another?

- **Not a gateway websocket bot**: reading channel messages needs a
  persistent websocket, a dependency or hand-rolled framing, and the
  privileged message-content intent. Slash commands and buttons
  cover status, checks, and approvals with signed HTTPS requests and
  the standard library only. The cost is needing a public HTTPS
  endpoint (proxy/tunnel) instead of an outbound-only connection.
- **Not an approval HTTP endpoint**: a bare approve URL would let any
  token holder approve its own destructive calls. Discord clicks are
  signature-checked and allowlisted per user, so approval stays a
  named human decision.
- **Not a chat agent in Discord**: Discord cannot show the graph,
  diffs, or debugger, so pretending it is the editor would mislead.
  Agents work over MCP; Discord is for concise commands and
  approvals. Use the editor chat for real agent work.
- **Not a separate bot program**: a second process would duplicate
  the permission/confinement/checkpoint boundary and drift from it.
  One binary: editor, headless MCP, or Discord + headless MCP.

## Pros and cons

Pros: ask permissions become answerable without the editor, so a
swarm can run with `write=ask,destructive=ask` instead of pre-allowed
or refused; commands are deterministic tool calls with concise
private replies; allowlists fail closed; the token lives only in the
gitignored config file or the environment.

Cons: a public HTTPS endpoint to operate; approval prompts show a
capped summary/diff, not the editor's full diff view; replies are
one message, so long output is trimmed with the fitting check named;
no message reading, no agent chat, no graph — by design. Interaction
replies must land within about 15 minutes, so a command stuck behind
an unanswered approval plus a long test suite can finish without its
reply arriving (the approval itself still times out at 9 minutes).

## When would another way make more sense?

Use the editor when a human should watch the graph, read full diffs,
or run block tests/rules/chains. Use plain headless MCP when no
human approval is needed (permissions pre-allowed or denied). Use
Discord mode when agents run unattended but a human should stay one
click away from every ask.
