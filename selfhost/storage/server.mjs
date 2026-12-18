// Minimal self-hosted storage backend for Excalidraw.
//
// Replaces the hosted services the app normally talks to:
//   - json.excalidraw.com  -> /api/v2/:id, /api/v2/post/   (share links)
//   - Firebase Storage     -> /api/files/<prefix>/<id>      (encrypted images)
//   - Firebase Firestore   -> /api/scenes/:roomId           (collab room snapshots)
// and adds a personal drawings store:
//   - /api/drawings[/:id]  (per user, keyed on the Cloudflare Access email)
// and personal access tokens for the optional MCP server:
//   - /api/mcp-tokens[/:id]  (each user creates and revokes their own)
//
// No dependencies; everything lives on disk under DATA_DIR.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = path.resolve(process.env.DATA_DIR || "./data");
const MAX_BODY = Number(process.env.MAX_BODY_BYTES || 100 * 1024 * 1024);
const DEFAULT_USER = process.env.DEFAULT_USER || "local";

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "RequestTooLargeError"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

const readJson = async (req) => {
  try {
    return JSON.parse((await readBody(req)).toString("utf8"));
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    throw new HttpError(400, "invalid JSON");
  }
};

const send = (res, status, body, headers = {}) => {
  if (Buffer.isBuffer(body)) {
    res.writeHead(status, {
      "content-type": "application/octet-stream",
      "content-length": body.length,
      ...headers,
    });
    res.end(body);
    return;
  }
  const json = JSON.stringify(body ?? {});
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(json);
};

const segment = (value) => {
  if (!SAFE_SEGMENT.test(value)) {
    throw new HttpError(400, "invalid path segment");
  }
  return value;
};

// atomic write: write to temp file, then rename
const writeFileAtomic = async (file, data) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
};

const readFileOrNull = async (file) => {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
};

const newId = () => crypto.randomBytes(12).toString("base64url");

// per-key promise chain so read-modify-write on one key is serialized
const locks = new Map();
const withLock = async (key, fn) => {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((r) => (release = r));
  const chain = prev.then(() => current);
  locks.set(key, chain);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === chain) {
      locks.delete(key);
    }
  }
};

// --- users -------------------------------------------------------------------

const MCP_TOKEN_HEADER = "x-mcp-token";

const getUser = async (req) => {
  // Sent only by the MCP container, which talks to this server directly.
  // nginx removes the header from requests coming from outside.
  const token = req.headers[MCP_TOKEN_HEADER];
  if (typeof token === "string" && token) {
    const user = await userForMcpToken(token);
    if (!user) {
      throw new HttpError(401, "invalid or revoked token");
    }
    return user;
  }
  // Set by Cloudflare Access on every request that passed the login policy.
  const email = req.headers["cf-access-authenticated-user-email"];
  return (
    (typeof email === "string" && email.trim().toLowerCase()) || DEFAULT_USER
  );
};

// --- MCP tokens --------------------------------------------------------------
//
// Stored hashed in DATA_DIR/mcp-tokens.json:
//   { [sha256 of token]: { id, user, name, createdAt, lastUsedAt } }
// The token itself is shown once, when it's created.

const TOKENS_FILE = () => path.join(DATA_DIR, "mcp-tokens.json");
const MAX_TOKENS_PER_USER = 20;
const TOKEN_PREFIX = "exmcp_";

const hashToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

let tokensCache = null;
const readTokens = async () => {
  if (!tokensCache) {
    const data = await readFileOrNull(TOKENS_FILE());
    tokensCache = data ? JSON.parse(data.toString("utf8")) : {};
  }
  return tokensCache;
};
const writeTokens = async (tokens) => {
  tokensCache = tokens;
  await writeFileAtomic(TOKENS_FILE(), JSON.stringify(tokens, null, 2));
};

const userForMcpToken = async (token) => {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) {
    return null;
  }
  const hash = hashToken(token);
  const entry = (await readTokens())[hash];
  if (!entry) {
    return null;
  }
  // record use, at most every 5 minutes
  if (Date.now() - (entry.lastUsedAt || 0) > 5 * 60 * 1000) {
    await withLock("mcp-tokens", async () => {
      const tokens = await readTokens();
      if (tokens[hash]) {
        tokens[hash].lastUsedAt = Date.now();
        await writeTokens(tokens);
      }
    });
  }
  return entry.user;
};

const publicToken = ({ id, name, createdAt, lastUsedAt }) => ({
  id,
  name,
  createdAt,
  lastUsedAt: lastUsedAt || null,
});

const handleMcpTokens = async (req, res, parts) => {
  if (req.headers[MCP_TOKEN_HEADER]) {
    // a token can't be used to create or list tokens
    throw new HttpError(403, "sign in to manage tokens");
  }
  const user = await getUser(req);
  const mine = (tokens) =>
    Object.values(tokens).filter((entry) => entry.user === user);

  if (parts.length === 0 && req.method === "GET") {
    const tokens = mine(await readTokens())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(publicToken);
    return send(res, 200, { user, tokens });
  }

  if (parts.length === 0 && req.method === "POST") {
    const body = await readJson(req);
    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 100)
        : "Token";
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
    const entry = {
      id: newId(),
      user,
      name,
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    await withLock("mcp-tokens", async () => {
      const tokens = { ...(await readTokens()) };
      if (mine(tokens).length >= MAX_TOKENS_PER_USER) {
        throw new HttpError(
          400,
          `at most ${MAX_TOKENS_PER_USER} tokens; revoke one first`,
        );
      }
      tokens[hashToken(token)] = entry;
      await writeTokens(tokens);
    });
    return send(res, 201, { ...publicToken(entry), token });
  }

  if (parts.length === 1 && req.method === "DELETE") {
    const id = segment(parts[0]);
    await withLock("mcp-tokens", async () => {
      const tokens = { ...(await readTokens()) };
      const hash = Object.keys(tokens).find(
        (key) => tokens[key].id === id && tokens[key].user === user,
      );
      if (!hash) {
        throw new HttpError(404, "token not found");
      }
      delete tokens[hash];
      await writeTokens(tokens);
    });
    return send(res, 200, { ok: true });
  }

  throw new HttpError(405, "method not allowed");
};

const userDir = (user) =>
  path.join(
    DATA_DIR,
    "drawings",
    crypto.createHash("sha256").update(user).digest("hex").slice(0, 32),
  );

// --- share links (json.excalidraw.com compatible) -----------------------------

const shareLinkFile = (id) => path.join(DATA_DIR, "shareLinks", `${id}.bin`);

const handleShareLinks = async (req, res, parts) => {
  // POST /api/v2/post/
  if (req.method === "POST" && parts[0] === "post" && parts.length <= 1) {
    const body = await readBody(req);
    const id = newId();
    await writeFileAtomic(shareLinkFile(id), body);
    return send(res, 200, { id });
  }
  // GET /api/v2/:id
  if (req.method === "GET" && parts.length === 1) {
    const data = await readFileOrNull(shareLinkFile(segment(parts[0])));
    if (!data) {
      throw new HttpError(404, "not found");
    }
    return send(res, 200, data);
  }
  throw new HttpError(404, "not found");
};

// --- binary files (Firebase Storage replacement) ------------------------------

const handleFiles = async (req, res, parts) => {
  if (parts.length < 2 || parts.length > 6) {
    throw new HttpError(400, "invalid file path");
  }
  const file = path.join(DATA_DIR, "files", ...parts.map(segment));
  if (req.method === "PUT") {
    await writeFileAtomic(file, await readBody(req));
    return send(res, 200, { ok: true });
  }
  if (req.method === "GET") {
    const data = await readFileOrNull(file);
    if (!data) {
      throw new HttpError(404, "not found");
    }
    return send(res, 200, data, {
      "cache-control": "private, max-age=31536000, immutable",
    });
  }
  throw new HttpError(405, "method not allowed");
};

// --- collab room scenes (Firestore replacement) -------------------------------
// Stored encrypted with the room key; the server never sees plaintext.
// Uses optimistic concurrency: PUT must carry the `rev` it was based on.

const sceneFile = (roomId) => path.join(DATA_DIR, "scenes", `${roomId}.json`);

const handleScenes = async (req, res, parts) => {
  if (parts.length !== 1) {
    throw new HttpError(404, "not found");
  }
  const roomId = segment(parts[0]);
  const file = sceneFile(roomId);

  if (req.method === "GET") {
    const data = await readFileOrNull(file);
    if (!data) {
      throw new HttpError(404, "not found");
    }
    return send(res, 200, JSON.parse(data.toString("utf8")));
  }

  if (req.method === "PUT") {
    const body = await readJson(req);
    if (
      typeof body.iv !== "string" ||
      typeof body.ciphertext !== "string" ||
      typeof body.sceneVersion !== "number"
    ) {
      throw new HttpError(400, "invalid scene");
    }
    return withLock(`scene:${roomId}`, async () => {
      const existing = await readFileOrNull(file);
      const current = existing ? JSON.parse(existing.toString("utf8")) : null;
      const currentRev = current ? current.rev : 0;
      if ((body.baseRev ?? 0) !== currentRev) {
        return send(res, 409, { conflict: true, scene: current });
      }
      const stored = {
        rev: currentRev + 1,
        sceneVersion: body.sceneVersion,
        iv: body.iv,
        ciphertext: body.ciphertext,
        updatedAt: Date.now(),
      };
      await writeFileAtomic(file, JSON.stringify(stored));
      return send(res, 200, stored);
    });
  }
  throw new HttpError(405, "method not allowed");
};

// --- personal drawings --------------------------------------------------------
// Layout: drawings/<userhash>/index.json (metadata) + <id>.excalidraw (scene)

const readIndex = async (dir) => {
  const data = await readFileOrNull(path.join(dir, "index.json"));
  return data ? JSON.parse(data.toString("utf8")) : {};
};

const writeIndex = (dir, index) =>
  writeFileAtomic(path.join(dir, "index.json"), JSON.stringify(index));

const cleanName = (name) => {
  if (typeof name !== "string" || !name.trim()) {
    throw new HttpError(400, "name is required");
  }
  return name.trim().slice(0, 200);
};

const handleDrawings = async (req, res, parts, query) => {
  const user = await getUser(req);
  const dir = userDir(user);

  if (parts.length === 0) {
    if (req.method === "GET") {
      const index = await readIndex(dir);
      const drawings = Object.entries(index)
        .map(([id, meta]) => ({ id, ...meta }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return send(res, 200, { user, drawings });
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!body.scene || typeof body.scene !== "object") {
        throw new HttpError(400, "scene is required");
      }
      const id = newId();
      const data = JSON.stringify(body.scene);
      return withLock(`drawings:${dir}`, async () => {
        await writeFileAtomic(path.join(dir, `${id}.excalidraw`), data);
        const index = await readIndex(dir);
        const now = Date.now();
        index[id] = {
          name,
          createdAt: now,
          updatedAt: now,
          size: data.length,
          rev: 1,
        };
        await writeIndex(dir, index);
        return send(res, 200, { id, ...index[id] });
      });
    }
    throw new HttpError(405, "method not allowed");
  }

  if (parts.length !== 1) {
    throw new HttpError(404, "not found");
  }
  const id = segment(parts[0]);
  const file = path.join(dir, `${id}.excalidraw`);

  if (req.method === "GET") {
    const index = await readIndex(dir);
    if (query.has("meta")) {
      // cheap "has it changed?" check for other devices
      if (!index[id]) {
        throw new HttpError(404, "not found");
      }
      return send(res, 200, { id, rev: 0, ...index[id] });
    }
    const data = await readFileOrNull(file);
    if (!index[id] || !data) {
      throw new HttpError(404, "not found");
    }
    return send(res, 200, {
      id,
      rev: 0,
      ...index[id],
      scene: JSON.parse(data.toString("utf8")),
    });
  }

  if (req.method === "PUT") {
    const body = await readJson(req);
    return withLock(`drawings:${dir}`, async () => {
      const index = await readIndex(dir);
      if (!index[id]) {
        throw new HttpError(404, "not found");
      }
      if (body.name !== undefined) {
        index[id].name = cleanName(body.name);
      }
      if (body.scene !== undefined) {
        if (!body.scene || typeof body.scene !== "object") {
          throw new HttpError(400, "invalid scene");
        }
        // optimistic concurrency: a device that saves on top of an older
        // version than the server has would silently undo another device's
        // work, so refuse and let it decide
        const rev = index[id].rev ?? 0;
        if (body.baseRev !== undefined && body.baseRev !== rev) {
          return send(res, 409, {
            error: "conflict: changed on another device",
            conflict: true,
            id,
            rev,
            ...index[id],
          });
        }
        const data = JSON.stringify(body.scene);
        await writeFileAtomic(file, data);
        index[id].size = data.length;
        index[id].rev = rev + 1;
      }
      index[id].updatedAt = Date.now();
      await writeIndex(dir, index);
      return send(res, 200, { id, rev: 0, ...index[id] });
    });
  }

  if (req.method === "DELETE") {
    return withLock(`drawings:${dir}`, async () => {
      const index = await readIndex(dir);
      if (!index[id]) {
        throw new HttpError(404, "not found");
      }
      delete index[id];
      await writeIndex(dir, index);
      await fs.rm(file, { force: true });
      return send(res, 200, { ok: true });
    });
  }
  throw new HttpError(405, "method not allowed");
};

// --- router -------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "api") {
      throw new HttpError(404, "not found");
    }
    const [, area, ...rest] = parts;
    switch (area) {
      case "health":
        return send(res, 200, { ok: true });
      case "me":
        return send(res, 200, { user: await getUser(req) });
      case "v2":
        return await handleShareLinks(req, res, rest);
      case "files":
        return await handleFiles(req, res, rest);
      case "scenes":
        return await handleScenes(req, res, rest);
      case "drawings":
        return await handleDrawings(req, res, rest, url.searchParams);
      case "mcp-tokens":
        return await handleMcpTokens(req, res, rest);
      default:
        throw new HttpError(404, "not found");
    }
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof HttpError) {
      return send(res, error.status, {
        error: error.message,
        error_class:
          error.message === "RequestTooLargeError"
            ? "RequestTooLargeError"
            : undefined,
      });
    }
    console.error(error);
    return send(res, 500, { error: "internal error" });
  }
});

await fs.mkdir(DATA_DIR, { recursive: true });
server.listen(PORT, () => {
  console.log(`excalidraw storage listening on :${PORT}, data in ${DATA_DIR}`);
});
