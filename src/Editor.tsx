// One open PDF: its toolbar, pages (original | edited), inspector and history.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { engineFor } from "./engine/client.ts";
import type { PageInfo, Rect, RGB, SourceItem } from "./engine/types.ts";
import { addDocumentFonts, getFont, useFontsVersion } from "./editor/fonts.ts";
import { useHistory } from "./editor/history.ts";
import {
  applyStyle,
  buildPageEdits,
  fromSource,
  HIGHLIGHT_COLORS,
  isChanged,
  moveObj,
  newId,
  objBounds,
  styleOf,
  type ImageObj,
  type Obj,
  type RegionObj,
  type TextObj,
  type TextStyle,
} from "./editor/model.ts";
import { Icon } from "./ui/icons.tsx";
import { Inspector } from "./ui/Inspector.tsx";
import { PageRow, type EditorCtx, type TextSel, type Tool, type ViewMode } from "./ui/PageRow.tsx";
import { styleRange } from "./editor/rich.ts";

export interface ClipItem {
  obj: Obj;
  fromDoc: string;
}
export interface Clip {
  items: ClipItem[];
  /** Text also put on the system clipboard, to recognise our own copy when pasting. */
  marker: string | null;
  label: string;
}
export interface Brush {
  on: boolean;
  style: TextStyle | null;
}

export interface Shared {
  clipboard: Clip | null;
  setClipboard(c: Clip): void;
  brush: Brush;
  setBrush(b: Brush): void;
  lastStyle: TextStyle | null;
  setLastStyle(s: TextStyle): void;
  onChanges(docId: string, count: number): void;
  onError(msg: string | null): void;
  onToast(msg: string): void;
}

export interface EditorHandle {
  addImage(file: File): void;
}

interface Props {
  docId: string;
  title: string;
  file: File;
  active: boolean;
  shared: Shared;
  handle: (h: EditorHandle | null) => void;
}

const ZOOMS = [0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4];

export async function readImageFile(file: File) {
  const url = URL.createObjectURL(file);
  const size = await new Promise<{ w: number; h: number }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error("الصورة دي مش مدعومة"));
    img.src = url;
  });
  // MuPDF reads PNG/JPEG directly; convert anything else (WebP, GIF, BMP) to PNG.
  if (!/^image\/(png|jpeg)$/.test(file.type)) {
    const c = new OffscreenCanvas(size.w, size.h);
    c.getContext("2d")!.drawImage(await createImageBitmap(file), 0, 0);
    const blob = await c.convertToBlob({ type: "image/png" });
    return { data: new Uint8Array(await blob.arrayBuffer()), url, ...size };
  }
  return { data: new Uint8Array(await file.arrayBuffer()), url, ...size };
}

export default function Editor({ docId, title, file, active, shared, handle }: Props) {
  const engine = useMemo(() => engineFor(docId), [docId]);
  const [pages, setPages] = useState<PageInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>("جاري فتح الملف…");
  const [sources, setSources] = useState<Record<number, SourceItem[]>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  // The selected part of a text (from the on-page editor); the side panel styles just that part.
  const [textSel, setTextSel] = useState<TextSel | null>(null);
  const textSelRef = useRef(textSel);
  textSelRef.current = textSel;
  const [tool, setTool] = useState<Tool>("select");
  const [hlColor, setHlColor] = useState<RGB>(HIGHLIGHT_COLORS[0]);
  const hlColorRef = useRef(hlColor);
  hlColorRef.current = hlColor;
  const [view, setView] = useState<ViewMode>("split");
  const [zoom, setZoom] = useState(1);
  const [activePage, setActivePage] = useState(0);
  const [images, setImages] = useState<Record<string, { data: Uint8Array; url: string }>>({});
  const fontsVersion = useFontsVersion();
  const history = useHistory();
  const { objects } = history;
  const scrollRef = useRef<HTMLDivElement>(null);
  const addImageRef = useRef<HTMLInputElement>(null);
  const requested = useRef(new Set<number>());
  const imageRequests = useRef(new Map<string, Promise<Uint8Array>>());
  const clipEventSeen = useRef(false);
  const sharedRef = useRef(shared);
  sharedRef.current = shared;

  const sourceMap = useMemo(() => {
    const m = new Map<string, SourceItem>();
    for (const list of Object.values(sources)) for (const s of list) m.set(s.id, s);
    return m;
  }, [sources]);
  const sourceMapRef = useRef(sourceMap);
  sourceMapRef.current = sourceMap;

  const changedCount = objects.filter((o) => isChanged(o, sourceMap)).length;
  useEffect(() => sharedRef.current.onChanges(docId, changedCount), [docId, changedCount]);

  // The brush is shared by all tabs; it acts as this editor's tool while on.
  const effectiveTool: Tool = shared.brush.on ? "brush" : tool;

  /* ---------------- opening ---------------- */

  const fitZoom = useCallback((list: PageInfo[], mode: ViewMode) => {
    const el = scrollRef.current;
    const avail = (el?.clientWidth || window.innerWidth - 560) - 72;
    const maxW = Math.max(...list.map((p) => p.width));
    const panes = mode === "split" ? 2 : 1;
    return Math.max(0.3, Math.min(2.5, (avail - (panes - 1) * 28) / panes / maxW));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const list = await engine.open(bytes);
        // Fonts first: text taken from the page keeps its own font.
        await addDocumentFonts(title, await engine.fonts());
        if (cancelled) return;
        setPages(list);
        setZoom(fitZoom(list, "split"));
      } catch (e) {
        sharedRef.current.onError(`${title}: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (!cancelled) setBusy(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [engine, file, title, fitZoom]);

  /* ---------------- images ---------------- */

  const imagesRef = useRef(images);
  imagesRef.current = images;

  const loadImageData = useCallback(
    (o: ImageObj): Promise<Uint8Array> => {
      if (o.data) return Promise.resolve(o.data);
      const key = o.sourceId ?? o.id;
      const cached = imagesRef.current[key];
      if (cached) return Promise.resolve(cached.data);
      let p = imageRequests.current.get(key);
      if (!p) {
        const s = sourceMapRef.current.get(key);
        if (!s || s.kind !== "image") return Promise.reject(new Error("Image source missing"));
        p = engine.image(s.page, s.imageIndex).then((data) => {
          const url = URL.createObjectURL(new Blob([data.slice() as BlobPart], { type: "image/png" }));
          setImages((m) => ({ ...m, [key]: { data, url } }));
          return data;
        });
        imageRequests.current.set(key, p);
      }
      return p;
    },
    [engine],
  );

  /* ---------------- object helpers ---------------- */

  const objOf = useCallback(
    (id: string | null): Obj | null => {
      if (!id) return null;
      const o = objects.find((x) => x.id === id);
      if (o) return o;
      const s = sourceMap.get(id);
      return s ? fromSource(s) : null;
    },
    [objects, sourceMap],
  );

  const putObj = useCallback(
    (o: Obj, record = true) => {
      history.update((objs) => {
        const i = objs.findIndex((x) => x.id === o.id);
        if (i < 0) return [...objs, o];
        const next = objs.slice();
        next[i] = o;
        return next;
      }, record);
    },
    [history],
  );

  const deleteObj = useCallback(
    (o: Obj) => {
      if ((o.kind === "text" || o.kind === "image") && o.sourceId) putObj({ ...o, deleted: true } as Obj);
      else history.update((objs) => objs.filter((x) => x.id !== o.id));
      setSelectedId(null);
      setEditingId(null);
    },
    [history, putObj],
  );

  const revert = useCallback(
    (id: string) => {
      history.update((objs) => objs.filter((x) => x.id !== id));
      if (selectedId === id && !sourceMap.has(id)) setSelectedId(null);
    },
    [history, selectedId, sourceMap],
  );

  const select = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      if (id === null) setEditingId(null);
      if (id !== textSelRef.current?.id) setTextSel(null);
      const o = id ? objOf(id) : null;
      if (o?.kind === "text") sharedRef.current.setLastStyle(styleOf(o));
    },
    [objOf],
  );

  /* ---------------- brush ---------------- */

  const brushClick = useCallback(
    (id: string) => {
      const o = objOf(id);
      if (o?.kind !== "text") return;
      const b = sharedRef.current.brush;
      if (!b.style) {
        sharedRef.current.setBrush({ on: true, style: styleOf(o) });
        sharedRef.current.onToast("تم أخذ التنسيق — اضغط على أي نص لتطبيقه");
        return;
      }
      // A selected part of this text gets the style; otherwise the whole text.
      const ts = textSelRef.current;
      putObj(ts && ts.id === o.id && ts.end > ts.start ? styleRange(o, ts.start, ts.end, b.style) : applyStyle(o, b.style));
      setSelectedId(o.id);
    },
    [objOf, putObj],
  );

  /* ---------------- copy / paste ---------------- */

  const regionUrl = useCallback(
    async (page: number, rect: Rect) => {
      const png = await engine.region(page, rect, 3);
      return URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
    },
    [engine],
  );

  /** A copy of an object that stands on its own (no link to the original page). */
  const detach = useCallback(
    async (o: Obj): Promise<Obj> => {
      if (o.kind === "text") {
        const t: TextObj = { ...o, deleted: false };
        delete t.sourceId;
        return t;
      }
      if (o.kind === "image") {
        const data = o.data ?? (await loadImageData(o));
        const url = o.url ?? URL.createObjectURL(new Blob([data.slice() as BlobPart], { type: "image/png" }));
        const i: ImageObj = { ...o, data, url, version: Math.max(1, o.version), deleted: false };
        delete i.sourceId;
        return i;
      }
      return { ...o };
    },
    [loadImageData],
  );

  const setClip = useCallback((items: ClipItem[], label: string, marker: string) => {
    let m: string | null = marker;
    navigator.clipboard?.writeText(marker).catch(() => {
      m = null;
    });
    sharedRef.current.setClipboard({ items, label, marker: m });
    sharedRef.current.onToast(`تم نسخ ${label} — الصقه بـ Ctrl+V في أي ملف`);
  }, []);

  const copySelected = useCallback(async () => {
    const o = objOf(selectedId);
    if (!o || ("deleted" in o && o.deleted)) return false;
    const obj = await detach(o);
    const label = o.kind === "text" ? `«${o.text.slice(0, 30)}»` : o.kind === "image" ? "الصورة" : o.kind === "region" ? "المنطقة" : "العنصر";
    setClip([{ obj, fromDoc: docId }], label, o.kind === "text" ? o.text : `[PDF editor: ${label}]`);
    return true;
  }, [selectedId, objOf, detach, docId, setClip]);

  const copyArea = useCallback(
    async (page: number, rect: Rect) => {
      const url = await regionUrl(page, rect);
      const obj: RegionObj = {
        kind: "region",
        id: newId("region"),
        page,
        rect,
        src: { docId, docTitle: title, page, rect },
        url,
        opacity: 1,
      };
      setClip([{ obj, fromDoc: docId }], "المنطقة", `[PDF editor: area ${Date.now()}]`);
    },
    [docId, title, regionUrl, setClip],
  );

  const pasteInternal = useCallback(() => {
    const clip = sharedRef.current.clipboard;
    if (!clip || !pages) return;
    const page = pages[activePage] ?? pages[0];
    const pasted = clip.items.map((it) => {
      let o = { ...it.obj, id: newId(it.obj.kind), page: page.index } as Obj;
      const b = objBounds(o);
      // Same page of the same file: offset so the copy is visible; elsewhere keep the spot.
      const samePlace = it.fromDoc === docId && it.obj.page === page.index;
      let dx = samePlace ? 12 : 0;
      let dy = samePlace ? 12 : 0;
      // Keep it on the page (pages of other files can be smaller).
      if (b[2] + dx > page.width) dx = page.width - b[2] - 6;
      if (b[3] + dy > page.height) dy = page.height - b[3] - 6;
      if (b[0] + dx < 0) dx = 6 - b[0];
      if (b[1] + dy < 0) dy = 6 - b[1];
      o = moveObj(o, dx, dy);
      return o;
    });
    history.update((objs) => [...objs, ...pasted]);
    setSelectedId(pasted[0]?.id ?? null);
    setTool("select");
  }, [pages, activePage, docId, history]);

  const newTextAt = useCallback(
    (page: number, x: number, y: number, text: string): TextObj => {
      const st = sharedRef.current.brush.style ?? sharedRef.current.lastStyle;
      const size = st?.size ?? 14;
      return {
        kind: "text",
        id: newId("text"),
        page,
        x,
        baseline: y + size * 0.8,
        anchor: "left",
        text,
        size,
        color: st?.color ?? [0, 0, 0],
        font: st?.font,
        family: st?.family ?? "sans",
        bold: st?.bold ?? false,
        italic: st?.italic ?? false,
        opacity: 1,
        lineHeight: 1.2,
      };
    },
    [],
  );

  /* ---------------- adding and replacing images ---------------- */

  const replaceImage = useCallback(
    async (o: Obj, f: File) => {
      if (o.kind !== "image") return;
      try {
        const img = await readImageFile(f);
        const w = o.rect[2] - o.rect[0];
        const h = (w * img.h) / img.w;
        const cy = (o.rect[1] + o.rect[3]) / 2;
        putObj({ ...o, data: img.data, url: img.url, version: o.version + 1, rect: [o.rect[0], cy - h / 2, o.rect[2], cy + h / 2], deleted: false });
      } catch (e) {
        sharedRef.current.onError(e instanceof Error ? e.message : String(e));
      }
    },
    [putObj],
  );

  const addImage = useCallback(
    async (f: File) => {
      if (!pages) return;
      try {
        const img = await readImageFile(f);
        const page = pages[activePage] ?? pages[0];
        const w = Math.min(page.width * 0.4, img.w);
        const h = (w * img.h) / img.w;
        const x = (page.width - w) / 2;
        const y = Math.max(20, (page.height - h) / 3);
        const o: ImageObj = { kind: "image", id: newId("image"), page: page.index, rect: [x, y, x + w, y + h], data: img.data, url: img.url, version: 1, opacity: 1 };
        history.update((objs) => [...objs, o]);
        setSelectedId(o.id);
        setTool("select");
      } catch (e) {
        sharedRef.current.onError(e instanceof Error ? e.message : String(e));
      }
    },
    [activePage, pages, history],
  );

  useEffect(() => {
    if (!active) return;
    handle({ addImage });
    return () => handle(null);
  }, [active, addImage, handle]);

  /* ---------------- editor context for pages ---------------- */

  const ctx: EditorCtx = useMemo(
    () => ({
      engine,
      select,
      setHover: setHoverId,
      startEditing: (id) => {
        setSelectedId(id);
        setEditingId(id);
      },
      stopEditing: () => setEditingId(null),
      highlightColor: () => hlColorRef.current,
      setTool: (t) => {
        if (t !== "brush") sharedRef.current.setBrush({ ...sharedRef.current.brush, on: false });
        setTool(t);
      },
      setActivePage,
      requestSources: (page) => {
        if (requested.current.has(page)) return;
        requested.current.add(page);
        engine
          .extract(page)
          .then((items) => setSources((s) => ({ ...s, [page]: items })))
          .catch((e) => console.error(e));
      },
      update: history.update,
      checkpoint: history.checkpoint,
      getObjects: history.getObjects,
      imageSrc: (o) => o.url ?? imagesRef.current[o.sourceId ?? o.id]?.url ?? null,
      ensureImage: (o) => {
        loadImageData(o).catch(() => {});
      },
      brushClick,
      copyArea,
      newText: newTextAt,
      setTextSel,
    }),
    // history functions are stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engine, loadImageData, select, brushClick, copyArea, newTextAt],
  );

  /* ---------------- export ---------------- */

  const download = useCallback(async () => {
    if (!pages) return;
    setBusy("جاري تجهيز الملف المعدّل…");
    sharedRef.current.onError(null);
    try {
      const changedPages = [...new Set(objects.filter((o) => isChanged(o, sourceMap)).map((o) => o.page))].sort((a, b) => a - b);
      const edits = [];
      for (const page of changedPages) edits.push(await buildPageEdits(page, objects, sourceMap, loadImageData));
      const bytes = await engine.export(edits);
      const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = title.replace(/\.pdf$/i, "") + "-معدل.pdf";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      sharedRef.current.onError("حصلت مشكلة أثناء الحفظ: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  }, [pages, objects, sourceMap, loadImageData, engine, title]);

  /* ---------------- keyboard and clipboard ---------------- */

  useEffect(() => {
    if (!active) return;
    const inField = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
    const onKey = (e: KeyboardEvent) => {
      if (inField(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z" && !e.shiftKey) {
        e.preventDefault();
        history.undo();
      } else if (mod && (key === "y" || (key === "z" && e.shiftKey))) {
        e.preventDefault();
        history.redo();
      } else if (mod && key === "s") {
        e.preventDefault();
        download();
      } else if (mod && key === "d" && selectedId) {
        e.preventDefault();
        const o = objOf(selectedId);
        if (o) detach(o).then((c) => {
          const copy = moveObj({ ...c, id: newId(c.kind) } as Obj, 12, 12);
          history.update((objs) => [...objs, copy]);
          setSelectedId(copy.id);
        });
      } else if (mod && (key === "c" || key === "v") && !e.shiftKey && !e.altKey) {
        // The browser normally follows with a copy/paste event, which does the work
        // (it can read pasted images and text). When it doesn't, act here.
        clipEventSeen.current = false;
        const action = key === "c" ? copySelected : pasteInternal;
        setTimeout(() => {
          if (!clipEventSeen.current) action();
        }, 60);
      } else if (e.key === "Escape") {
        setSelectedId(null);
        setTextSel(null);
        setTool("select");
        sharedRef.current.setBrush({ on: false, style: null });
      } else if (!selectedId || mod) {
        return;
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const o = objOf(selectedId);
        if (o) {
          e.preventDefault();
          deleteObj(o);
        }
      } else if (e.key === "Enter" || e.key === "F2") {
        const o = objOf(selectedId);
        if (o?.kind === "text") {
          e.preventDefault();
          setEditingId(o.id);
        }
      } else if (e.key.startsWith("Arrow")) {
        const o = objOf(selectedId);
        if (!o) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        putObj(moveObj(o, dx, dy));
      }
    };
    const onCopy = (e: ClipboardEvent) => {
      clipEventSeen.current = true;
      if (inField(e.target) || !selectedId) return;
      const o = objOf(selectedId);
      if (!o) return;
      e.preventDefault();
      // The browser only lets us write the system clipboard during the event.
      const marker = o.kind === "text" ? o.text : `[PDF editor: ${o.kind} ${Date.now()}]`;
      e.clipboardData?.setData("text/plain", marker);
      detach(o).then((obj) => {
        const label = o.kind === "text" ? `«${o.text.slice(0, 30)}»` : o.kind === "image" ? "الصورة" : o.kind === "region" ? "المنطقة" : "العنصر";
        sharedRef.current.setClipboard({ items: [{ obj, fromDoc: docId }], label, marker });
        sharedRef.current.onToast(`تم نسخ ${label} — الصقه بـ Ctrl+V في أي ملف`);
      });
    };
    const onPaste = (e: ClipboardEvent) => {
      clipEventSeen.current = true;
      if (inField(e.target) || !pages) return;
      const dt = e.clipboardData;
      const image = dt && [...dt.files].find((f) => f.type.startsWith("image/"));
      const text = dt?.getData("text/plain") ?? "";
      const clip = sharedRef.current.clipboard;
      e.preventDefault();
      if (image) addImage(image);
      else if (clip && (clip.marker === null || text === clip.marker || !text)) pasteInternal();
      else if (text.trim()) {
        // Text copied from anywhere else becomes a new text box in the last used style.
        const page = pages[activePage] ?? pages[0];
        const o = newTextAt(page.index, page.width * 0.1, page.height * 0.2, text.replace(/\r/g, ""));
        history.update((objs) => [...objs, o]);
        setSelectedId(o.id);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("copy", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [active, history, selectedId, objOf, deleteObj, putObj, download, detach, docId, pages, activePage, addImage, pasteInternal, newTextAt, copySelected]);

  // Track which page is in view (for adding and pasting, and the page list).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pages) return;
    const onScroll = () => {
      const rows = el.querySelectorAll<HTMLElement>(".page-row");
      const mid = el.getBoundingClientRect().top + el.clientHeight / 3;
      for (const r of rows) {
        const b = r.getBoundingClientRect();
        if (b.top <= mid && b.bottom >= mid) {
          setActivePage(Number(r.dataset.page));
          break;
        }
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [pages]);

  const goToPage = (page: number, rectTop?: number) => {
    const row = scrollRef.current?.querySelector<HTMLElement>(`.page-row[data-page="${page}"]`);
    if (!row || !scrollRef.current) return;
    const top = row.offsetTop + (rectTop !== undefined ? rectTop * zoom - 120 : -12);
    scrollRef.current.scrollTo({ top, behavior: "smooth" });
  };

  const changeZoom = (dir: 1 | -1) => {
    const next = dir > 0 ? ZOOMS.find((z) => z > zoom + 0.001) ?? zoom : [...ZOOMS].reverse().find((z) => z < zoom - 0.001) ?? zoom;
    setZoom(next);
  };

  const selected = objOf(selectedId);
  const selectedSource = selectedId ? sourceMap.get(selectedId) ?? null : null;
  const brush = shared.brush;

  const toggleBrush = () => {
    if (brush.on) {
      shared.setBrush({ on: false, style: null });
      return;
    }
    // Start from the selected text's style, or pick one with the next click.
    const style = selected?.kind === "text" ? styleOf(selected) : null;
    shared.setBrush({ on: true, style });
    shared.onToast(style ? "اضغط على أي نص (في أي ملف) لتطبيق التنسيق — Esc للإنهاء" : "اضغط على النص اللي عايز تاخد تنسيقه");
  };

  /* ---------------- render ---------------- */

  return (
    <div className="editor" style={{ display: active ? undefined : "none" }}>
      <input
        ref={addImageRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) addImage(f);
          e.target.value = "";
        }}
      />
      {pages && (
        <div className="toolbar">
          <div className="group">
            <button className="icon-btn" title="تراجع (Ctrl+Z)" disabled={!history.canUndo} onClick={history.undo}>
              <Icon.Undo />
            </button>
            <button className="icon-btn" title="إعادة (Ctrl+Y)" disabled={!history.canRedo} onClick={history.redo}>
              <Icon.Redo />
            </button>
          </div>
          <div className="group tools">
            <ToolBtn on={effectiveTool === "select"} onClick={() => ctx.setTool("select")} label="تحديد" icon={<Icon.Select />} />
            <ToolBtn on={effectiveTool === "text"} onClick={() => ctx.setTool("text")} label="نص" icon={<Icon.Text />} />
            <ToolBtn on={false} onClick={() => addImageRef.current?.click()} label="صورة" icon={<Icon.Image />} />
            <ToolBtn on={effectiveTool === "erase"} onClick={() => ctx.setTool("erase")} label="مسح منطقة" icon={<Icon.Erase />} />
            <ToolBtn
              on={effectiveTool === "highlight"}
              onClick={() => ctx.setTool("highlight")}
              label="تظليل"
              icon={<Icon.Highlight />}
              title="اضغط على أي سطر لتظليله، أو اسحب على جزء منه أو على كذا سطر"
            />
            <ToolBtn on={effectiveTool === "shape"} onClick={() => ctx.setTool("shape")} label="مستطيل" icon={<Icon.Rect />} />
            <ToolBtn
              on={effectiveTool === "brush"}
              onClick={toggleBrush}
              label={brush.on && brush.style ? "الفرشاة شغالة" : "فرشاة التنسيق"}
              icon={<Icon.Brush />}
              title="انسخ تنسيق نص (الخط والحجم واللون) وطبّقه على نصوص تانية"
            />
            <ToolBtn on={effectiveTool === "area"} onClick={() => ctx.setTool("area")} label="نسخ منطقة" icon={<Icon.CopyArea />} title="ارسم مربع على أي جزء لنسخه كما هو (ختم، توقيع، جدول…)" />
          </div>
          <button
            className="btn ghost"
            disabled={!shared.clipboard}
            onClick={pasteInternal}
            title={shared.clipboard ? `لصق ${shared.clipboard.label} (Ctrl+V)` : "انسخ حاجة الأول (Ctrl+C)"}
          >
            <Icon.Paste /> لصق
          </button>
          <div className="spacer" />
          <div className="group">
            <button className="icon-btn" title="تصغير" onClick={() => changeZoom(-1)}>
              <Icon.ZoomOut />
            </button>
            <span className="zoom">{Math.round(zoom * 100)}%</span>
            <button className="icon-btn" title="تكبير" onClick={() => changeZoom(1)}>
              <Icon.ZoomIn />
            </button>
            <button className="icon-btn" title="ملائمة للشاشة" onClick={() => setZoom(fitZoom(pages, view))}>
              <Icon.Fit />
            </button>
          </div>
          <div className="group segmented">
            {(
              [
                ["split", "جنب بعض"],
                ["edited", "المعدّل"],
                ["original", "الأصلي"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                className={view === v ? "on" : ""}
                onClick={() => {
                  setView(v);
                  setZoom(fitZoom(pages, v));
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <button className="btn primary" onClick={download} disabled={!!busy} title="Ctrl+S">
            <Icon.Download /> تحميل PDF {changedCount > 0 && <span className="pill">{changedCount}</span>}
          </button>
        </div>
      )}

      {effectiveTool === "highlight" && (
        <div className="brush-bar">
          <Icon.Highlight />
          <span>اضغط على أي سطر لتظليله، أو اسحب على جزء منه أو على كذا سطر</span>
          <span className="hl-colors">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.join()}
                className={"swatch" + (c === hlColor ? " on" : "")}
                style={{ background: `rgb(${c.map((v) => v * 255).join(",")})` }}
                onClick={() => setHlColor(c)}
                title="لون التظليل"
              />
            ))}
          </span>
          <span className="muted">Esc للإنهاء</span>
        </div>
      )}

      {brush.on && (
        <div className="brush-bar">
          <Icon.Brush />
          {brush.style ? (
            <>
              <span>
                الفرشاة: <b>{getFont(brush.style.font)?.label ?? brush.style.family}</b> · {brush.style.size.toFixed(1)}pt
              </span>
              <span className="swatch" style={{ background: `rgb(${brush.style.color.map((v) => v * 255).join(",")})` }} />
              <span className="muted">اضغط على أي نص لتطبيقه — Esc للإنهاء</span>
            </>
          ) : (
            <span>اضغط على النص اللي عايز تاخد تنسيقه</span>
          )}
        </div>
      )}

      {pages && (
        <div className="workspace">
          <nav className="pages">
            {pages.map((pg) => {
              const n = objects.filter((o) => o.page === pg.index && isChanged(o, sourceMap)).length;
              return (
                <button key={pg.index} className={"page-chip" + (activePage === pg.index ? " on" : "")} onClick={() => goToPage(pg.index)}>
                  <span>{pg.index + 1}</span>
                  {n > 0 && <i>{n}</i>}
                </button>
              );
            })}
          </nav>
          <main className="canvas" ref={scrollRef} onPointerDown={(e) => e.target === e.currentTarget && setSelectedId(null)}>
            {pages.map((pg) => (
              <PageRow
                key={pg.index}
                info={pg}
                zoom={zoom}
                view={view}
                tool={effectiveTool}
                sources={sources[pg.index]}
                sourceMap={sourceMap}
                objects={objects.filter((o) => o.page === pg.index)}
                selectedId={selectedId}
                hoverId={hoverId}
                textSel={textSel}
                editingId={editingId}
                fontsVersion={fontsVersion}
                ctx={ctx}
              />
            ))}
          </main>
          <Inspector
            selected={selected}
            source={selectedSource}
            objects={objects}
            sourceMap={sourceMap}
            getObjects={history.getObjects}
            checkpoint={history.checkpoint}
            onChange={putObj}
            onDelete={deleteObj}
            onRevert={revert}
            onReplaceImage={replaceImage}
            onCopy={copySelected}
            onPickStyle={(o) => {
              shared.setBrush({ on: true, style: styleOf(o) });
              shared.onToast("اضغط على أي نص (في أي ملف) لتطبيق التنسيق — Esc للإنهاء");
            }}
            onError={(m) => shared.onError(m)}
            onSelect={(id, page) => {
              setSelectedId(id);
              const o = objOf(id);
              goToPage(page, o ? objBounds(o)[1] : undefined);
            }}
            onEditText={(id) => setEditingId(id)}
            textSel={textSel}
            onTextSel={setTextSel}
          />
        </div>
      )}

      {busy && (
        <div className="busy">
          <div className="spinner" />
          {busy}
        </div>
      )}
    </div>
  );
}

function ToolBtn({ on, onClick, label, icon, title }: { on: boolean; onClick: () => void; label: string; icon: React.ReactNode; title?: string }) {
  return (
    <button className={"tool" + (on ? " on" : "")} onClick={onClick} title={title ?? label}>
      {icon}
      <span>{label}</span>
    </button>
  );
}
