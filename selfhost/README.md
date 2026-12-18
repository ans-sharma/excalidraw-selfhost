# Self-hosted Excalidraw

Run your own Excalidraw with:

- **Drawings saved on your server**: save, open, rename and delete them from any device, with auto-save
- **Live collaboration** through your own collaboration server
- **Share links and images** stored on your server, with no Firebase or excalidraw.com services
- **Per-user drawings** when the site sits behind a login such as Cloudflare Access with Google
- **Export to PDF**: vector PDF with selectable text, next to PNG and SVG
- **Optional MCP server** so Claude and other AI agents can draw and edit diagrams in your drawings, off by default
- **No Excalidraw+ promotions and no third-party analytics**
- **No features that need excalidraw.com**: the AI tools (text to diagram, wireframe to code) are removed; Mermaid to Excalidraw still works because it runs in your browser

## Contents

- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Put it on the internet](#put-it-on-the-internet)
- [Add a login (recommended)](#add-a-login-recommended)
- [Using the app](#using-the-app)
- [Let AI agents draw (MCP, optional)](#let-ai-agents-draw-mcp-optional)
- [Data, backups and restore](#data-backups-and-restore)
- [Updating](#updating)
- [Configuration reference](#configuration-reference)
- [Troubleshooting](#troubleshooting)
- [Storage API](#storage-api)

## How it works

Three containers, run by Docker Compose. Only `web` is published, on `127.0.0.1:3030` by default:

```
browser ──▶ your proxy / Cloudflare Tunnel ──▶ web (nginx, :3030)
                                                 ├── /            the Excalidraw app
                                                 ├── /socket.io/ ─▶ room     (live collaboration)
                                                 └── /api/       ─▶ storage  (drawings, links, images)
```

| Container | Role |
| --- | --- |
| `web` | nginx: serves the built app and forwards `/socket.io/` and `/api/` to the other two. |
| `room` | [`excalidraw/excalidraw-room`](https://github.com/excalidraw/excalidraw-room): relays collaboration messages. It stores nothing. |
| `storage` | [`storage/server.mjs`](storage/server.mjs): a small Node server with no dependencies. It keeps everything as files in `selfhost/data/`. |

## Requirements

- Docker with Compose v2.17 or newer (`docker compose version`)
- About 4 GB of free RAM while building; very little once it's running (under 100 MB for all three containers)
- For use from other devices: a domain plus a reverse proxy or a Cloudflare Tunnel that serves it over **https**

## Quick start

```sh
git clone https://github.com/ans-sharma/excalidraw-selfhost.git
cd excalidraw-selfhost

cp selfhost/.env.example selfhost/.env
# edit selfhost/.env and set PUBLIC_URL to the address you'll open, e.g.
#   PUBLIC_URL=https://draw.example.com
# to only try it on this machine, use:
#   PUBLIC_URL=http://localhost:3030

docker compose -f selfhost/docker-compose.yml up -d --build
```

The first build takes a few minutes. Then check it:

```sh
docker compose -f selfhost/docker-compose.yml ps   # all three should be "Up", web and storage "healthy"
curl http://127.0.0.1:3030/api/health              # {"ok":true}
```

Open `PUBLIC_URL` in your browser. If you used `http://localhost:3030`, it works straight away on this machine.

> `PUBLIC_URL` is built into the app, because the browser uses it to reach the collaboration and share-link servers. If you change it, rebuild with the same `up -d --build` command.

## Put it on the internet

Point your domain at `http://127.0.0.1:3030` on the server. The proxy must pass **WebSocket** traffic through, or live collaboration won't connect.

### Option A: Cloudflare Tunnel

Add a rule to your `cloudflared` config, **above** the final catch-all rule:

```yaml
ingress:
  - hostname: draw.example.com
    service: http://localhost:3030
  # ... your other hostnames ...
  - service: http_status:404
```

Then create the DNS record and restart the tunnel:

```sh
cloudflared tunnel route dns <tunnel-name> draw.example.com
sudo systemctl restart cloudflared
```

Cloudflare Tunnel passes WebSockets through without extra settings.

### Option B: Caddy (automatic https)

```
draw.example.com {
    reverse_proxy 127.0.0.1:3030
}
```

### Option C: nginx

```nginx
server {
    server_name draw.example.com;
    client_max_body_size 100m;

    location / {
        proxy_pass http://127.0.0.1:3030;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 1h;
    }
    # plus your TLS settings (e.g. certbot)
}
```

## Add a login (recommended)

> [!WARNING]
>
> Without a login, **anyone with the URL** can open, overwrite or delete every saved drawing, and they all share one list.

The storage server reads the signed-in user's email from the `Cf-Access-Authenticated-User-Email` header, which Cloudflare Access adds. With Access in front, each account gets its own private list of drawings.

Set up Cloudflare Access with Google login in the [Zero Trust dashboard](https://one.dash.cloudflare.com/):

1. **Add Google as a login method:** go to **Settings → Authentication → Login methods → Add new → Google**. Enter a Google OAuth client ID and secret. In Google Cloud, the OAuth client's redirect URI must be `https://<your-team>.cloudflareaccess.com/cdn-cgi/access/callback`.
2. **Protect the hostname:** go to **Access → Applications → Add an application → Self-hosted**.
   - Domain: `draw.example.com`, with the path left empty
   - Login method: Google
   - Policy: **Allow**, with **Include → Emails** set to your address and anyone you want to let in
3. Open the site: you should get the Google login first.

> [!IMPORTANT]
>
> - **Only expose the app through Access.** Keep port 3030 bound to `127.0.0.1`, as it is by default. Anything that can reach port 3030 directly could send a fake email header and open someone else's drawings.
> - **Collaborators need access too.** Anyone you invite to a live session has to be in the Access policy, or the room link stops at the login page.

## Using the app

### Save and open drawings on the server

Everything is in the **☰ menu** (top left):

| Menu item | What it does |
| --- | --- |
| **New drawing** | Starts over on an empty canvas. The open server drawing is saved first; a canvas that isn't on the server asks before it's cleared. |
| **Open from server…** | Lists your saved drawings, newest first. Click one to open it. Hover over a drawing to rename (✏️) or delete (🗑) it. |
| **Save to server** | Asks for a name and saves the canvas as a new drawing. |
| **Save "‹name›"** | Shown once a drawing is open: saves over it straight away. |
| **Save to server as…** | Saves a copy under a new name, or lets you pick an existing drawing to overwrite. |

The welcome screen also has an **Open from server** shortcut.

### Auto-save

Once a drawing has been saved to or opened from the server, changes save on their own:

- About 2.5 seconds after you stop editing, and again when you close or switch away from the tab
- The badge at the bottom right shows the drawing's name and its state: **Unsaved changes** → **Saving…** → **Saved just now**. It turns red with **Auto-save failed** if a save doesn't go through; hover over it to see the error.
- A cleared canvas is never saved over a drawing.
- If you load something completely different into the canvas, such as a file or a share link, auto-save for the old drawing stops and a message tells you. Your saved drawing is left as it was.
- If the server copy has been deleted, auto-save stops and tells you; use **Save to server** to save it again.
- On phones the bottom bar is hidden, so the badge doesn't show, but auto-save still runs.

### Work on several devices

Sign in with the same account on your laptop, tablet and phone and they all see the same drawings. Every save carries a version number, so one device can never silently overwrite another's work:

- **Switching devices:** open the drawing on the other device (**Open from server…**) and carry on; it auto-saves there too.
- **Coming back:** when you return to a device that still has the drawing open (or reload it), it checks the server. If there's a newer version and you haven't changed anything there, it loads it straight away and says **Updated with changes from another device**. Open tabs also check every 30 seconds.
- **Both changed it:** if you edited the drawing on two devices without syncing in between, the second save is refused and you're asked what to do. Auto-save pauses and the badge turns red (**Changed on another device**) until you pick:

  - **Load latest**: take the version from the other device (your changes on this one are dropped)
  - **Keep mine as a copy**: save this device's version as "‹name› (copy)" and keep working on that; the other version stays as it is
  - **Overwrite with mine**: replace the server version with this one

  If you close the dialog, click the red badge to bring it back.

This is for moving between devices. To draw on the same drawing **at the same time** with live cursors, use live collaboration.

### Live collaboration

1. Click **Share** (top right) → **Start session**. On a phone, use **☰ menu → Live collaboration…** instead.
2. Send the link to the people you want to draw with. Everyone in the room sees changes as they happen.

The link contains the room's encryption key after the `#`, and browsers never send that part to the server. So the server only ever relays and stores encrypted data. Snapshots of the room are kept in `data/scenes/`, so people who join later still get the drawing.

To keep a collaborative drawing, use **Save to server** while you're in the session.

### Share a read-only copy

**Share** → **Export to Link** uploads an encrypted copy to your server and gives you a link to it. Anyone who can open the site and has the link can view it and make their own copy.

### Files on your computer

**Open**, **Save to…** and **Export image…** in the menu work as in normal Excalidraw. **Save to…** offers **Save to disk** and **Save to server**; read-only links live in the **Share** dialog. Your browser also keeps its own copy of the canvas, so reloading the page never loses work.

### Export to PDF

**☰ menu → Export as PDF…** (or **Export image…** → **PDF**) opens the export dialog with PDF selected. Pick the options you want (background, dark mode, only the selected shapes), click **Save as PDF**, then choose **Save as PDF** as the destination in your browser's print dialog.

The drawing fills exactly one page sized to fit it. The PDF is vector: it stays sharp when zoomed, text can be selected and searched, and the hand-drawn fonts are embedded. The file is named after the drawing. To export a single frame, select it first and turn on **Only selected**.

## Let AI agents draw (MCP, optional)

An optional fourth container, `mcp`, runs a [Model Context Protocol](https://modelcontextprotocol.io) server. Agents that speak MCP (Claude Code, Claude Desktop, Cursor and others) can then list your drawings and create or edit diagrams in them. Changes are saved like any other edit and show up in an open tab within a few seconds, through the [multi-device sync](#work-on-several-devices).

**It is off by default.** While it's off, the `mcp` container isn't created at all, and `/mcp` answers `503 The MCP server is turned off`.

### Turn it on

1. Add to `selfhost/.env`:

   ```sh
   COMPOSE_PROFILES=mcp
   ```

2. Start it:

   ```sh
   docker compose -f selfhost/docker-compose.yml up -d --build
   ```

3. In the app, open **☰ menu → AI agents (MCP)…** (the item only appears while the server is on), name a token, for example "Claude Code on my laptop", and click **Create token**. Copy the token straight away: it's shown only once. The dialog also gives you the server URL and a ready-made `claude mcp add` command.

Every user creates their own tokens the same way, while signed in.

### Turn it off

Remove (or comment out) `COMPOSE_PROFILES=mcp` in `selfhost/.env`, then remove the container. Docker Compose doesn't stop a running container just because its profile was turned off:

```sh
docker compose -f selfhost/docker-compose.yml rm -sf mcp
```

Tokens are kept, so they work again when you turn it back on.

### How agents are authenticated

Agents send a personal token with every request:

```
Authorization: Bearer exmcp_...
```

- **A token opens only its creator's drawings.** The storage server maps each token to the user who created it, and the MCP server never chooses a user itself. Another user's drawing ids just answer "not found".
- **Tokens are created and revoked in the app**, by the signed-in user. A token can't be used to create more tokens or to see the token list.
- **Only a hash is stored**, in `selfhost/data/mcp-tokens.json`. Each token is 256 random bits. The dialog shows when a token was last used, and revoking one takes effect immediately.
- Requests without a token, or with an unknown or revoked one, get `401`.

### Use it from other computers

On the server itself, agents can use `http://localhost:3030/mcp`. From anywhere else they use `https://draw.example.com/mcp`. If the site is behind **Cloudflare Access**, Access stops those requests at the Google login, which an agent can't complete. Let `/mcp` through once, in the [Zero Trust dashboard](https://one.dash.cloudflare.com/):

1. Go to **Access → Applications → Add an application → Self-hosted**.
2. Name it "Excalidraw MCP", with domain `draw.example.com` and path `mcp`.
3. Add a policy with **Action: Bypass**, **Include → Everyone**.
4. Save. A more specific path wins, so the rest of the site still needs the login.

The personal tokens then protect `/mcp`. Each user's agent can reach only that user's drawings, and only for as long as the token isn't revoked.

> [!TIP]
>
> For two locks instead of one (only you use the MCP), use an Access **service token** rather than a bypass: **Access → Service credentials → Service Tokens → Create**, then add a **Service Auth** policy for it to the `mcp` application. Your agent sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers as well as its bearer token.

> [!NOTE]
>
> The claude.ai website and Claude mobile apps only accept remote MCP servers that sign in with OAuth, which this server doesn't support yet. Use Claude Code, Claude Desktop (through `mcp-remote`) or any client that can send custom headers.

### Connect an agent

**Claude Code:** copy the command from the dialog, or:

```sh
claude mcp add --transport http excalidraw https://draw.example.com/mcp \
  --header "Authorization: Bearer exmcp_..."
```

Add `--scope user` to use it in every project. On the server itself you can use `http://localhost:3030/mcp` instead.

**Claude Desktop** and other clients that only run local (stdio) servers: bridge with [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) in the client's config:

```json
{
  "mcpServers": {
    "excalidraw": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://draw.example.com/mcp",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": { "AUTH_HEADER": "Bearer exmcp_..." }
    }
  }
}
```

Then ask, for example: _"Draw the architecture of my app in Excalidraw: browser → API → Postgres, with Redis as a cache."_

### Tools

| Tool | What it does |
| --- | --- |
| `list_drawings` | Lists your drawings |
| `get_drawing` | Shows a drawing's elements with their ids, positions, labels and connections |
| `create_drawing` | Creates a drawing from simple shapes, labels, arrows and frames. Shapes without `x`/`y` are laid out automatically, left to right or top to bottom along the arrows |
| `add_elements` | Adds elements to a drawing; arrows can connect to existing shapes |
| `update_elements` | Moves, resizes, relabels or recolors elements; attached arrows follow |
| `delete_elements` | Deletes elements, with their labels and attached arrows |
| `rename_drawing` | Renames a drawing |

Edits are safe while you're drawing in the same drawing: the server saves with the drawing's revision number and retries on a conflict, so it never overwrites your changes. If the agent saves while you have unsaved changes, your tab shows the usual conflict dialog.

## Data, backups and restore

Everything persistent is under `selfhost/data/`, which git ignores:

| Path | Contents |
| --- | --- |
| `drawings/<user-hash>/` | Saved drawings: `index.json` (names and dates) plus one `<id>.excalidraw` file per drawing. These are **plain JSON, not encrypted**. |
| `shareLinks/` | Encrypted share-link scenes |
| `scenes/` | Encrypted collaboration-room snapshots |
| `files/` | Encrypted images used in share links and rooms |

Each `<user-hash>` is the first 32 characters of the SHA-256 of the user's lowercased email, or of `local` when there's no login:

```sh
printf '%s' 'you@example.com' | sha256sum | cut -c1-32
```

**Back up:**

```sh
tar czf excalidraw-backup-$(date +%F).tgz -C selfhost data
```

**Restore:**

```sh
docker compose -f selfhost/docker-compose.yml stop storage
tar xzf excalidraw-backup-YYYY-MM-DD.tgz -C selfhost
docker compose -f selfhost/docker-compose.yml start storage
```

The `.excalidraw` files are normal Excalidraw files. You can also open them directly with **Open** in any Excalidraw.

## Updating

Get this fork's latest changes:

```sh
git pull
docker compose -f selfhost/docker-compose.yml up -d --build
```

Merge in new releases from the official Excalidraw project:

```sh
git remote add upstream https://github.com/excalidraw/excalidraw.git   # once
git fetch upstream
git merge upstream/master
docker compose -f selfhost/docker-compose.yml up -d --build
```

Your data in `selfhost/data/` is untouched by updates and rebuilds.

## Configuration reference

`selfhost/.env`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_URL` | _(required)_ | Full address the app is opened at, e.g. `https://draw.example.com`. Built into the app. |
| `PORT` | `3030` | Port on `127.0.0.1` where `web` is published. |
| `COMPOSE_PROFILES` | _(empty)_ | `mcp` turns on the [MCP server](#let-ai-agents-draw-mcp-optional). |

Storage server, set under `storage: environment:` in `docker-compose.yml`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MAX_BODY_BYTES` | `104857600` (100 MB) | Largest drawing or upload accepted. To raise it, also raise `client_max_body_size` in `nginx.conf`. |
| `DEFAULT_USER` | `local` | User name for requests without a login header. |

Useful commands:

```sh
docker compose -f selfhost/docker-compose.yml logs -f            # follow logs
docker compose -f selfhost/docker-compose.yml restart            # restart everything
docker compose -f selfhost/docker-compose.yml down               # stop (data is kept)
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `set PUBLIC_URL in selfhost/.env` when starting | Create `selfhost/.env` from `.env.example` and set `PUBLIC_URL`. |
| "This site can't be reached" / `DNS_PROBE_FINISHED_NXDOMAIN` | The DNS record is missing or still propagating. If you opened the URL before the record existed, your computer may have cached "not found" for up to 30 minutes: flush your DNS cache or wait. |
| Live collaboration never connects | Your proxy isn't passing WebSockets, or `PUBLIC_URL` doesn't match the address in the browser. Fix the setting and rebuild. |
| The Open dialog says "Not signed in" | Requests aren't coming through Cloudflare Access, so no email header arrives. Check that the Access application covers the hostname. |
| **Auto-save failed** / save errors | Check `docker compose ... logs storage`. If you see permission errors on `/data`, the folder must be writable by user id 1000: `sudo chown -R 1000:1000 selfhost/data`. |
| The page still shows an old version after an update | Hard-reload with Ctrl+Shift+R (Cmd+Shift+R on Mac); the app is cached for offline use. |
| `/mcp` says "The MCP server is turned off", or the menu has no **AI agents (MCP)** item | Set `COMPOSE_PROFILES=mcp` in `selfhost/.env`, then `docker compose ... up -d --build`. |
| An agent gets `401` from `/mcp` | The `Authorization: Bearer` header is missing, or the token was revoked. Create a new one in **☰ → AI agents (MCP)**. |
| An agent gets a login page or `302` from `/mcp` | Cloudflare Access stopped it: see [Use it from other computers](#use-it-from-other-computers). |
| `web` shows "unhealthy" | `docker compose ... logs web`; the health check calls `http://127.0.0.1` inside the container. |

## Storage API

All endpoints are under `/api` and return JSON unless noted. Drawings are scoped to the signed-in user.

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Health check |
| `GET /api/me` | The current user (email or `local`) |
| `GET /api/drawings` | List your drawings |
| `POST /api/drawings` | Create one: `{ "name": "...", "scene": { ...excalidraw JSON... } }` |
| `GET /api/drawings/:id` | Get a drawing together with its scene |
| `GET /api/drawings/:id?meta=1` | Just its details (`name`, `updatedAt`, `size`, `rev`), to check for changes |
| `PUT /api/drawings/:id` | Update it: `{ "name"?: "...", "scene"?: {...}, "baseRev"?: n }`. Each scene save bumps `rev`. With `baseRev`, a save based on an older version is refused with `409`. |
| `DELETE /api/drawings/:id` | Delete it |
| `GET /api/mcp-tokens` | Your MCP tokens (names and dates, never the tokens) |
| `POST /api/mcp-tokens` | Create one: `{ "name": "..." }`. The response holds the token, once. |
| `DELETE /api/mcp-tokens/:id` | Revoke one |
| `GET /api/v2/:id`, `POST /api/v2/post/` | Share links, in the same format as `json.excalidraw.com` (binary) |
| `GET/PUT /api/files/<prefix>/<id>` | Encrypted image files (binary) |
| `GET/PUT /api/scenes/:roomId` | Encrypted collaboration-room snapshots. A `PUT` must send the `baseRev` it was based on and gets `409` if someone saved in between. |

Example, listing your drawings from the command line on the server:

```sh
curl -s http://127.0.0.1:3030/api/drawings
```
