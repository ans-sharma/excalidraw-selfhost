// MCP server for self-hosted Excalidraw: lets AI agents (Claude and others)
// list, read, create and edit your drawings through the storage server.
//
// Optional: runs only when the "mcp" Compose profile is on. Every request
// needs `Authorization: Bearer <token>`, with a personal token the user
// created in the app (☰ → AI agents (MCP)). The storage server decides whose
// drawings the token opens, so an agent only ever sees its user's drawings.

import http from "node:http";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

import {
  COLORS,
  ELEMENT_TYPES,
  addElements,
  deleteElements,
  emptyScene,
  summarize,
  updateElements,
} from "./scene.mjs";

const PORT = Number(process.env.PORT || 8790);
const STORAGE_URL = (process.env.STORAGE_URL || "http://storage:8787").replace(
  /\/$/,
  "",
);
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/$/, "");
const MAX_BODY = 5 * 1024 * 1024;

// --- storage client -------------------------------------------------------------

class StorageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Storage calls made with one user's token. */
const storageClient = (token) => {
  const storage = async (path, init = {}) => {
    const res = await fetch(`${STORAGE_URL}/api/drawings${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        // the storage server maps the token to its user
        "x-mcp-token": token,
        ...init.headers,
      },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new StorageError(
        res.status,
        body.error || `storage: ${res.status}`,
      );
    }
    return body;
  };

  /**
   * Read-modify-write with the storage server's version check, retried when
   * someone (you, in the app) saved in between, so neither side loses work.
   */
  const editDrawing = async (id, change) => {
    for (let attempt = 0; ; attempt++) {
      const drawing = await storage(`/${encodeURIComponent(id)}`);
      const scene = drawing.scene ?? emptyScene();
      const result = change(scene.elements ?? []);
      try {
        const saved = await storage(`/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: JSON.stringify({
            scene: { ...scene, elements: result.elements },
            baseRev: drawing.rev ?? 0,
          }),
        });
        return { drawing: saved, ...result };
      } catch (error) {
        if (error.status !== 409 || attempt >= 4) {
          throw error;
        }
      }
    }
  };

  return { storage, editDrawing };
};

/** The user a token belongs to, or null if it's unknown or revoked. */
const userForToken = async (token) => {
  const res = await fetch(`${STORAGE_URL}/api/me`, {
    headers: { "x-mcp-token": token },
  });
  if (res.status === 401) {
    return null;
  }
  if (!res.ok) {
    throw new StorageError(502, `storage: ${res.status}`);
  }
  return (await res.json()).user;
};

// --- tool helpers ---------------------------------------------------------------

const ok = (data) => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});

const fail = (error) => ({
  isError: true,
  content: [
    {
      type: "text",
      text:
        error.status === 404
          ? "Drawing not found. Use list_drawings to see the available ids."
          : error.message,
    },
  ],
});

const safely =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      return fail(error);
    }
  };

const openHint = (name) =>
  `Open it in the app${
    PUBLIC_URL ? ` (${PUBLIC_URL})` : ""
  } with ☰ menu → Open from server… → "${name}". If it's already open there, the changes appear within about 30 seconds.`;

const color = z
  .string()
  .describe(
    `Hex color (#1971c2), "transparent", or a name: ${Object.keys(COLORS).join(
      ", ",
    )}`,
  );

const drawingId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/)
  .describe("Drawing id from list_drawings");

const elementSpec = z
  .object({
    type: z.enum(ELEMENT_TYPES),
    id: z
      .string()
      .optional()
      .describe(
        "Your own id for this element, so arrows and later edits can refer to it (letters, digits, - and _)",
      ),
    label: z
      .string()
      .optional()
      .describe("Text inside a shape, on an arrow, or a frame's title"),
    text: z.string().optional().describe('The text of a "text" element'),
    x: z
      .number()
      .optional()
      .describe("Left edge. Omit x and y to place shapes automatically"),
    y: z.number().optional().describe("Top edge"),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    from: z
      .string()
      .optional()
      .describe("Arrow/line: id of the element it starts at"),
    to: z
      .string()
      .optional()
      .describe("Arrow/line: id of the element it points to"),
    points: z
      .array(z.tuple([z.number(), z.number()]))
      .optional()
      .describe("Arrow/line without from/to: points relative to x, y"),
    children: z
      .array(z.string())
      .optional()
      .describe(
        "Frame: ids of the elements it contains; it's sized around them",
      ),
    strokeColor: color.optional(),
    backgroundColor: color.optional(),
    fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(),
    strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
    strokeWidth: z.number().min(1).max(8).optional(),
    fontSize: z.number().min(8).max(120).optional(),
    rounded: z
      .boolean()
      .optional()
      .describe("Rectangle: rounded corners (default true)"),
    startArrowhead: z
      .enum(["arrow", "triangle", "dot", "bar"])
      .nullable()
      .optional(),
    endArrowhead: z
      .enum(["arrow", "triangle", "dot", "bar"])
      .nullable()
      .optional()
      .describe('Arrow: default "arrow"; null for none'),
  })
  .describe("One element of the drawing");

const INSTRUCTIONS = `Draw and edit diagrams in the user's self-hosted Excalidraw.

- Describe elements simply: shapes (rectangle, ellipse, diamond) with a "label", "text" elements, and "arrow"/"line" elements that connect shapes with "from"/"to" ids. Give shapes your own short ids (e.g. "api", "db") so arrows and later edits can refer to them.
- Leave out x/y and shapes are laid out automatically, following the arrows (layout "right" or "down"). Give x/y (pixels, y grows downwards) for precise placement; typical shapes are 160-220 wide and 80-100 tall with 100+ px between them.
- Use colors sparingly, by name (blue, green, red, yellow, violet...) — strokeColor for outlines and text, backgroundColor for fills.
- Before editing an existing drawing, call get_drawing to see its element ids. Edits are merged safely with changes the user makes at the same time.
- Group related shapes in a "frame" with "children".`;

// --- tools -------------------------------------------------------------------

const createServer = ({ storage, editDrawing }) => {
  const server = new McpServer(
    { name: "excalidraw-selfhost", version: "1.0.0" },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "list_drawings",
    {
      title: "List drawings",
      description: "Lists the user's saved drawings, newest first.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    safely(async () => {
      const { drawings } = await storage("");
      return ok(
        drawings.map((d) => ({
          id: d.id,
          name: d.name,
          updated: new Date(d.updatedAt).toISOString(),
          sizeKB: Math.max(1, Math.round(d.size / 1024)),
        })),
      );
    }),
  );

  server.registerTool(
    "get_drawing",
    {
      title: "Read a drawing",
      description:
        "Returns a drawing's elements in a compact form: ids, types, positions, sizes, labels, and which shapes arrows connect.",
      inputSchema: { id: drawingId },
      annotations: { readOnlyHint: true },
    },
    safely(async ({ id }) => {
      const drawing = await storage(`/${encodeURIComponent(id)}`);
      return ok({
        id: drawing.id,
        name: drawing.name,
        elements: summarize(drawing.scene?.elements ?? []),
      });
    }),
  );

  server.registerTool(
    "create_drawing",
    {
      title: "Create a drawing",
      description:
        "Creates a new drawing from a list of elements and saves it to the user's drawings.",
      inputSchema: {
        name: z.string().min(1).max(200),
        elements: z.array(elementSpec).max(500),
        layout: z
          .enum(["right", "down"])
          .optional()
          .describe(
            "Direction of automatic layout for shapes without x/y (default right)",
          ),
      },
    },
    safely(async ({ name, elements, layout }) => {
      const built = addElements([], elements, { direction: layout });
      const saved = await storage("", {
        method: "POST",
        body: JSON.stringify({
          name,
          scene: { ...emptyScene(), elements: built.elements },
        }),
      });
      return ok({
        id: saved.id,
        name: saved.name,
        created: built.created,
        elements: summarize(built.elements),
        hint: openHint(saved.name),
      });
    }),
  );

  server.registerTool(
    "add_elements",
    {
      title: "Add to a drawing",
      description:
        "Adds elements to an existing drawing. Arrows can connect new and existing elements by id.",
      inputSchema: {
        id: drawingId,
        elements: z.array(elementSpec).min(1).max(500),
        layout: z.enum(["right", "down"]).optional(),
      },
    },
    safely(async ({ id, elements, layout }) => {
      const result = await editDrawing(id, (current) =>
        addElements(current, elements, { direction: layout }),
      );
      return ok({
        created: result.created,
        elements: summarize(result.elements),
        hint: openHint(result.drawing.name),
      });
    }),
  );

  server.registerTool(
    "update_elements",
    {
      title: "Change elements",
      description:
        "Changes existing elements by id: move (x, y), resize, relabel, recolor. Arrows attached to moved shapes follow them.",
      inputSchema: {
        id: drawingId,
        updates: z
          .array(
            z.object({
              id: z.string().describe("Element id from get_drawing"),
              x: z.number().optional(),
              y: z.number().optional(),
              width: z.number().positive().optional(),
              height: z.number().positive().optional(),
              label: z.string().optional().describe('New label; "" removes it'),
              text: z
                .string()
                .optional()
                .describe("New text of a text element"),
              name: z.string().optional().describe("New frame title"),
              strokeColor: color.optional(),
              backgroundColor: color.optional(),
              fillStyle: z
                .enum(["solid", "hachure", "cross-hatch", "zigzag"])
                .optional(),
              strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
              strokeWidth: z.number().min(1).max(8).optional(),
            }),
          )
          .min(1)
          .max(500),
      },
    },
    safely(async ({ id, updates }) => {
      const result = await editDrawing(id, (current) => ({
        elements: updateElements(current, updates),
      }));
      return ok({
        updated: updates.map((u) => u.id),
        elements: summarize(result.elements),
        hint: openHint(result.drawing.name),
      });
    }),
  );

  server.registerTool(
    "delete_elements",
    {
      title: "Delete elements",
      description:
        "Deletes elements by id, together with their labels and any arrows attached to them.",
      inputSchema: {
        id: drawingId,
        ids: z.array(z.string()).min(1).max(500),
      },
      annotations: { destructiveHint: true },
    },
    safely(async ({ id, ids }) => {
      const result = await editDrawing(id, (current) =>
        deleteElements(current, ids),
      );
      return ok({
        removed: result.removed,
        elements: summarize(result.elements),
      });
    }),
  );

  server.registerTool(
    "rename_drawing",
    {
      title: "Rename a drawing",
      description: "Changes a drawing's name.",
      inputSchema: {
        id: drawingId,
        name: z.string().min(1).max(200),
      },
    },
    safely(async ({ id, name }) => {
      const saved = await storage(`/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ name }),
      });
      return ok({ id: saved.id, name: saved.name });
    }),
  );

  return server;
};

// --- http --------------------------------------------------------------------

const bearerToken = (req) =>
  /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization || "")?.[1] ?? null;

const sendJson = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("request too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined);
      } catch {
        reject(Object.assign(new Error("invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });

const httpServer = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");

  if (pathname === "/health") {
    return sendJson(res, 200, { ok: true });
  }
  if (pathname !== "/mcp") {
    return sendJson(res, 404, { error: "not found" });
  }
  const token = bearerToken(req);
  let user = null;
  try {
    user = token && (await userForToken(token));
  } catch (error) {
    console.error(error);
    return sendJson(res, 502, { error: "storage server unavailable" });
  }
  if (!user) {
    return sendJson(
      res,
      401,
      {
        error:
          "Missing, wrong or revoked token. Create one in the app: ☰ menu → AI agents (MCP).",
      },
      { "www-authenticate": 'Bearer realm="excalidraw-mcp"' },
    );
  }
  if (req.method !== "POST") {
    // stateless server: no server-to-client stream, no sessions to delete
    return sendJson(
      res,
      405,
      { error: "method not allowed" },
      { allow: "POST" },
    );
  }

  try {
    const body = await readBody(req);
    const server = createServer(storageClient(token));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      sendJson(res, error.status || 500, { error: error.message });
    }
  }
});

httpServer.listen(PORT, () => {
  console.log(
    `excalidraw MCP listening on :${PORT}/mcp, storage ${STORAGE_URL}`,
  );
});
