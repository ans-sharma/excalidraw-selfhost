import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { Card } from "@excalidraw/excalidraw/components/Card";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import ConfirmDialog from "@excalidraw/excalidraw/components/ConfirmDialog";
import DialogActionButton from "@excalidraw/excalidraw/components/DialogActionButton";
import { IconButton } from "@excalidraw/excalidraw/components/IconButton";
import {
  LoadIcon,
  pencilIcon,
  save,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";
import { openConfirmModal } from "@excalidraw/excalidraw/components/OverwriteConfirm/OverwriteConfirmState";
import Spinner from "@excalidraw/excalidraw/components/Spinner";
import { Tooltip } from "@excalidraw/excalidraw/components/Tooltip";
import clsx from "clsx";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { restoreElements } from "@excalidraw/excalidraw/data/restore";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { hashElementsVersion } from "@excalidraw/element";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { atom, useAtom, useAtomValue, useSetAtom } from "../app-jotai";
import { collabAPIAtom } from "../collab/Collab";

import "./ServerDrawings.scss";

// Personal drawings stored on the self-hosted server (`/api/drawings`).
// -----------------------------------------------------------------------------

const API = `${(import.meta.env.VITE_APP_STORAGE_API_URL || "/api").replace(
  /\/$/,
  "",
)}/drawings`;

const CURRENT_KEY = "excalidraw-server-drawing";

type DrawingMeta = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  size: number;
  /** bumped by the server on every scene save */
  rev: number;
};

type CurrentDrawing = { id: string; name: string } | null;

export const serverDrawingsDialogAtom = atom<
  { isOpen: false } | { isOpen: true; mode: "open" | "save" }
>({ isOpen: false });

const readCurrent = (): CurrentDrawing => {
  try {
    const raw = localStorage.getItem(CURRENT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeCurrent = (current: CurrentDrawing) => {
  try {
    if (current) {
      localStorage.setItem(CURRENT_KEY, JSON.stringify(current));
    } else {
      localStorage.removeItem(CURRENT_KEY);
    }
  } catch {
    // ignore
  }
};

export const currentDrawingAtom = atom<CurrentDrawing>(readCurrent());

export const request = async <T,>(
  url: string,
  init?: RequestInit,
): Promise<T> => {
  const response = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    let body: any = null;
    try {
      body = await response.json();
      message = body.error || message;
    } catch {
      // not json
    }
    const error: any = new Error(message);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return response.json();
};

const getScene = (api: ExcalidrawImperativeAPI) =>
  JSON.parse(
    serializeAsJSON(
      api.getSceneElements(),
      api.getAppState(),
      api.getFiles(),
      "local",
    ),
  );

// --- auto-save ---------------------------------------------------------------

const AUTOSAVE_DELAY_MS = 2500;
// browsers cap `keepalive` request bodies at 64 KiB
const KEEPALIVE_MAX_BYTES = 60 * 1024;

type SaveStatus = {
  status: "idle" | "pending" | "saving" | "saved" | "error" | "conflict";
  at?: number;
  error?: string;
};

export const saveStatusAtom = atom<SaveStatus>({ status: "idle" });

/**
 * What the server copy of the current drawing looks like: which drawing and
 * version (`rev`) the canvas was last synced with, and the canvas state then.
 */
const lastSaved = {
  id: null as string | null,
  rev: undefined as number | undefined,
  key: null as string | null,
  ids: new Set<string>(),
};

// Survives reloads, so a reopened tab knows which version its canvas is based
// on and whether it still has unsaved changes.
const SYNC_KEY = "excalidraw-server-drawing-sync";

const persistSync = () => {
  try {
    localStorage.setItem(
      SYNC_KEY,
      JSON.stringify({
        id: lastSaved.id,
        rev: lastSaved.rev,
        key: lastSaved.key,
      }),
    );
  } catch {
    // ignore
  }
};

const readSync = (): { id: string; rev?: number; key: string } | null => {
  try {
    return JSON.parse(localStorage.getItem(SYNC_KEY) || "null");
  } catch {
    return null;
  }
};

/** Another device saved a newer version while this one had changes too. */
export const conflictAtom = atom<{
  id: string;
  name: string;
  /** dialog showing; dismissing it keeps auto-save paused */
  open: boolean;
} | null>(null);

// Only visible shapes count: a reload drops deleted ones, which mustn't look
// like an unsaved change.
const sceneKey = (api: ExcalidrawImperativeAPI) =>
  [
    api.getSceneElements().length,
    hashElementsVersion(api.getSceneElements()),
    Object.keys(api.getFiles()).length,
    api.getAppState().viewBackgroundColor,
  ].join(":");

const sceneIds = (api: ExcalidrawImperativeAPI) =>
  new Set(api.getSceneElements().map((element) => element.id));

/** Record the canvas as matching the server copy (after a save or open). */
const markSaved = (
  api: ExcalidrawImperativeAPI,
  saved: { id: string; rev?: number },
  key = sceneKey(api),
  ids = sceneIds(api),
) => {
  lastSaved.id = saved.id;
  lastSaved.rev = saved.rev;
  lastSaved.key = key;
  lastSaved.ids = ids;
  persistSync();
};

/** The version this canvas is based on, for the server's conflict check. */
const baseRevFor = (id: string) =>
  lastSaved.id === id ? lastSaved.rev : undefined;

/** Replace the canvas with a drawing fetched from the server. */
const loadServerScene = async (
  api: ExcalidrawImperativeAPI,
  res: DrawingMeta & { scene: unknown },
) => {
  const blob = new Blob([JSON.stringify(res.scene)], {
    type: "application/json",
  });
  const scene = await loadFromBlob(
    blob,
    api.getAppState(),
    api.getSceneElements(),
  );
  if (scene.files) {
    api.addFiles(Object.values(scene.files));
  }
  api.updateScene({
    // measure text in the browser: drawings made by agents through the MCP
    // server only carry estimated text sizes
    elements: restoreElements(scene.elements, null, {
      refreshDimensions: true,
      repairBindings: true,
    }),
    appState: { ...scene.appState, name: res.name },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  markSaved(api, res);
};

const REMOTE_CHECK_MS = 30_000;

/**
 * Once a drawing has been saved to or opened from the server, keep saving
 * changes to it in the background.
 */
export const useServerAutoSave = (api: ExcalidrawImperativeAPI | null) => {
  const [current, setCurrent] = useAtom(currentDrawingAtom);
  const setStatus = useSetAtom(saveStatusAtom);
  const [conflict, setConflict] = useAtom(conflictAtom);
  const timer = useRef<number | null>(null);
  const inFlight = useRef(false);
  const again = useRef(false);

  useEffect(() => {
    if (!api || !current) {
      setStatus({ status: "idle" });
      return;
    }
    if (conflict) {
      // paused until the user picks a version
      setStatus({ status: "conflict" });
      return;
    }
    if (lastSaved.id !== current.id) {
      // page reload: pick up where this tab left off
      const sync = readSync();
      if (sync?.id === current.id) {
        lastSaved.id = sync.id;
        lastSaved.rev = sync.rev;
        lastSaved.key = sync.key;
        lastSaved.ids = sceneIds(api);
      } else {
        markSaved(api, { id: current.id });
      }
    }

    let disposed = false;

    const detach = () => {
      clearTimer();
      setCurrent(null);
      writeCurrent(null);
      api.setToast({
        message: `"${current.name}" no longer exists on the server. Use "Save to server" to save it again.`,
      });
    };

    const onConflict = () => {
      clearTimer();
      setStatus({ status: "conflict" });
      setConflict({ id: current.id, name: current.name, open: true });
    };

    const isDirty = () =>
      timer.current !== null || sceneKey(api) !== lastSaved.key;

    // Pick up changes saved from another device: load them straight away if
    // this canvas has nothing unsaved, otherwise let the user choose.
    const checkRemote = async () => {
      if (inFlight.current || disposed) {
        return;
      }
      try {
        const meta = await request<DrawingMeta>(`${API}/${current.id}?meta=1`);
        if (disposed || inFlight.current) {
          return;
        }
        if (lastSaved.rev === undefined) {
          // first check for a drawing saved before versions existed
          lastSaved.rev = meta.rev;
          persistSync();
          return;
        }
        if (meta.rev === lastSaved.rev) {
          return;
        }
        if (isDirty()) {
          onConflict();
          return;
        }
        const res = await request<DrawingMeta & { scene: unknown }>(
          `${API}/${current.id}`,
        );
        if (disposed || isDirty()) {
          return;
        }
        await loadServerScene(api, res);
        setStatus({ status: "saved", at: Date.now() });
        api.setToast({
          message: `Updated "${current.name}" with changes from another device`,
        });
      } catch (error: any) {
        if (error.status === 404) {
          detach();
        }
        // offline etc.: try again next time
      }
    };

    const clearTimer = () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };

    const save = async (keepalive = false) => {
      clearTimer();
      if (inFlight.current) {
        again.current = true;
        return;
      }
      // the canvas now belongs to another drawing, or was cleared: saving it
      // here would overwrite this drawing with the wrong content
      if (lastSaved.id !== current.id || api.getSceneElements().length === 0) {
        return;
      }
      const key = sceneKey(api);
      if (key === lastSaved.key) {
        setStatus((prev) =>
          prev.status === "pending"
            ? { status: "saved", at: Date.now() }
            : prev,
        );
        return;
      }
      const ids = sceneIds(api);
      const body = JSON.stringify({
        scene: getScene(api),
        baseRev: baseRevFor(current.id),
      });
      inFlight.current = true;
      setStatus({ status: "saving" });
      try {
        const saved = await request<DrawingMeta>(`${API}/${current.id}`, {
          method: "PUT",
          body,
          keepalive: keepalive && body.length < KEEPALIVE_MAX_BYTES,
        });
        markSaved(api, saved, key, ids);
        setStatus({ status: "saved", at: Date.now() });
      } catch (error: any) {
        if (error.status === 404) {
          detach();
          return;
        }
        if (error.status === 409) {
          onConflict();
          return;
        }
        setStatus({ status: "error", error: error.message });
      } finally {
        inFlight.current = false;
        if (again.current && !disposed) {
          again.current = false;
          schedule();
        }
      }
    };

    const schedule = () => {
      clearTimer();
      timer.current = window.setTimeout(() => save(), AUTOSAVE_DELAY_MS);
    };

    const unsubscribe = api.onChange(() => {
      if (sceneKey(api) === lastSaved.key) {
        return;
      }
      const elements = api.getSceneElements();
      // never auto-save a cleared canvas over a saved drawing
      if (elements.length === 0) {
        clearTimer();
        setStatus({ status: "idle" });
        return;
      }
      // a completely different scene (file opened, link loaded...): stop
      // auto-saving instead of overwriting the server drawing with it
      if (
        lastSaved.ids.size > 0 &&
        !elements.some((element) => lastSaved.ids.has(element.id))
      ) {
        clearTimer();
        setCurrent(null);
        writeCurrent(null);
        api.setToast({
          message: `Stopped auto-saving "${current.name}": the canvas now holds a different drawing.`,
        });
        return;
      }
      setStatus({ status: "pending" });
      schedule();
    });

    const flush = () => {
      if (timer.current !== null) {
        save(true);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        flush();
      } else {
        checkRemote();
      }
    };
    const onFocus = () => checkRemote();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    window.addEventListener("focus", onFocus);
    // after the restored scene has loaded
    const initialCheck = window.setTimeout(checkRemote, 1000);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        checkRemote();
      }
    }, REMOTE_CHECK_MS);

    return () => {
      flush();
      disposed = true;
      unsubscribe();
      window.clearTimeout(initialCheck);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("focus", onFocus);
    };
  }, [api, current, conflict, setCurrent, setStatus, setConflict]);
};

const timeAgo = (ts: number) => {
  const seconds = Math.round((Date.now() - ts) / 1000);
  if (seconds < 10) {
    return "just now";
  }
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes}m ago`
    : new Date(ts).toLocaleTimeString(undefined, { timeStyle: "short" });
};

/** Small footer badge: which server drawing is open and whether it's saved. */
export const ServerSaveStatus = () => {
  const current = useAtomValue(currentDrawingAtom);
  const { status, at, error } = useAtomValue(saveStatusAtom);
  const [conflict, setConflict] = useAtom(conflictAtom);
  const [, tick] = useState(0);

  useEffect(() => {
    const interval = window.setInterval(() => tick((n) => n + 1), 15000);
    return () => window.clearInterval(interval);
  }, []);

  if (!current) {
    return null;
  }

  const label =
    status === "saving"
      ? "Saving…"
      : status === "pending"
      ? "Unsaved changes"
      : status === "error"
      ? "Auto-save failed"
      : status === "conflict"
      ? "Changed on another device"
      : status === "saved" && at
      ? `Saved ${timeAgo(at)}`
      : "Auto-save on";

  const content = (
    <>
      <span className="ServerSaveStatus__dot" />
      <span className="ServerSaveStatus__name">{current.name}</span>
      <span className="ServerSaveStatus__label">{label}</span>
    </>
  );

  if (conflict && !conflict.open) {
    return (
      <button
        type="button"
        className="ServerSaveStatus ServerSaveStatus--conflict"
        title="Choose which version to keep"
        onClick={() => setConflict({ ...conflict, open: true })}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={`ServerSaveStatus ServerSaveStatus--${status}`}
      title={error ? `Auto-save failed: ${error}` : `Auto-saving to server`}
    >
      {content}
    </div>
  );
};

/**
 * Start over on an empty canvas. A server drawing that's open is saved first;
 * a canvas that isn't on the server asks before it's thrown away.
 */
export const useNewDrawing = (api: ExcalidrawImperativeAPI | null) => {
  const [current, setCurrent] = useAtom(currentDrawingAtom);
  const [conflict, setConflict] = useAtom(conflictAtom);

  return useCallback(async () => {
    if (!api) {
      return;
    }
    const hasContent = api.getSceneElements().length > 0;
    if (hasContent && current && !conflict) {
      if (sceneKey(api) !== lastSaved.key) {
        try {
          const saved = await request<DrawingMeta>(`${API}/${current.id}`, {
            method: "PUT",
            body: JSON.stringify({
              scene: getScene(api),
              baseRev: baseRevFor(current.id),
            }),
          });
          markSaved(api, saved);
        } catch (error: any) {
          if (error.status === 409) {
            setConflict({ id: current.id, name: current.name, open: true });
          } else {
            api.setToast({
              message: `Couldn't save "${current.name}": ${error.message}`,
            });
          }
          return;
        }
      }
    } else if (hasContent) {
      const confirmed = await openConfirmModal({
        title: "Start a new drawing?",
        description: (
          <>
            This canvas <strong>isn't saved to the server</strong> and will be
            cleared. Save it first if you want to keep it.
          </>
        ),
        actionLabel: "New drawing",
        color: "warning",
      });
      if (!confirmed) {
        return;
      }
    }
    setConflict(null);
    setCurrent(null);
    writeCurrent(null);
    api.resetScene();
  }, [api, current, conflict, setConflict, setCurrent]);
};

/** Overwrite the currently open server drawing, or ask for a name. */
export const useSaveToServer = (api: ExcalidrawImperativeAPI | null) => {
  const [current, setCurrent] = useAtom(currentDrawingAtom);
  const [, setDialog] = useAtom(serverDrawingsDialogAtom);
  const setConflict = useSetAtom(conflictAtom);

  return useCallback(async () => {
    if (!api) {
      return;
    }
    if (!current) {
      setDialog({ isOpen: true, mode: "save" });
      return;
    }
    if (api.getSceneElements().length === 0) {
      api.setToast({
        message: `The canvas is empty, so "${current.name}" was left unchanged.`,
      });
      return;
    }
    try {
      const saved = await request<DrawingMeta>(`${API}/${current.id}`, {
        method: "PUT",
        body: JSON.stringify({
          scene: getScene(api),
          baseRev: baseRevFor(current.id),
        }),
      });
      markSaved(api, saved);
      api.setToast({ message: `Saved "${current.name}" to server` });
    } catch (error: any) {
      if (error.status === 409) {
        setConflict({ id: current.id, name: current.name, open: true });
        return;
      }
      if (error.status === 404) {
        // drawing was deleted elsewhere; save as new instead
        setCurrent(null);
        writeCurrent(null);
        setDialog({ isOpen: true, mode: "save" });
        return;
      }
      api.setToast({ message: `Save failed: ${error.message}` });
    }
  }, [api, current, setCurrent, setDialog, setConflict]);
};

export const formatDate = (ts: number) =>
  new Date(ts).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const formatSize = (bytes: number) =>
  bytes > 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** What the dialog shows besides the list itself. */
type Overlay =
  | null
  | { kind: "delete"; drawing: DrawingMeta }
  | { kind: "overwrite"; drawing: DrawingMeta }
  | { kind: "rename"; drawing: DrawingMeta; name: string };

export const ServerDrawingsDialog = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  const [dialog, setDialog] = useAtom(serverDrawingsDialogAtom);
  const [current, setCurrent] = useAtom(currentDrawingAtom);
  const collabAPI = useAtomValue(collabAPIAtom);
  const [drawings, setDrawings] = useState<DrawingMeta[] | null>(null);
  const [user, setUser] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [overlay, setOverlay] = useState<Overlay>(null);

  const isOpen = dialog.isOpen;
  const mode = dialog.isOpen ? dialog.mode : "open";

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const res = await request<{ user: string; drawings: DrawingMeta[] }>(API);
      setDrawings(res.drawings);
      setUser(res.user);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setDrawings(null);
      setOverlay(null);
      setName(
        current?.name ||
          excalidrawAPI?.getAppState().name ||
          `Drawing ${new Date().toLocaleDateString()}`,
      );
      refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen || !excalidrawAPI) {
    return null;
  }

  const close = () => setDialog({ isOpen: false });

  const setCurrentDrawing = (next: CurrentDrawing) => {
    setCurrent(next);
    writeCurrent(next);
  };

  const saveAsNew = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Please enter a name");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await request<DrawingMeta>(API, {
        method: "POST",
        body: JSON.stringify({ name: trimmed, scene: getScene(excalidrawAPI) }),
      });
      excalidrawAPI.updateScene({
        appState: { name: saved.name },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      markSaved(excalidrawAPI, saved);
      setCurrentDrawing({ id: saved.id, name: saved.name });
      excalidrawAPI.setToast({ message: `Saved "${saved.name}" to server` });
      close();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const overwrite = async (drawing: DrawingMeta) => {
    setOverlay(null);
    setBusy(true);
    setError(null);
    try {
      // an explicit overwrite: no conflict check
      const saved = await request<DrawingMeta>(`${API}/${drawing.id}`, {
        method: "PUT",
        body: JSON.stringify({ scene: getScene(excalidrawAPI) }),
      });
      markSaved(excalidrawAPI, saved);
      setCurrentDrawing({ id: drawing.id, name: drawing.name });
      excalidrawAPI.setToast({ message: `Saved "${drawing.name}" to server` });
      close();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const open = async (drawing: DrawingMeta) => {
    // In a live share session the canvas mirrors the room: the room merges
    // its own elements back into whatever is loaded (by element id), so the
    // drawing would get mixed with the room's scene and that mix auto-saved
    // to the server drawing. Leave the room before loading.
    if (collabAPI?.isCollaborating()) {
      close();
      const confirmed = await openConfirmModal({
        title: `Open "${drawing.name}"?`,
        description: (
          <>
            You are in a <strong>live share session</strong>. Opening this
            drawing will <strong>end the session</strong> on this device and
            replace the canvas. The shared room keeps its own copy.
          </>
        ),
        actionLabel: "End session and open",
        color: "warning",
      });
      if (!confirmed) {
        return;
      }
      collabAPI.stopCollaboration(false);
      // drop the #room=... link so a reload doesn't rejoin the room
      window.history.pushState(
        {},
        document.title,
        window.location.origin + window.location.pathname,
      );
    } else if (
      // no need to warn when the canvas is already safely saved on the server
      !(!!current && sceneKey(excalidrawAPI) === lastSaved.key) &&
      excalidrawAPI.getSceneElements().length > 0 &&
      current?.id !== drawing.id
    ) {
      // same warning Excalidraw shows before loading a file over the canvas,
      // with its "save to disk" / "export image" escape hatches
      close();
      const confirmed = await openConfirmModal({
        title: `Open "${drawing.name}"?`,
        description: (
          <>
            Opening this drawing will{" "}
            <strong>replace your current canvas</strong>. Save what you have
            first if you want to keep it.
          </>
        ),
        actionLabel: "Open drawing",
        color: "warning",
      });
      if (!confirmed) {
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const res = await request<DrawingMeta & { scene: unknown }>(
        `${API}/${drawing.id}`,
      );
      await loadServerScene(excalidrawAPI, res);
      setCurrentDrawing({ id: res.id, name: res.name });
      close();
    } catch (err: any) {
      excalidrawAPI.setToast({ message: `Couldn't open: ${err.message}` });
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const rename = async (drawing: DrawingMeta, next: string) => {
    const trimmed = next.trim();
    if (!trimmed || trimmed === drawing.name) {
      setOverlay(null);
      return;
    }
    setBusy(true);
    try {
      await request(`${API}/${drawing.id}`, {
        method: "PUT",
        body: JSON.stringify({ name: trimmed }),
      });
      if (current?.id === drawing.id) {
        setCurrentDrawing({ id: drawing.id, name: trimmed });
      }
      setOverlay(null);
      refresh();
    } catch (err: any) {
      setError(err.message);
      setOverlay(null);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (drawing: DrawingMeta) => {
    setOverlay(null);
    try {
      await request(`${API}/${drawing.id}`, { method: "DELETE" });
      if (current?.id === drawing.id) {
        setCurrentDrawing(null);
      }
      refresh();
    } catch (err: any) {
      setError(err.message);
    }
  };

  // --- secondary views: Excalidraw's own confirm dialog / a small form ------

  if (overlay?.kind === "delete" || overlay?.kind === "overwrite") {
    const { drawing } = overlay;
    const isDelete = overlay.kind === "delete";
    return (
      <ConfirmDialog
        title={isDelete ? "Delete drawing" : "Overwrite drawing"}
        confirmText={isDelete ? "Delete" : "Overwrite"}
        onConfirm={() => (isDelete ? remove(drawing) : overwrite(drawing))}
        onCancel={() => setOverlay(null)}
      >
        <p>
          {isDelete ? (
            <>
              <strong>{drawing.name}</strong> will be permanently deleted from
              the server. This can't be undone.
            </>
          ) : (
            <>
              <strong>{drawing.name}</strong> will be replaced with what's on
              your canvas now.
            </>
          )}
        </p>
      </ConfirmDialog>
    );
  }

  if (overlay?.kind === "rename") {
    const { drawing } = overlay;
    return (
      <Dialog
        size="small"
        title="Rename drawing"
        onCloseRequest={() => setOverlay(null)}
      >
        <div className="ServerDrawings">
          <TextField
            label="Name"
            value={overlay.name}
            onChange={(value) => setOverlay({ ...overlay, name: value })}
            fullWidth
            selectOnRender
            onKeyDown={(event) =>
              event.key === "Enter" && rename(drawing, overlay.name)
            }
          />
          <div className="confirm-dialog-buttons">
            <DialogActionButton
              label="Cancel"
              onClick={() => setOverlay(null)}
            />
            <DialogActionButton
              label="Rename"
              actionType="primary"
              isLoading={busy}
              onClick={() => rename(drawing, overlay.name)}
            />
          </div>
        </div>
      </Dialog>
    );
  }

  // --- main view -------------------------------------------------------------

  return (
    <Dialog
      size="regular"
      onCloseRequest={close}
      title={mode === "save" ? "Save to server" : "Open from server"}
    >
      <div className="ServerDrawings">
        {user && (
          <p className="ServerDrawings__user">
            {user === "local"
              ? "Not signed in: these drawings are shared by everyone who can open this site."
              : `Signed in as ${user}`}
          </p>
        )}

        {mode === "save" && (
          <div className="ServerDrawings__saveRow">
            <TextField
              label="Name"
              value={name}
              onChange={setName}
              fullWidth
              selectOnRender
              onKeyDown={(event) => event.key === "Enter" && saveAsNew()}
            />
            <FilledButton
              size="large"
              label="Save as new"
              icon={save}
              status={busy ? "loading" : null}
              onClick={saveAsNew}
            />
          </div>
        )}

        {error && <p className="ServerDrawings__error">{error}</p>}

        {mode === "save" && drawings && drawings.length > 0 && (
          <h4 className="ServerDrawings__heading">
            Or overwrite an existing drawing
          </h4>
        )}

        {drawings === null && !error && (
          <div className="ServerDrawings__loading">
            <Spinner />
          </div>
        )}
        {drawings && drawings.length === 0 && mode === "open" && (
          <p className="ServerDrawings__empty">
            No drawings saved yet. Use “Save to server” from the menu.
          </p>
        )}

        {drawings && drawings.length > 0 && (
          <ul className="ServerDrawings__list">
            {drawings.map((drawing) => (
              <li
                key={drawing.id}
                className={clsx("ServerDrawings__item", {
                  "ServerDrawings__item--active": current?.id === drawing.id,
                })}
              >
                <button
                  type="button"
                  className="ServerDrawings__main"
                  disabled={busy}
                  onClick={() =>
                    mode === "save"
                      ? setOverlay({ kind: "overwrite", drawing })
                      : open(drawing)
                  }
                >
                  <span className="ServerDrawings__icon">{LoadIcon}</span>
                  <span className="ServerDrawings__text">
                    <span className="ServerDrawings__name">{drawing.name}</span>
                    <span className="ServerDrawings__meta">
                      {formatDate(drawing.updatedAt)} ·{" "}
                      {formatSize(drawing.size)}
                      {current?.id === drawing.id ? " · open now" : ""}
                    </span>
                  </span>
                </button>
                <div className="ServerDrawings__actions">
                  <Tooltip label="Rename">
                    <button
                      type="button"
                      className="ServerDrawings__action"
                      aria-label="Rename"
                      onClick={() =>
                        setOverlay({
                          kind: "rename",
                          drawing,
                          name: drawing.name,
                        })
                      }
                    >
                      {pencilIcon}
                    </button>
                  </Tooltip>
                  <Tooltip label="Delete">
                    <button
                      type="button"
                      className="ServerDrawings__action ServerDrawings__action--danger"
                      aria-label="Delete"
                      onClick={() => setOverlay({ kind: "delete", drawing })}
                    >
                      {TrashIcon}
                    </button>
                  </Tooltip>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
};

// --- "Save to..." dialog card -------------------------------------------------

/** Server option next to "Save to disk" in Excalidraw's "Save to..." dialog. */
export const SaveToServerCard = ({
  excalidrawAPI,
  onSave,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  onSave: () => void;
}) => {
  const current = useAtomValue(currentDrawingAtom);
  const label = current ? `Save "${current.name}"` : "Save to server";
  return (
    <Card color="primary">
      <div className="Card-icon">{save}</div>
      <h2>Save to server</h2>
      <div className="Card-details">
        Keep it on your server and open it from any device. It auto-saves after
        the first save.
      </div>
      <IconButton
        className="Card-button"
        type="button"
        title={label}
        aria-label={label}
        showAriaLabel={true}
        onClick={() => {
          excalidrawAPI.updateScene({ appState: { openDialog: null } });
          onSave();
        }}
      />
    </Card>
  );
};

// --- edited on two devices ----------------------------------------------------

/** Lets the user pick a version when two devices changed the same drawing. */
export const ServerConflictDialog = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  const [conflict, setConflict] = useAtom(conflictAtom);
  const setCurrent = useSetAtom(currentDrawingAtom);
  const setStatus = useSetAtom(saveStatusAtom);
  const [busy, setBusy] = useState<null | "load" | "copy" | "overwrite">(null);
  const [error, setError] = useState<string | null>(null);

  if (!conflict?.open || !excalidrawAPI) {
    return null;
  }

  const run = async (
    kind: "load" | "copy" | "overwrite",
    action: () => Promise<void>,
  ) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
      setStatus({ status: "saved", at: Date.now() });
      setConflict(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const loadLatest = () =>
    run("load", async () => {
      const res = await request<DrawingMeta & { scene: unknown }>(
        `${API}/${conflict.id}`,
      );
      await loadServerScene(excalidrawAPI, res);
      excalidrawAPI.setToast({ message: `Loaded the latest "${res.name}"` });
    });

  const saveCopy = () =>
    run("copy", async () => {
      const saved = await request<DrawingMeta>(API, {
        method: "POST",
        body: JSON.stringify({
          name: `${conflict.name} (copy)`,
          scene: getScene(excalidrawAPI),
        }),
      });
      excalidrawAPI.updateScene({
        appState: { name: saved.name },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      markSaved(excalidrawAPI, saved);
      const next = { id: saved.id, name: saved.name };
      setCurrent(next);
      writeCurrent(next);
      excalidrawAPI.setToast({
        message: `Saved your version as "${saved.name}"`,
      });
    });

  const overwrite = () =>
    run("overwrite", async () => {
      const saved = await request<DrawingMeta>(`${API}/${conflict.id}`, {
        method: "PUT",
        body: JSON.stringify({ scene: getScene(excalidrawAPI) }),
      });
      markSaved(excalidrawAPI, saved);
      excalidrawAPI.setToast({
        message: `Saved your version of "${saved.name}"`,
      });
    });

  return (
    <Dialog
      size={640}
      title="Changed on another device"
      onCloseRequest={() => {
        // auto-save stays paused; the footer badge reopens this
        if (!busy) {
          setConflict({ ...conflict, open: false });
        }
      }}
      className="ServerDrawings ServerDrawings--conflict"
    >
      <p>
        <strong>{conflict.name}</strong> was saved from another device while
        this one also had changes. Auto-save is paused until you pick which
        version to keep.
      </p>
      {error && <p className="ServerDrawings__error">{error}</p>}
      <div className="confirm-dialog-buttons">
        <DialogActionButton
          label="Overwrite with mine"
          actionType="danger"
          isLoading={busy === "overwrite"}
          disabled={!!busy}
          onClick={overwrite}
        />
        <DialogActionButton
          label="Keep mine as a copy"
          isLoading={busy === "copy"}
          disabled={!!busy}
          onClick={saveCopy}
        />
        <DialogActionButton
          label="Load latest"
          actionType="primary"
          isLoading={busy === "load"}
          disabled={!!busy}
          onClick={loadLatest}
        />
      </div>
    </Dialog>
  );
};
