// "AI agents (MCP)" dialog: each signed-in user creates and revokes their own
// tokens for the optional MCP server (selfhost/mcp). A token opens only the
// drawings of the user who created it.

import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import ConfirmDialog from "@excalidraw/excalidraw/components/ConfirmDialog";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import {
  checkIcon,
  copyIcon,
  PlusIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";
import Spinner from "@excalidraw/excalidraw/components/Spinner";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { Tooltip } from "@excalidraw/excalidraw/components/Tooltip";
import { useCallback, useEffect, useState } from "react";

import { atom, useAtom } from "../app-jotai";

import { formatDate, request } from "./ServerDrawings";

import "./ServerDrawings.scss";

type McpToken = {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
};

export const mcpDialogAtom = atom(false);

/** Whether the MCP server is running (its Compose profile is on). */
export const useMcpEnabled = () => {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/mcp/health", { cache: "no-store" })
      .then((response) => !cancelled && setEnabled(response.ok))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return enabled;
};

const CopyField = ({ label, value }: { label: string; value: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="McpTokens__copy">
      <span className="McpTokens__copyLabel">{label}</span>
      <div className="McpTokens__copyRow">
        <code>{value}</code>
        <Tooltip label={copied ? "Copied" : "Copy"}>
          <button
            type="button"
            className="ServerDrawings__action McpTokens__copyButton"
            aria-label={`Copy ${label}`}
            onClick={async () => {
              await copyTextToSystemClipboard(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? checkIcon : copyIcon}
          </button>
        </Tooltip>
      </div>
    </div>
  );
};

export const McpTokensDialog = () => {
  const [isOpen, setOpen] = useAtom(mcpDialogAtom);
  const [user, setUser] = useState<string | null>(null);
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ id: string; token: string } | null>(
    null,
  );
  const [revoking, setRevoking] = useState<McpToken | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await request<{ user: string; tokens: McpToken[] }>(
        "/api/mcp-tokens",
      );
      setUser(result.user);
      setTokens(result.tokens);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setTokens(null);
      setCreated(null);
      setError(null);
      setName("");
      load();
    }
  }, [isOpen, load]);

  if (!isOpen) {
    return null;
  }

  const close = () => setOpen(false);
  const url = `${window.location.origin}/mcp`;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await request<McpToken & { token: string }>(
        "/api/mcp-tokens",
        {
          method: "POST",
          body: JSON.stringify({ name: name.trim() || "AI agent" }),
        },
      );
      setCreated({ id: result.id, token: result.token });
      setName("");
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: McpToken) => {
    setBusy(true);
    setError(null);
    try {
      await request(`/api/mcp-tokens/${encodeURIComponent(token.id)}`, {
        method: "DELETE",
      });
      setRevoking(null);
      if (created?.id === token.id) {
        setCreated(null);
      }
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (revoking) {
    return (
      <ConfirmDialog
        title="Revoke token"
        confirmText="Revoke"
        onConfirm={() => revoke(revoking)}
        onCancel={() => setRevoking(null)}
      >
        <p>
          Agents using <strong>{revoking.name}</strong> will lose access to your
          drawings straight away.
        </p>
      </ConfirmDialog>
    );
  }

  return (
    <Dialog size="regular" onCloseRequest={close} title="AI agents (MCP)">
      <div className="ServerDrawings McpTokens">
        <p className="ServerDrawings__user">
          Let AI agents such as Claude list, draw and edit your drawings. Each
          token opens only your own drawings
          {user && user !== "local" ? ` (${user})` : ""}.
        </p>

        {created ? (
          <div className="McpTokens__created">
            <p>
              <strong>Copy your token now.</strong> It won't be shown again.
            </p>
            <CopyField label="Token" value={created.token} />
            <CopyField label="Server URL" value={url} />
            <CopyField
              label="Claude Code"
              value={`claude mcp add --transport http excalidraw ${url} --header "Authorization: Bearer ${created.token}"`}
            />
          </div>
        ) : (
          <div className="ServerDrawings__saveRow">
            <TextField
              label="New token for"
              placeholder="e.g. Claude Code on my laptop"
              value={name}
              onChange={setName}
              fullWidth
              onKeyDown={(event) => event.key === "Enter" && create()}
            />
            <FilledButton
              size="large"
              label="Create token"
              icon={PlusIcon}
              status={busy ? "loading" : null}
              onClick={create}
            />
          </div>
        )}

        {error && <p className="ServerDrawings__error">{error}</p>}

        {tokens === null && !error && (
          <div className="ServerDrawings__loading">
            <Spinner />
          </div>
        )}

        {tokens && tokens.length > 0 && (
          <>
            <h4 className="ServerDrawings__heading">Your tokens</h4>
            <ul className="ServerDrawings__list">
              {tokens.map((token) => (
                <li key={token.id} className="ServerDrawings__item">
                  <div className="ServerDrawings__main McpTokens__row">
                    <span className="ServerDrawings__text">
                      <span className="ServerDrawings__name">{token.name}</span>
                      <span className="ServerDrawings__meta">
                        Created {formatDate(token.createdAt)} ·{" "}
                        {token.lastUsedAt
                          ? `last used ${formatDate(token.lastUsedAt)}`
                          : "never used"}
                      </span>
                    </span>
                  </div>
                  <div className="ServerDrawings__actions">
                    <Tooltip label="Revoke">
                      <button
                        type="button"
                        className="ServerDrawings__action ServerDrawings__action--danger"
                        aria-label={`Revoke ${token.name}`}
                        onClick={() => setRevoking(token)}
                      >
                        {TrashIcon}
                      </button>
                    </Tooltip>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="McpTokens__note">
          Agents connect to <code>{url}</code>. If this site is behind a login
          such as Cloudflare Access, its owner has to let <code>/mcp</code>{" "}
          through first: see “Use it from other computers” in the self-hosting
          README.
        </p>
      </div>
    </Dialog>
  );
};
