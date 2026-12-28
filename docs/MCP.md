# Connect your AI agents (MCP)

Let Claude, ChatGPT, Cursor or another MCP client search and read your Lapis Sync backup. Access is read-only.

Your server is at `https://<deployment>.convex.site/mcp`. It runs inside your deployment through the [Convex MCP component](https://www.convex.dev/components/mcp).

## Before you start

- Deploy the app and sign in with an email in `ALLOWED_EMAILS`.
- Set `SITE_URL` if the website uses a custom domain. Approval opens at `SITE_URL/connect`. Without it, the `convex.site` address is used.

## Sign in with OAuth

1. Copy the URL from **Settings → Connect your AI agents (MCP)**.
2. Add it to your agent as a remote MCP server.
3. Your browser opens Lapis Sync. Sign in, check what the agent can read, and choose **Allow**.

In Claude Code, add the server, then run `/mcp` to sign in:

```bash
claude mcp add --transport http lapis-sync https://<deployment>.convex.site/mcp
```

Access tokens last an hour and refresh on their own.

## Use a token

Use this for a command-line agent that can't open a browser.

1. In Settings, name the token, choose what it can read and, if you like, when it expires.
2. Copy it. It's shown once, and only its hash is stored.
3. Send it as a bearer token:

```bash
claude mcp add --transport http lapis-sync https://<deployment>.convex.site/mcp \
  --header "Authorization: Bearer <token>"
```

A token works until you disconnect it, or until the end date you picked: 30 days, 90 days or 1 year. The default is no end date. Prefer OAuth when your agent supports it.

## What agents can read

| Tool | Permission | Returns |
| --- | --- | --- |
| `list_chats` | `chats:read` | Recent chats, or a title search |
| `search_messages` | `chats:read` | Matching snippets from message text |
| `read_chat` | `chats:read` | Messages, a page at a time |
| `list_devices` | `device:read` | Check-in, backup, last error and storage |
| `search_files` | `device:read` | Paths, sizes and backup times |
| `list_scheduled_tasks` | `device:read` | Task names, schedules and on or off |

No tool returns file contents, settings snapshots or device tokens. No tool writes, queues a prompt or changes a task. Text inside a backed-up chat could try to steer an agent, and a write tool would let it reach your Lapis.

Chats can hold private details. An agent you connect sends what it reads to its own model provider.

## Disconnect an agent

Choose **Disconnect** in Settings. It loses access right away. Removing an email from `ALLOWED_EMAILS` also blocks every agent that person connected.

## Test it

Run `scripts/e2e.mjs` on a dev deployment first, then `scripts/mcp-e2e.mjs` with the same `E2E_EMAIL` and `E2E_PASSWORD`. It checks sign-in, permissions, every tool and revocation.

## Working on the code

This is a different server. Convex's command-line tool has its own MCP server that lets a coding agent inspect a deployment's tables, logs and functions. Use it on dev only:

```bash
npx -y convex@latest mcp start --project-dir . \
  --disable-tools envGet,envList,envSet,envRemove,run
```

Never pass `--dangerously-enable-production-deployments`. It lets an agent write to production.
