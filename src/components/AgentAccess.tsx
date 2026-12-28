import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { SITE_URL } from "../lib/siteUrl";
import { CodeBlock, ConfirmDialog, ErrorBanner, Skeleton, Time } from "./ui";

const MCP_URL = `${SITE_URL}/mcp`;
const SCOPES = [
  { name: "chats:read", label: "Chats" },
  { name: "device:read", label: "Device status, file names and tasks" },
];

export function AgentAccess() {
  const connections = useQuery(api.mcp.listConnections);
  const expiries = useQuery(api.agentTokens.expiries);
  const endOf = (id: string) => expiries?.find((e) => e.connectionId === id)?.expiresAt;
  const revoke = useMutation(api.mcp.revokeConnection);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);

  return (
    <section className="panel" id="agents" aria-labelledby="agents-h">
      <div className="panel-head">
        <h2 id="agents-h">Connect your AI agents (MCP)</h2>
      </div>
      <p>
        Let Claude, ChatGPT, Cursor or another agent search and read this backup. Access is read-only, and agents never see
        file contents.
      </p>

      <h3 className="agent-h">Sign in with OAuth</h3>
      <p className="muted">Add this URL to your agent. It opens Lapis Sync so you can approve the connection.</p>
      <CodeBlock code={MCP_URL} />

      <h3 className="agent-h">Use a token</h3>
      <p className="muted">For command-line agents that can’t open a browser. A token works until you disconnect it, or until the end date you pick.</p>
      <NewToken />

      <h3 className="agent-h">Connected agents</h3>
      {connections === undefined ? (
        <Skeleton lines={2} />
      ) : connections.length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Can read</th>
                <th>Last used</th>
                <th>Expires</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {connections.map((c) => (
                <tr key={c.id}>
                  <td data-label="Name">{c.name}</td>
                  <td data-label="Type">{c.kind === "apiKey" ? "Token" : "OAuth"}</td>
                  <td data-label="Can read">{SCOPES.filter((s) => c.scopes.includes(s.name)).map((s) => s.label).join(", ")}</td>
                  <td data-label="Last used"><Time ts={c.lastUsedAt} /></td>
                  <td data-label="Expires">{endOf(c.id) ? new Date(endOf(c.id)!).toLocaleDateString() : <span className="muted">Never</span>}</td>
                  <td>
                    <button className="btn sm" onClick={() => setRemoving(c)} aria-label={`Disconnect ${c.name}`}>
                      Disconnect
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title={`Disconnect ${removing.name}?`}
          body="It loses access right away. To use it again, connect it again."
          confirmLabel="Disconnect"
          danger
          onConfirm={async () => {
            await revoke({ id: removing.id });
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}

function NewToken() {
  const create = useAction(api.agentTokens.create);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState(SCOPES.map((s) => s.name));
  const [days, setDays] = useState<30 | 90 | 365 | undefined>();
  const [token, setToken] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (token) {
    return (
      <div className="stack" style={{ gap: 12 }}>
        <p className="note" role="status">Copy this now. The token won’t be shown again.</p>
        <CodeBlock code={token} />
        <p className="muted">Or add it to Claude Code:</p>
        <CodeBlock code={`claude mcp add --transport http lapis-sync ${MCP_URL} --header "Authorization: Bearer ${token}"`} />
        <div>
          <button className="btn" onClick={() => setToken(null)}>Done</button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="stack"
      style={{ gap: 12, maxWidth: 420 }}
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        try {
          setToken((await create({ name, scopes, days })).apiKey);
          setName("");
        } catch (e) {
          setError(e);
        } finally {
          setPending(false);
        }
      }}
    >
      <div className="field">
        <label htmlFor="token-name">Token name</label>
        <input id="token-name" className="input" maxLength={60} placeholder="Claude Code on my Mac" value={name} onChange={(e) => setName(e.target.value)} required disabled={pending} />
      </div>
      <fieldset className="agent-fieldset">
        <legend>Can read</legend>
        {SCOPES.map((s) => (
          <label className="check" key={s.name}>
            <input
              type="checkbox"
              checked={scopes.includes(s.name)}
              onChange={(e) => setScopes(e.target.checked ? [...scopes, s.name] : scopes.filter((x) => x !== s.name))}
              disabled={pending}
            />
            {s.label}
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="token-days">Expires</label>
        <select
          id="token-days"
          className="select"
          value={days ?? ""}
          onChange={(e) => setDays(e.target.value ? (Number(e.target.value) as 30 | 90 | 365) : undefined)}
          disabled={pending}
        >
          <option value="">Never, until I disconnect it</option>
          <option value="30">In 30 days</option>
          <option value="90">In 90 days</option>
          <option value="365">In 1 year</option>
        </select>
      </div>
      {error != null && <ErrorBanner error={error} />}
      <div>
        <button className="btn primary" type="submit" disabled={pending || !name.trim() || scopes.length === 0}>
          {pending ? "Creating…" : "Create token"}
        </button>
      </div>
    </form>
  );
}
