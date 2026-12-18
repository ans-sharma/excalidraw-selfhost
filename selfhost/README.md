# Self-hosted Excalidraw

Runs Excalidraw with live collaboration and server-side storage, with no dependency on excalidraw.com or Firebase.

| Container | Role |
| --- | --- |
| `web` | nginx: serves the app, proxies `/socket.io/` → `room` and `/api/` → `storage`. Published on `127.0.0.1:3030`. |
| `room` | `excalidraw/excalidraw-room`: relays live-collaboration messages (stores nothing). |
| `storage` | `storage/server.mjs`: saved drawings, share links, collab room snapshots and images, on disk in `./data`. |

## Run / update

```sh
cp selfhost/.env.example selfhost/.env   # then set PUBLIC_URL
docker compose -f selfhost/docker-compose.yml up -d --build
```

`PUBLIC_URL` (e.g. `https://draw.example.com`) is baked into the app at build time, so rebuild after changing it. Point your reverse proxy or Cloudflare Tunnel at `http://127.0.0.1:3030` (`PORT` in `.env` changes the port).

## Access & users

The hostname is meant to sit behind Cloudflare Access. The storage server scopes saved drawings by the `Cf-Access-Authenticated-User-Email` header, so each signed-in account has its own drawings. Without Access every visitor shares the `local` user.

## Data & backups

Everything persistent is in `selfhost/data/` (git-ignored):

- `drawings/<user hash>/` – saved drawings (`index.json` + `<id>.excalidraw`)
- `shareLinks/` – encrypted share-link scenes
- `scenes/` – encrypted collab room snapshots
- `files/` – encrypted images for share links and rooms

Back up that folder.

## Storage API

- `GET/POST /api/drawings`, `GET/PUT/DELETE /api/drawings/:id` – personal drawings
- `GET /api/v2/:id`, `POST /api/v2/post/` – share links (json.excalidraw.com compatible)
- `GET/PUT /api/files/<prefix>/<id>` – binary files
- `GET/PUT /api/scenes/:roomId` – collab snapshots (optimistic concurrency via `baseRev`)
