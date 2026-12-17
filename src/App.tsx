// The app shell: tabs of open PDFs, sharing one clipboard, one brush and one set of fonts.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { type Brush, type Clip, type EditorHandle, type Shared } from "./Editor.tsx";
import type { TextStyle } from "./editor/model.ts";
import { Icon } from "./ui/icons.tsx";

interface Tab {
  id: string;
  title: string;
  file: File;
}

let tabCounter = 0;

export default function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [changes, setChanges] = useState<Record<string, number>>({});
  const [clipboard, setClipboard] = useState<Clip | null>(null);
  const [brush, setBrush] = useState<Brush>({ on: false, style: null });
  const [lastStyle, setLastStyle] = useState<TextStyle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const activeHandle = useRef<EditorHandle | null>(null);
  const toastTimer = useRef<number>(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const openFiles = useCallback((files: File[]) => {
    const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return;
    const added = pdfs.map((file) => ({ id: `doc${++tabCounter}`, title: file.name, file }));
    setTabs((t) => [...t, ...added]);
    setActiveId(added[added.length - 1].id);
    setError(null);
  }, []);

  const closeTab = (id: string) => {
    if ((changes[id] ?? 0) > 0 && !confirm("فيه تعديلات مش محفوظة في الملف ده. تقفله؟")) return;
    setTabs((t) => {
      const next = t.filter((x) => x.id !== id);
      if (activeId === id) setActiveId(next[next.length - 1]?.id ?? null);
      return next;
    });
  };

  const onChanges = useCallback((docId: string, count: number) => {
    setChanges((c) => (c[docId] === count ? c : { ...c, [docId]: count }));
  }, []);

  const shared: Shared = useMemo(
    () => ({
      clipboard,
      setClipboard,
      brush,
      setBrush,
      lastStyle,
      setLastStyle,
      onChanges,
      onError: setError,
      onToast: showToast,
    }),
    [clipboard, brush, lastStyle, onChanges, showToast],
  );

  const handle = useCallback((h: EditorHandle | null) => {
    activeHandle.current = h;
  }, []);

  const unsaved = Object.entries(changes).some(([id, n]) => n > 0 && tabs.some((t) => t.id === id));
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (unsaved) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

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
        const files = [...e.dataTransfer.files];
        const images = files.filter((f) => f.type.startsWith("image/"));
        openFiles(files);
        if (images.length && activeHandle.current) images.forEach((f) => activeHandle.current!.addImage(f));
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        onChange={(e) => {
          openFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />

      <header className="topbar">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={26} height={26} />
          <span>محرر PDF</span>
        </div>
        <button className="btn ghost" onClick={() => fileRef.current?.click()} title="تقدر تختار أكتر من ملف مرة واحدة">
          <Icon.Open /> فتح ملفات
        </button>
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <div key={t.id} role="tab" aria-selected={t.id === activeId} className={"tab" + (t.id === activeId ? " on" : "")} onClick={() => setActiveId(t.id)} title={t.title}>
              <Icon.Page />
              <span className="tab-title">{t.title}</span>
              {(changes[t.id] ?? 0) > 0 && <i className="dot" title={`${changes[t.id]} تعديل`} />}
              <button
                className="tab-close"
                title="قفل الملف"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        {clipboard && (
          <span className="clip-chip" title="ده اللي هيتلصق بـ Ctrl+V في أي ملف">
            <Icon.Paste /> منسوخ: {clipboard.label}
          </span>
        )}
        <a className="source-link" href="https://github.com/walidmahmoud608-del/pdf-editor" target="_blank" rel="noopener noreferrer" title="الكود المصدري (AGPL-3.0)">
          الكود المصدري
        </a>
      </header>

      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}

      {tabs.length === 0 ? (
        <main className="empty" onClick={() => fileRef.current?.click()}>
          <div className="drop">
            <Icon.Page />
            <h1>افتح ملف PDF (أو أكتر) وعدّل فيه أي حاجة</h1>
            <p>
              اسحب الملفات هنا أو اضغط لاختيارها. عدّل أي سطر بنفس خطه، غيّر أو حرّك الصور، وانسخ أي حاجة من ملف والصقها في ملف تاني.
            </p>
            <button className="btn primary big">
              <Icon.Open /> اختيار ملفات
            </button>
            <p className="muted">الملفات بتفضل على جهازك ومش بتترفع على أي مكان.</p>
          </div>
        </main>
      ) : (
        tabs.map((t) => (
          <Editor key={t.id} docId={t.id} title={t.title} file={t.file} active={t.id === activeId} shared={shared} handle={handle} />
        ))
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
