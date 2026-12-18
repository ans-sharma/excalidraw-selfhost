# Contributing to excalidraw-selfhost

Thanks for helping out! This repository is a self-hosted fork of [Excalidraw](https://github.com/excalidraw/excalidraw). It adds server storage, auto-save, multi-device sync, self-hosted collaboration and PDF export, and removes everything that depends on excalidraw.com. See the [self-hosting guide](selfhost/README.md) for what it does from a user's point of view.

- [What belongs here](#what-belongs-here)
- [Where things live](#where-things-live)
- [Set up a development environment](#set-up-a-development-environment)
- [Guidelines](#guidelines)
- [Checks](#checks)
- [Pull requests](#pull-requests)
- [Merging upstream Excalidraw](#merging-upstream-excalidraw)

## What belongs here

| Kind of change | Where it goes |
| --- | --- |
| Self-hosting: storage, auto-save, sync, Docker, proxy and login setup, the server drawings UI, PDF export | **This repository** |
| A bug in the editor itself that also happens on [excalidraw.com](https://excalidraw.com) | **[Upstream Excalidraw](https://github.com/excalidraw/excalidraw/issues)**. It reaches this fork with the next upstream merge. |
| A feature that needs an excalidraw.com service (AI, Excalidraw+, Firebase…) | **Not accepted**: everything here must work on a server you run yourself |

Not sure? Open an issue first and describe what you'd like to change.

## Where things live

Most of the repository is upstream Excalidraw. The fork's own code is kept in a few places:

| Path | What it is |
| --- | --- |
| `selfhost/docker-compose.yml` | The containers: `web` (nginx + built app), `room` (collaboration server), `storage`, and the optional `mcp` (profile `mcp`) |
| `selfhost/Dockerfile.app`, `selfhost/nginx.conf` | Builds the app for `PUBLIC_URL` and proxies `/api/`, `/socket.io/` and `/mcp` |
| `selfhost/storage/server.mjs` | Storage server: share links, images, collaboration snapshots, personal drawings and per-user MCP tokens. Plain Node, **no dependencies**. |
| `selfhost/mcp/server.mjs`, `scene.mjs`, `excalidraw-app/components/McpTokens.tsx` | MCP server for AI agents: the tools, which act as the user whose token they get (`server.mjs`), and building and editing Excalidraw elements, including auto-layout (`scene.mjs`, pure functions with tests in `scene.test.mjs`), and the in-app dialog where users create their tokens (`McpTokens.tsx`) |
| `excalidraw-app/components/ServerDrawings.tsx` (+ `.scss`) | Server drawings: open/save dialog, auto-save, multi-device sync and conflict dialog, the footer badge, **New drawing** |
| `excalidraw-app/data/firebase.ts` | Client for the storage server. The name is kept from upstream so the rest of the app needs no changes; it no longer uses Firebase. |
| `excalidraw-app/App.tsx`, `components/AppMainMenu.tsx`, `AppWelcomeScreen.tsx`, `AppFooter.tsx` | Wiring the above into the app, and the menu and welcome screen without Excalidraw+ items |
| `packages/excalidraw/data/pdf.ts`, `components/ImageExportDialog.tsx` | PDF export |

To find your way around the rest of the code, see upstream's [codebase docs](https://plus.excalidraw.com/docs/sdk/contributing).

## Set up a development environment

You need **Node.js 22.13 or newer**, **pnpm 11** and, to try the whole stack, **Docker**.

```sh
git clone https://github.com/ans-sharma/excalidraw-selfhost.git
cd excalidraw-selfhost
corepack enable   # provides the pinned pnpm; or prefix commands with `npx pnpm@11.28.12`
pnpm install
```

### Run the app with live reload

1. **Start the storage server** in one terminal:

   ```sh
   DATA_DIR=/tmp/excalidraw-dev-data node selfhost/storage/server.mjs
   ```

   It listens on port 8787. The dev server forwards `/api` to it; to use another address, set `VITE_APP_DEV_STORAGE_PROXY`.

2. **Point the app at it.** Create `.env.development.local` in the repository root (it's git-ignored):

   ```sh
   VITE_APP_STORAGE_API_URL=/api
   VITE_APP_BACKEND_V2_GET_URL=/api/v2/
   VITE_APP_BACKEND_V2_POST_URL=/api/v2/post/
   VITE_APP_WS_SERVER_URL=http://localhost:3002
   VITE_APP_FIREBASE_CONFIG={}
   ```

3. **Optional: a collaboration server**, for working on live collaboration:

   ```sh
   docker run --rm -p 3002:80 -e PORT=80 excalidraw/excalidraw-room
   ```

4. **Start the app:**

   ```sh
   pnpm start
   ```

   It opens on <http://localhost:3001>.

Without a login proxy in front, every request counts as the user `local`. To act as a signed-in user, send the header Cloudflare Access would add:

```sh
curl -H "cf-access-authenticated-user-email: someone@example.com" http://localhost:8787/api/drawings
```

### Run the whole stack

This is the same setup users run. Use it before opening a pull request that touches `selfhost/`.

```sh
cp selfhost/.env.example selfhost/.env   # set PUBLIC_URL=http://localhost:3030
docker compose -f selfhost/docker-compose.yml up -d --build
```

Open <http://localhost:3030>. After rebuilding, reload the page twice: the app's offline cache serves the old version the first time.

### Try two devices

Multi-device sync is easiest to test with a normal window and a private window side by side. They share the same user but not the same browser storage, just like a laptop and a tablet.

## Guidelines

**Look and feel**

- Build UI from Excalidraw's own components and styles so it looks native: `Dialog`, `ConfirmDialog`, `openConfirmModal`, `DialogActionButton`, `FilledButton`, `TextField`, `Tooltip`, `Card`, `Spinner`, the icons in `packages/excalidraw/components/icons.tsx`, and CSS variables such as `--color-primary`, `--button-hover-bg` and `--border-radius-lg`.
- Don't use the browser's `alert`, `confirm` or `prompt`.
- Check light and dark mode, and a phone-sized window.

**Never lose a drawing**

- Never save an empty canvas, or a canvas that now holds a different drawing, over a server drawing.
- Saves of an existing drawing send `baseRev`, so the server can refuse a save based on an older version (`409`). Don't remove this for convenience.
- When unsure, ask the user (Excalidraw's confirm dialogs) instead of overwriting.

**Keep upstream merges easy**

- Put fork code in `selfhost/` and `excalidraw-app/` where you can. When you must change `packages/`, keep the change small and mention the fork in a comment.
- Prefer an existing option (such as `aiEnabled={false}`) over deleting upstream code.

**Storage server**

- No npm dependencies: it should run with plain `node server.mjs`.
- Validate every id and path segment (`SAFE_SEGMENT`), write files atomically, and keep data per user.

**Privacy**

- No analytics or trackers, and no calls to services the user didn't set up.
- Don't put real domains, emails or secrets in the repository. Use `draw.example.com`, and never commit `selfhost/.env` or `selfhost/data/`.

**Docs**

- Update [`selfhost/README.md`](selfhost/README.md) when behaviour, settings or the storage API change.

## Checks

Run these before you push. They are what CI runs on every pull request:

```sh
pnpm test:typecheck          # TypeScript
pnpm test:code               # ESLint
pnpm test:other              # Prettier
pnpm test:app --watch=false  # Vitest
```

`pnpm fix` fixes most formatting and lint problems. If you changed `selfhost/storage/server.mjs`, also run `node --check selfhost/storage/server.mjs` and try it with the Docker stack. If you changed `selfhost/mcp/`, run `npm ci && npm test` there, and try a tool call against the stack with the `mcp` profile on.

## Pull requests

1. Fork the repository and branch off `selfhost`, the default branch.
2. Keep each pull request to one change, with tests where the code is testable.
3. Use a title of the form `type(scope): summary`. A check enforces this.
   - **Types:** `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `style`, `revert`
   - **Scopes:** `selfhost` for fork-specific work; otherwise `app`, `editor`, `docker` or `repo`
   - Example: `fix(selfhost): keep auto-save paused while the conflict dialog is closed`
4. In the description, say what changed, why, and how you tested it. For UI changes, add screenshots in light and dark mode.

## Merging upstream Excalidraw

Maintainers bring in upstream releases like this:

```sh
git remote add upstream https://github.com/excalidraw/excalidraw.git   # once
git fetch upstream
git merge upstream/master
```

Conflicts usually show up in the files listed in [Where things live](#where-things-live). After merging, run all the checks and try the Docker stack: open, save, auto-save, collaboration, share link and PDF export.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE), the same as Excalidraw.
