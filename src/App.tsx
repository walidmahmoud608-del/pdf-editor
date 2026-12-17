import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { engine } from "./engine/client.ts";
import type { PageInfo, SourceItem } from "./engine/types.ts";
import { useHistory } from "./editor/history.ts";
import { buildPageEdits, fromSource, isChanged, newId, objBounds, type ImageObj, type Obj } from "./editor/model.ts";
import { Icon } from "./ui/icons.tsx";
import { Inspector } from "./ui/Inspector.tsx";
import { PageRow, type EditorCtx, type Tool, type ViewMode } from "./ui/PageRow.tsx";

interface Loaded {
  name: string;
  pages: PageInfo[];
}

const ZOOMS = [0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4];

export default function App() {
  const [doc, setDoc] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<number, SourceItem[]>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [view, setView] = useState<ViewMode>("split");
  const [zoom, setZoom] = useState(1);
  const [activePage, setActivePage] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [images, setImages] = useState<Record<string, { data: Uint8Array; url: string }>>({});
  const history = useHistory();
  const { objects } = history;
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const addImageRef = useRef<HTMLInputElement>(null);
  const requested = useRef(new Set<number>());
  const imageRequests = useRef(new Map<string, Promise<Uint8Array>>());

  const sourceMap = useMemo(() => {
    const m = new Map<string, SourceItem>();
    for (const list of Object.values(sources)) for (const s of list) m.set(s.id, s);
    return m;
  }, [sources]);
  const sourceMapRef = useRef(sourceMap);
  sourceMapRef.current = sourceMap;

  const changedCount = objects.filter((o) => isChanged(o, sourceMap)).length;

  /* ---------------- opening ---------------- */

  const fitZoom = useCallback((pages: PageInfo[], mode: ViewMode) => {
    const el = scrollRef.current;
    const avail = (el?.clientWidth ?? window.innerWidth - 560) - 72;
    const maxW = Math.max(...pages.map((p) => p.width));
    const panes = mode === "split" ? 2 : 1;
    return Math.max(0.3, Math.min(2.5, (avail - (panes - 1) * 28) / panes / maxW));
  }, []);

  const openFile = useCallback(
    async (file: File) => {
      if (changedCount > 0 && !confirm("فيه تعديلات مش محفوظة. تفتح ملف جديد وتسيبها؟")) return;
      setError(null);
      setBusy("جاري فتح الملف…");
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const pages = await engine.open(bytes);
        requested.current.clear();
        imageRequests.current.clear();
        setSources({});
        setImages({});
        history.reset();
        setSelectedId(null);
        setEditingId(null);
        setTool("select");
        setDoc({ name: file.name, pages });
        setZoom(fitZoom(pages, view));
        setActivePage(0);
        scrollRef.current?.scrollTo({ top: 0 });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [changedCount, fitZoom, history, view],
  );

  /* ---------------- editor context for pages ---------------- */

  const imagesRef = useRef(images);
  imagesRef.current = images;

  const loadImageData = useCallback((o: ImageObj): Promise<Uint8Array> => {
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
  }, []);

  const ctx: EditorCtx = useMemo(
    () => ({
      select: (id) => {
        setSelectedId(id);
        if (id === null) setEditingId(null);
      },
      setHover: setHoverId,
      startEditing: (id) => {
        setSelectedId(id);
        setEditingId(id);
      },
      stopEditing: () => setEditingId(null),
      setTool,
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
    }),
    // history functions are stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadImageData],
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

  const readImageFile = async (file: File) => {
    const data = new Uint8Array(await file.arrayBuffer());
    const url = URL.createObjectURL(file);
    const size = await new Promise<{ w: number; h: number }>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => reject(new Error("الصورة دي مش مدعومة"));
      img.src = url;
    });
    // MuPDF reads PNG/JPEG directly; convert anything else (WebP, GIF) to PNG.
    if (!/^image\/(png|jpeg)$/.test(file.type)) {
      const c = new OffscreenCanvas(size.w, size.h);
      c.getContext("2d")!.drawImage(await createImageBitmap(file), 0, 0);
      const blob = await c.convertToBlob({ type: "image/png" });
      return { data: new Uint8Array(await blob.arrayBuffer()), url, ...size };
    }
    return { data, url, ...size };
  };

  const replaceImage = useCallback(
    async (o: Obj, file: File) => {
      if (o.kind !== "image") return;
      try {
        const img = await readImageFile(file);
        const w = o.rect[2] - o.rect[0];
        const h = (w * img.h) / img.w;
        const cy = (o.rect[1] + o.rect[3]) / 2;
        putObj({ ...o, data: img.data, url: img.url, version: o.version + 1, rect: [o.rect[0], cy - h / 2, o.rect[2], cy + h / 2], deleted: false });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [putObj],
  );

  const addImage = useCallback(
    async (file: File) => {
      if (!doc) return;
      try {
        const img = await readImageFile(file);
        const page = doc.pages[activePage] ?? doc.pages[0];
        const w = Math.min(page.width * 0.4, img.w);
        const h = (w * img.h) / img.w;
        const x = (page.width - w) / 2;
        const y = Math.max(20, (page.height - h) / 3);
        const o: ImageObj = { kind: "image", id: newId("image"), page: page.index, rect: [x, y, x + w, y + h], data: img.data, url: img.url, version: 1, opacity: 1 };
        history.update((objs) => [...objs, o]);
        setSelectedId(o.id);
        setTool("select");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [activePage, doc, history],
  );

  /* ---------------- export ---------------- */

  const download = useCallback(async () => {
    if (!doc) return;
    setBusy("جاري تجهيز الملف المعدّل…");
    setError(null);
    try {
      const pages = [...new Set(objects.filter((o) => isChanged(o, sourceMap)).map((o) => o.page))].sort((a, b) => a - b);
      const edits = [];
      for (const page of pages) edits.push(await buildPageEdits(page, objects, sourceMap, loadImageData));
      const bytes = await engine.export(edits);
      const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = doc.name.replace(/\.pdf$/i, "") + "-معدل.pdf";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      setError("حصلت مشكلة أثناء الحفظ: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  }, [doc, objects, sourceMap, loadImageData]);

  /* ---------------- keyboard ---------------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        history.undo();
      } else if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault();
        history.redo();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        download();
      } else if (e.key === "Escape") {
        setSelectedId(null);
        setTool("select");
      } else if (!selectedId) {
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
        if (o.kind === "text") putObj({ ...o, x: o.x + dx, baseline: o.baseline + dy });
        else putObj({ ...o, rect: [o.rect[0] + dx, o.rect[1] + dy, o.rect[2] + dx, o.rect[3] + dy] } as Obj);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [history, selectedId, objOf, deleteObj, putObj, download]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (changedCount > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changedCount]);

  // Track which page is in view (for adding images and the page list).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !doc) return;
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
  }, [doc]);

  const goToPage = (page: number, rectTop?: number) => {
    const row = scrollRef.current?.querySelector<HTMLElement>(`.page-row[data-page="${page}"]`);
    if (!row || !scrollRef.current) return;
    const top = row.offsetTop + (rectTop !== undefined ? rectTop * zoom - 120 : -12);
    scrollRef.current.scrollTo({ top, behavior: "smooth" });
  };

  const changeZoom = (dir: 1 | -1) => {
    const i = ZOOMS.findIndex((z) => z >= zoom - 0.001);
    const next = dir > 0 ? ZOOMS.find((z) => z > zoom + 0.001) ?? zoom : [...ZOOMS].reverse().find((z) => z < zoom - 0.001) ?? zoom;
    void i;
    setZoom(next);
  };

  const selected = objOf(selectedId);
  const selectedSource = selectedId ? sourceMap.get(selectedId) ?? null : null;

  /* ---------------- render ---------------- */

  return (
    <div
      className={"app" + (dragOver ? " drag-over" : "")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files[0];
        if (!f) return;
        if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) openFile(f);
        else if (doc && f.type.startsWith("image/")) addImage(f);
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) openFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={addImageRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) addImage(f);
          e.target.value = "";
        }}
      />

      <header className="topbar">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={26} height={26} />
          <span>محرر PDF</span>
        </div>
        <button className="btn ghost" onClick={() => fileRef.current?.click()}>
          <Icon.Open /> فتح ملف
        </button>
        {doc && <span className="filename" title={doc.name}>{doc.name}</span>}
        <div className="spacer" />
        {doc && (
          <>
            <div className="group">
              <button className="icon-btn" title="تراجع (Ctrl+Z)" disabled={!history.canUndo} onClick={history.undo}>
                <Icon.Undo />
              </button>
              <button className="icon-btn" title="إعادة (Ctrl+Y)" disabled={!history.canRedo} onClick={history.redo}>
                <Icon.Redo />
              </button>
            </div>
            <div className="group tools">
              <ToolBtn on={tool === "select"} onClick={() => setTool("select")} label="تحديد" icon={<Icon.Select />} />
              <ToolBtn on={tool === "text"} onClick={() => setTool("text")} label="نص" icon={<Icon.Text />} />
              <ToolBtn on={false} onClick={() => addImageRef.current?.click()} label="صورة" icon={<Icon.Image />} />
              <ToolBtn on={tool === "erase"} onClick={() => setTool("erase")} label="مسح منطقة" icon={<Icon.Erase />} />
              <ToolBtn on={tool === "shape"} onClick={() => setTool("shape")} label="مستطيل" icon={<Icon.Rect />} />
            </div>
            <div className="group">
              <button className="icon-btn" title="تصغير" onClick={() => changeZoom(-1)}>
                <Icon.ZoomOut />
              </button>
              <span className="zoom">{Math.round(zoom * 100)}%</span>
              <button className="icon-btn" title="تكبير" onClick={() => changeZoom(1)}>
                <Icon.ZoomIn />
              </button>
              <button className="icon-btn" title="ملائمة للشاشة" onClick={() => setZoom(fitZoom(doc.pages, view))}>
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
                    setZoom(fitZoom(doc.pages, v));
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <button className="btn primary" onClick={download} disabled={!!busy} title="Ctrl+S">
              <Icon.Download /> تحميل PDF {changedCount > 0 && <span className="pill">{changedCount}</span>}
            </button>
          </>
        )}
      </header>

      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}

      {!doc ? (
        <main className="empty" onClick={() => fileRef.current?.click()}>
          <div className="drop">
            <Icon.Page />
            <h1>افتح ملف PDF وعدّل فيه أي حاجة</h1>
            <p>اسحب الملف هنا أو اضغط لاختياره. تقدر تعدّل أي سطر، تغيّر أو تحرك أو تمسح الصور، وتشوف الأصلي جنب التعديل.</p>
            <button className="btn primary big">
              <Icon.Open /> اختيار ملف
            </button>
            <p className="muted">الملف بيفضل على جهازك ومش بيترفع على أي مكان.</p>
          </div>
        </main>
      ) : (
        <div className="workspace">
          <nav className="pages">
            {doc.pages.map((pg) => {
              const n = objects.filter((o) => o.page === pg.index && isChanged(o, sourceMap)).length;
              return (
                <button
                  key={pg.index}
                  className={"page-chip" + (activePage === pg.index ? " on" : "")}
                  onClick={() => goToPage(pg.index)}
                >
                  <span>{pg.index + 1}</span>
                  {n > 0 && <i>{n}</i>}
                </button>
              );
            })}
          </nav>
          <main className="canvas" ref={scrollRef} onPointerDown={(e) => e.target === e.currentTarget && setSelectedId(null)}>
            {doc.pages.map((pg) => (
              <PageRow
                key={pg.index}
                info={pg}
                zoom={zoom}
                view={view}
                tool={tool}
                sources={sources[pg.index]}
                sourceMap={sourceMap}
                objects={objects.filter((o) => o.page === pg.index)}
                selectedId={selectedId}
                hoverId={hoverId}
                editingId={editingId}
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
            onSelect={(id, page) => {
              setSelectedId(id);
              const o = objOf(id);
              goToPage(page, o ? objBounds(o)[1] : undefined);
            }}
            onEditText={(id) => setEditingId(id)}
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

function ToolBtn({ on, onClick, label, icon }: { on: boolean; onClick: () => void; label: string; icon: React.ReactNode }) {
  return (
    <button className={"tool" + (on ? " on" : "")} onClick={onClick} title={label}>
      {icon}
      <span>{label}</span>
    </button>
  );
}
