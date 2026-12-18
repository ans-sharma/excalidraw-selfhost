import { vi } from "vitest";

import type { FileId } from "@excalidraw/element/types";

import { saveFilesToFirebase } from "../data/firebase";

// `data/firebase.ts` now talks to the self-hosted storage server
// (`selfhost/storage`) instead of Firebase.

describe("saveFilesToFirebase (self-hosted storage)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uploads each file to /api/files/<prefix>/<id>", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await saveFilesToFirebase({
      prefix: "/files/shareLinks/abc",
      files: [{ id: "file1" as FileId, buffer: new Uint8Array([1]) }],
    });

    expect(result).toEqual({ savedFiles: ["file1"], erroredFiles: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/files/shareLinks/abc/file1",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("reports files the server rejects as errored", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );

    const result = await saveFilesToFirebase({
      prefix: "files/rooms/room1",
      files: [{ id: "file2" as FileId, buffer: new Uint8Array([1]) }],
    });

    expect(result).toEqual({ savedFiles: [], erroredFiles: ["file2"] });
  });
});
