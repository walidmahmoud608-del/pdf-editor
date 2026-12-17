// One page: the original on one side, the editable copy on the other.
import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { Engine } from "../engine/client.ts";
import type { PageEdits, PageInfo, Rect, RGB, SourceItem, TextItem } from "../engine/types.ts";
import {
  buildRemovals,
  fromSource,
  isChanged,
  newId,
  objBounds,
  type RegionObj,
  type ImageObj,
  type Obj,
  type ShapeObj,
  type TextObj,
} from "../editor/model.ts";
import { cssFont, drawText, layoutText, rangeRects } from "../editor/text.ts";
import { ensureFont, variantOf } from "../editor/fonts.ts";
import { baseStyle, editText, styleAt, styleKey, styleRange, styleRuns } from "../editor/rich.ts";
import { snap, type Guide, type GuideItem } from "../editor/guides.ts";
import { highlightRects } from "../editor/highlight.ts";
import { sampleBackground } from "../editor/sample.ts";

export type Tool = "select" | "text" | "erase" | "shape" | "highlight" | "brush" | "area";
export type ViewMode = "split" | "edited" | "original";

export interface EditorCtx {
  engine: Engine;
  select(id: string | null): void;
  setHover(id: string | null): void;
  startEditing(id: string): void;
  stopEditing(): void;
  setTool(t: Tool): void;
  setActivePage(p: number): void;
  requestSources(p: number): void;
  update(fn: (objs: Obj[]) => Obj[], record?: boolean): void;
  checkpoint(before: Obj[]): void;
  getObjects(): Obj[];
  imageSrc(o: ImageObj): string | null;
  ensureImage(o: ImageObj): void;
  /** Brush tool: pick the style of a text, or apply the picked style to it. */
  brushClick(id: string): void;
  /** Copy-area tool: a rectangle of this page was drawn. */
  copyArea(page: number, rect: Rect): void;
  /** A new text box in the current style. */
  newText(page: number, x: number, y: number, text: string): TextObj;
  /** The selected part of a text being edited. */
  setTextSel(sel: TextSel | null): void;
  /** Colour of the highlighter. */
  highlightColor(): RGB;
}

interface Props {
  info: PageInfo;
  zoom: number;
  view: ViewMode;
  tool: Tool;
  sources: SourceItem[] | undefined;
  sourceMap: Map<string, SourceItem>;
  objects: Obj[];
  selectedId: string | null;
  hoverId: string | null;
  textSel: TextSel | null;
  editingId: string | null;
  /** Changes when fonts finish loading, so text is drawn again. */
  fontsVersion: number;
  ctx: EditorCtx;
}

const renderScale = (zoom: number) => Math.min(4, Math.max(0.75, Math.ceil(zoom * (window.devicePixelRatio || 1) * 4) / 4));

function useRender(engine: Engine, page: number, scale: number, edits: PageEdits | null, enabled: boolean, delay: number) {
  const key = edits ? JSON.stringify([edits.removeText, edits.removeImages, edits.removeAll]) : "";
  const [state, setState] = useState<{ url: string; key: string } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const png = await engine.render(page, scale, edits);
        if (cancelled) return;
        const url = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
        setState({ url, key });
      } catch (e) {
        console.error(e);
      }
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, page, scale, key, enabled]);
  return state;
}

function PageRowImpl(p: Props) {
  const { info, zoom, view } = p;
  const rowRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: "900px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (visible && !p.sources) p.ctx.requestSources(info.index);
  }, [visible, p.sources, info.index, p.ctx]);

  const scale = renderScale(zoom);
  const original = useRender(p.ctx.engine, info.index, scale, null, visible, 0);
  const removals = p.sources ? buildRemovals(info.index, p.objects, p.sourceMap) : null;
  const hasRemoval = !!removals && removals.removeText.length + removals.removeImages.length + removals.removeAll.length > 0;
  const edited = useRender(p.ctx.engine, info.index, scale, hasRemoval ? removals : null, visible && hasRemoval, 90);
  const editedKey = hasRemoval ? JSON.stringify([removals!.removeText, removals!.removeImages, removals!.removeAll]) : "";
  const editedUrl = hasRemoval ? edited?.url ?? original?.url : original?.url;
  const stale = hasRemoval && edited?.key !== editedKey;

  const w = info.width * zoom;
  const h = info.height * zoom;
  const changedCount = p.objects.filter((o) => isChanged(o, p.sourceMap)).length;

  return (
    <div className="page-row" ref={rowRef} data-page={info.index}>
      <div className="page-label">
        صفحة {info.index + 1}
        {changedCount > 0 && <span className="badge">{changedCount} تعديل</span>}
      </div>
      <div className="page-pair" dir="rtl">
        {view !== "edited" && (
          <figure className="pane">
            <figcaption>الأصلي</figcaption>
            <OriginalPane {...p} url={original?.url} w={w} h={h} />
          </figure>
        )}
        {view !== "original" && (
          <figure className="pane">
            <figcaption>بعد التعديل</figcaption>
            <EditPane
              {...p}
              url={editedUrl}
              originalUrl={original?.url}
              stale={stale}
              removals={removals}
              w={w}
              h={h}
            />
          </figure>
        )}
      </div>
    </div>
  );
}

export const PageRow = memo(PageRowImpl);

/* ------------------------------------------------------------------ */

function rectStyle(r: Rect, zoom: number) {
  return {
    left: r[0] * zoom,
    top: r[1] * zoom,
    width: Math.max(1, (r[2] - r[0]) * zoom),
    height: Math.max(1, (r[3] - r[1]) * zoom),
  };
}

function OriginalPane(p: Props & { url?: string; w: number; h: number }) {
  const { zoom, sources, objects, sourceMap } = p;
  const changedSources = new Set(objects.filter((o) => isChanged(o, sourceMap)).map((o) => ("sourceId" in o ? o.sourceId : undefined)));
  const selected = p.selectedId ? sourceMap.get(p.selectedId) ?? null : null;
  const selectedObj = p.selectedId ? objects.find((o) => o.id === p.selectedId) : undefined;
  return (
    <div className={`sheet tool-${p.tool === "brush" ? "brush" : "select"}`} dir="ltr" style={{ width: p.w, height: p.h }}>
      {p.url ? <img className="sheet-img" src={p.url} alt="" draggable={false} /> : <div className="sheet-loading" />}
      {sources?.map((s) => (
        <div
          key={s.id}
          className={"hit ro" + (changedSources.has(s.id) ? " changed" : "") + (p.hoverId === s.id ? " hover" : "")}
          style={rectStyle(s.bbox, zoom)}
          onMouseEnter={() => p.ctx.setHover(s.id)}
          onMouseLeave={() => p.ctx.setHover(null)}
          onClick={() => (p.tool === "brush" && s.kind === "text" ? p.ctx.brushClick(s.id) : p.ctx.select(s.id))}
        />
      ))}
      {selected && <div className="sel-ghost" style={rectStyle(selected.bbox, zoom)} />}
      {!selected && selectedObj && <div className="sel-ghost new" style={rectStyle(objBounds(selectedObj), zoom)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */

type Drag =
  | { mode: "move"; id: string; sx: number; sy: number; before: Obj[]; base: Obj; moved: boolean; me: GuideItem; others: GuideItem[] }
  | { mode: "resize"; id: string; corner: string; sx: number; sy: number; before: Obj[]; base: Obj; free: boolean }
  | { mode: "draw"; id: string; sx: number; sy: number; before: Obj[]; kind: "erase" | "shape" | "highlight" }
  | { mode: "area"; sx: number; sy: number };

/** What an item offers the smart guides: its box, and the baseline of each line for text. */
function guideItem(o: Obj | SourceItem): GuideItem {
  if (o.kind === "text" && "anchor" in o && "lineHeight" in o) {
    const l = layoutText(o);
    return { bbox: l.bbox, baselines: l.lines.map((x) => x.baseline) };
  }
  if (o.kind === "text") return { bbox: o.bbox, baselines: [o.baseline] };
  if ("bbox" in o) return { bbox: o.bbox, baselines: [] };
  return { bbox: objBounds(o), baselines: [] };
}

function translate(o: Obj, dx: number, dy: number): Obj {
  if (o.kind === "text") return { ...o, x: o.x + dx, baseline: o.baseline + dy };
  return { ...o, rect: [o.rect[0] + dx, o.rect[1] + dy, o.rect[2] + dx, o.rect[3] + dy] };
}

function upsert(objs: Obj[], o: Obj): Obj[] {
  const i = objs.findIndex((x) => x.id === o.id);
  if (i < 0) return [...objs, o];
  const next = objs.slice();
  next[i] = o;
  return next;
}

function EditPane(
  p: Props & { url?: string; originalUrl?: string; stale: boolean; removals: PageEdits | null; w: number; h: number },
) {
  const { zoom, sources, objects, sourceMap, ctx, info } = p;
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // Pointer capture retargets dblclick to the sheet, so remember what was pressed.
  const lastHitId = useRef<string | null>(null);
  const [area, setArea] = useState<Rect | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const byId = new Map(objects.map((o) => [o.id, o]));

  const toPt = (e: { clientX: number; clientY: number }) => {
    const r = rootRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom] as const;
  };
  const objOf = (id: string): Obj | null => {
    const o = byId.get(id);
    if (o) return o;
    const s = sourceMap.get(id);
    return s ? fromSource(s) : null;
  };

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".text-editor")) return;
    ctx.setActivePage(info.index);
    const [x, y] = toPt(e);
    const handle = target.closest<HTMLElement>("[data-handle]");
    const hit = target.closest<HTMLElement>("[data-id]");
    lastHitId.current = hit?.dataset.id ?? null;
    const before = ctx.getObjects();

    if (p.tool === "brush") {
      if (hit) {
        ctx.brushClick(hit.dataset.id!);
        e.preventDefault();
      }
      return;
    } else if (p.tool === "area") {
      drag.current = { mode: "area", sx: x, sy: y };
      setArea([x, y, x, y]);
    } else if (handle && p.selectedId) {
      const base = objOf(p.selectedId);
      if (!base) return;
      drag.current = { mode: "resize", id: base.id, corner: handle.dataset.handle!, sx: x, sy: y, before, base, free: e.shiftKey };
    } else if (hit && (p.tool === "select" || p.tool === "text")) {
      const id = hit.dataset.id!;
      const base = objOf(id);
      if (!base) return;
      if (p.tool === "text" && base.kind === "text") {
        ctx.select(id);
        ctx.startEditing(id);
        ctx.setTool("select");
        e.preventDefault();
        return;
      }
      ctx.select(id);
      // Everything else on the page the dragged item can line up with.
      const others: GuideItem[] = [
        ...(sources ?? []).filter((s) => s.id !== id && !byId.has(s.id)).map(guideItem),
        ...objects.filter((o) => o.id !== id && o.kind !== "erase" && !("deleted" in o && o.deleted)).map(guideItem),
      ];
      drag.current = { mode: "move", id, sx: x, sy: y, before, base, moved: false, me: guideItem(base), others };
    } else if (p.tool === "text") {
      // New text continues in the style last used (or picked with the brush).
      const o = ctx.newText(info.index, x, y, "");
      ctx.update((objs) => [...objs, o], false);
      ctx.select(o.id);
      ctx.startEditing(o.id);
      ctx.setTool("select");
      e.preventDefault();
      return;
    } else if (p.tool === "erase" || p.tool === "shape" || p.tool === "highlight") {
      const id = newId(p.tool);
      const o: Obj =
        p.tool === "erase"
          ? { kind: "erase", id, page: info.index, rect: [x, y, x, y], fill: null }
          : p.tool === "highlight"
            ? { kind: "shape", id, page: info.index, rect: [x, y, x, y], fill: ctx.highlightColor(), opacity: 1, highlight: true }
            : { kind: "shape", id, page: info.index, rect: [x, y, x, y], fill: [1, 0.92, 0.23], opacity: 0.45 };
      ctx.update((objs) => [...objs, o], false);
      drag.current = { mode: "draw", id, sx: x, sy: y, before, kind: p.tool };
    } else {
      ctx.select(null);
      return;
    }
    rootRef.current!.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = toPt(e);
    const dx = x - d.sx;
    const dy = y - d.sy;
    if (d.mode === "move") {
      if (!d.moved && Math.hypot(dx * zoom, dy * zoom) < 3) return;
      d.moved = true;
      // Smart guides: snap to lines and edges of other items; hold Ctrl to move freely.
      const r = e.ctrlKey || e.metaKey ? { dx, dy, guides: [] } : snap(d.me, dx, dy, d.others, info, 5 / zoom);
      setGuides(r.guides);
      ctx.update((objs) => upsert(objs, translate(d.base, r.dx, r.dy)), false);
    } else if (d.mode === "draw") {
      const r: Rect = [Math.min(d.sx, x), Math.min(d.sy, y), Math.max(d.sx, x), Math.max(d.sy, y)];
      ctx.update((objs) => objs.map((o) => (o.id === d.id ? ({ ...o, rect: r } as Obj) : o)), false);
    } else if (d.mode === "resize") {
      ctx.update((objs) => upsert(objs, resized(d.base, d.corner, dx, dy, d.free || e.shiftKey)), false);
    } else if (d.mode === "area") {
      const cx = Math.max(0, Math.min(info.width, x));
      const cy = Math.max(0, Math.min(info.height, y));
      setArea([Math.min(d.sx, cx), Math.min(d.sy, cy), Math.max(d.sx, cx), Math.max(d.sy, cy)]);
    }
  };

  const onPointerUp = async (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    rootRef.current?.releasePointerCapture(e.pointerId);
    if (d.mode === "area") {
      const r = area;
      setArea(null);
      if (r && (r[2] - r[0]) * zoom >= 4 && (r[3] - r[1]) * zoom >= 4) {
        ctx.copyArea(info.index, r);
        ctx.setTool("select");
      }
    } else if (d.mode === "move") {
      setGuides([]);
      if (d.moved) ctx.checkpoint(d.before);
    } else if (d.mode === "resize") {
      ctx.checkpoint(d.before);
    } else if (d.mode === "draw" && d.kind === "highlight") {
      const o = ctx.getObjects().find((x) => x.id === d.id) as ShapeObj | undefined;
      const marks = o ? highlightRects(o.rect, (o.rect[2] - o.rect[0]) * zoom < 4 && (o.rect[3] - o.rect[1]) * zoom < 4, lineBoxes()) : [];
      if (!o || !marks.length) {
        ctx.update(() => d.before, false);
        return;
      }
      // One highlight per line it covers.
      const made: ShapeObj[] = marks.map((r, i) => ({ ...o, id: i === 0 ? o.id : newId("highlight"), rect: r }));
      ctx.update((objs) => [...objs.filter((x) => x.id !== o.id), ...made], false);
      ctx.checkpoint(d.before);
      ctx.select(made[made.length - 1].id);
    } else if (d.mode === "draw") {
      const o = ctx.getObjects().find((x) => x.id === d.id);
      if (!o || o.kind === "text" || (o.rect[2] - o.rect[0]) * zoom < 4 || (o.rect[3] - o.rect[1]) * zoom < 4) {
        ctx.update(() => d.before, false);
        return;
      }
      if (o.kind === "erase" && p.originalUrl) {
        try {
          const fill = await sampleBackground(p.originalUrl, info.width, o.rect);
          const nearWhite = fill.every((v) => v > 0.97);
          ctx.update((objs) => objs.map((x) => (x.id === o.id ? { ...x, fill: nearWhite ? null : fill } : x)) as Obj[], false);
        } catch {
          /* keep blank */
        }
      }
      ctx.checkpoint(d.before);
      ctx.select(o.id);
      if (d.kind === "shape") ctx.setTool("select");
    }
  };

  /** Every line of text on the page, as a box from the top of its letters to below the baseline. */
  const lineBoxes = (): Rect[] => {
    const boxes: Rect[] = [];
    for (const s of sources ?? []) if (s.kind === "text" && !byId.has(s.id)) boxes.push(s.bbox);
    for (const o of objects) {
      if (o.kind !== "text" || o.deleted || !o.text.trim()) continue;
      for (const l of layoutText(o).lines) if (l.text.trim()) boxes.push([l.left, l.baseline - l.ascent, l.left + l.width, l.baseline + l.descent]);
    }
    return boxes;
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id ?? lastHitId.current;
    if (!id) return;
    const o = objOf(id);
    if (o?.kind === "text") ctx.startEditing(o.id);
  };

  // Items of the original that were not turned into objects yet.
  const free = sources?.filter((s) => !byId.has(s.id)) ?? [];
  const selected = p.selectedId ? objOf(p.selectedId) : null;
  const selectedVisible = selected && !(("deleted" in selected) && selected.deleted) && selected.page === info.index;
  const editing = p.editingId ? objOf(p.editingId) : null;
  const selTarget = p.textSel && p.textSel.end > p.textSel.start ? objOf(p.textSel.id) : null;
  const textSelObj = selTarget?.kind === "text" && selTarget.page === info.index && !selTarget.deleted ? selTarget : null;

  return (
    <div
      ref={rootRef}
      className={`sheet editable tool-${p.tool}`}
      dir="ltr"
      style={{ width: p.w, height: p.h }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
    >
      {p.url ? <img className="sheet-img" src={p.url} alt="" draggable={false} /> : <div className="sheet-loading" />}
      {p.stale &&
        p.removals &&
        [...p.removals.removeText, ...p.removals.removeImages, ...p.removals.removeAll].map((r, i) => (
          <div key={"m" + i} className="mask" style={rectStyle(r, zoom)} />
        ))}

      {free.map((s) => (
        <div
          key={s.id}
          data-id={s.id}
          className={`hit ${s.kind}` + (p.hoverId === s.id ? " hover" : "")}
          style={rectStyle(s.bbox, zoom)}
          title={s.kind === "text" ? "انقر مرتين للتعديل" : "صورة: اسحب لتحريكها"}
          onMouseEnter={() => ctx.setHover(s.id)}
          onMouseLeave={() => ctx.setHover(null)}
        />
      ))}

      {objects.map((o) => (
        <ObjView
          key={o.id}
          o={o}
          zoom={zoom}
          changed={isChanged(o, sourceMap)}
          hidden={o.id === p.editingId}
          hover={p.hoverId === o.id}
          fontsVersion={p.fontsVersion}
          ctx={ctx}
        />
      ))}

      {selectedVisible && selected && <Selection o={selected} zoom={zoom} />}
      {area && <div className="area-sel" style={rectStyle(area, zoom)} />}
      {guides.map((g, i) =>
        g.axis === "x" ? (
          <div key={"g" + i} className="guide v" style={{ left: g.at * zoom, top: g.from * zoom, height: (g.to - g.from) * zoom }} />
        ) : (
          <div key={"g" + i} className={"guide h" + (g.baseline ? " baseline" : "")} style={{ top: g.at * zoom, left: g.from * zoom, width: (g.to - g.from) * zoom }} />
        ),
      )}
      {!editing &&
        textSelObj &&
        rangeRects(textSelObj, p.textSel!.start, p.textSel!.end).map((r, i) => <div key={"r" + i} className="text-range" style={rectStyle(r, zoom)} />)}
      {editing && editing.kind === "text" && editing.page === info.index && (
        <TextEditor key={editing.id} o={editing} zoom={zoom} ctx={ctx} pageWidth={info.width} />
      )}
    </div>
  );
}

function resized(base: Obj, corner: string, dx: number, dy: number, free: boolean): Obj {
  const b = objBounds(base);
  const west = corner.includes("w");
  const north = corner.includes("n");
  // The corner opposite to the handle stays fixed.
  const fx = west ? b[2] : b[0];
  const fy = north ? b[3] : b[1];
  let nx = (west ? b[0] : b[2]) + dx;
  let ny = (north ? b[1] : b[3]) + dy;
  const bw = b[2] - b[0];
  const bh = b[3] - b[1];
  if (base.kind === "text" || ((base.kind === "image" || base.kind === "region") && !free)) {
    const s = Math.max(0.1, Math.max(Math.abs(nx - fx) / Math.max(bw, 0.01), Math.abs(ny - fy) / Math.max(bh, 0.01)));
    if (base.kind === "text") {
      return {
        ...base,
        size: Math.max(2, base.size * s),
        x: fx + (base.x - fx) * s,
        baseline: fy + (base.baseline - fy) * s,
      };
    }
    nx = fx + (west ? -1 : 1) * bw * s;
    ny = fy + (north ? -1 : 1) * bh * s;
  }
  const r: Rect = [Math.min(fx, nx), Math.min(fy, ny), Math.max(fx, nx), Math.max(fy, ny)];
  if (r[2] - r[0] < 2) r[2] = r[0] + 2;
  if (r[3] - r[1] < 2) r[3] = r[1] + 2;
  return { ...(base as Exclude<Obj, TextObj>), rect: r };
}

function Selection({ o, zoom }: { o: Obj; zoom: number }) {
  const b = objBounds(o);
  const s = rectStyle(b, zoom);
  return (
    <div className="selection" style={s}>
      {["nw", "ne", "sw", "se"].map((c) => (
        <span key={c} data-handle={c} className={`handle ${c}`} />
      ))}
    </div>
  );
}

const ObjView = memo(function ObjView({
  o,
  zoom,
  changed,
  hidden,
  hover,
  ctx,
}: {
  o: Obj;
  zoom: number;
  changed: boolean;
  hidden: boolean;
  hover: boolean;
  fontsVersion: number;
  ctx: EditorCtx;
}) {
  const common = {
    "data-id": o.id,
    onMouseEnter: () => ctx.setHover(o.id),
    onMouseLeave: () => ctx.setHover(null),
  };
  if ("deleted" in o && o.deleted) return null;
  const cls = "obj" + (hover ? " hover" : "");
  if (o.kind === "text") {
    if (!changed) return <div {...common} className={"hit text" + (hover ? " hover" : "")} style={rectStyle(objBounds(o), zoom)} />;
    return <TextView o={o} zoom={zoom} hidden={hidden} className={cls} common={common} />;
  }
  if (o.kind === "image") {
    if (!changed) return <div {...common} className={"hit image" + (hover ? " hover" : "")} style={rectStyle(o.rect, zoom)} />;
    return <ImageView o={o} zoom={zoom} className={cls} common={common} ctx={ctx} />;
  }
  if (o.kind === "erase") {
    return (
      <div
        {...common}
        className={cls + " erase"}
        style={{ ...rectStyle(o.rect, zoom), background: o.fill ? `rgb(${o.fill.map((v) => v * 255).join(",")})` : "transparent" }}
      />
    );
  }
  if (o.kind === "region") return <RegionView o={o} zoom={zoom} className={cls} common={common} />;
  return (
    <div
      {...common}
      className={cls + " shape" + (o.highlight ? " highlight" : "")}
      style={{
        ...rectStyle(o.rect, zoom),
        background: `rgb(${o.fill.map((v) => v * 255).join(",")})`,
        opacity: o.opacity,
        mixBlendMode: o.highlight ? "multiply" : undefined,
      }}
    />
  );
});

function RegionView({ o, zoom, className, common }: { o: RegionObj; zoom: number; className: string; common: Record<string, unknown> }) {
  return (
    <div {...common} className={className + " region-obj"} style={{ ...rectStyle(o.rect, zoom), opacity: o.opacity }}>
      {o.url ? <img src={o.url} alt="" draggable={false} /> : <div className="img-loading" />}
    </div>
  );
}

function TextView({
  o,
  zoom,
  hidden,
  className,
  common,
}: {
  o: TextObj;
  zoom: number;
  hidden: boolean;
  className: string;
  common: Record<string, unknown>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  ensureFont(o.font);
  const layout = layoutText(o);
  const pad = o.size * 0.15;
  const r: Rect = [layout.bbox[0] - pad, layout.bbox[1] - pad, layout.bbox[2] + pad, layout.bbox[3] + pad];
  const dpr = window.devicePixelRatio || 1;
  const scale = zoom * dpr;
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = Math.ceil((r[2] - r[0]) * scale);
    c.height = Math.ceil((r[3] - r[1]) * scale);
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    drawText(g, o, scale, r[0], r[1]);
  });
  return (
    <canvas
      ref={ref}
      {...common}
      className={className + " text-canvas"}
      style={{ ...rectStyle(r, zoom), opacity: hidden ? 0 : o.opacity }}
    />
  );
}

function ImageView({
  o,
  zoom,
  className,
  common,
  ctx,
}: {
  o: ImageObj;
  zoom: number;
  className: string;
  common: Record<string, unknown>;
  ctx: EditorCtx;
}) {
  const src = ctx.imageSrc(o);
  useEffect(() => {
    if (!src) ctx.ensureImage(o);
  }, [src, o, ctx]);
  return (
    <div {...common} className={className + " image-obj"} style={{ ...rectStyle(o.rect, zoom), opacity: o.opacity }}>
      {src ? <img src={src} alt="" draggable={false} /> : <div className="img-loading" />}
    </div>
  );
}

/** A selected part of a text. It stays after the editor closes, so the side panel can style just that part. */
export interface TextSel {
  id: string;
  start: number;
  end: number;
}

/* ---- plain text and character offsets of the editable box ---- */

function readText(n: Node): string {
  let out = "";
  const walk = (p: Node) => {
    for (const c of p.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) out += c.nodeValue ?? "";
      else if (c.nodeName === "BR") {
        if (!(c as HTMLElement).dataset?.end) out += "\n";
      } else {
        if ((c.nodeName === "DIV" || c.nodeName === "P") && out && !out.endsWith("\n")) out += "\n";
        walk(c);
      }
    }
  };
  walk(n);
  return out;
}

function offsetOf(el: HTMLElement, node: Node, off: number): number {
  const r = document.createRange();
  r.setStart(el, 0);
  r.setEnd(node, off);
  return readText(r.cloneContents()).length;
}

function getOffsets(el: HTMLElement): [number, number] | null {
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
  return [offsetOf(el, r.startContainer, r.startOffset), offsetOf(el, r.endContainer, r.endOffset)];
}

function pointAt(el: HTMLElement, index: number): [Node, number] {
  let acc = 0;
  let found: [Node, number] | null = null;
  const walk = (p: Node) => {
    for (const c of [...p.childNodes]) {
      if (found) return;
      if (c.nodeType === Node.TEXT_NODE) {
        const len = c.nodeValue?.length ?? 0;
        if (index <= acc + len) {
          found = [c, index - acc];
          return;
        }
        acc += len;
      } else if (c.nodeName === "BR") {
        if ((c as HTMLElement).dataset.end) continue;
        if (index === acc) {
          found = [p, [...p.childNodes].indexOf(c)];
          return;
        }
        acc += 1;
      } else walk(c);
    }
  };
  walk(el);
  return found ?? [el, el.childNodes.length];
}

function setOffsets(el: HTMLElement, start: number, end: number) {
  const sel = document.getSelection();
  if (!sel) return;
  const r = document.createRange();
  r.setStart(...pointAt(el, start));
  r.setEnd(...pointAt(el, end));
  sel.removeAllRanges();
  sel.addRange(r);
}

/** Fills the box with one span per style run, so mixed styles show while typing. */
function fill(el: HTMLElement, o: TextObj, zoom: number) {
  el.replaceChildren();
  for (const r of styleRuns(o)) {
    const sp = document.createElement("span");
    sp.textContent = o.text.slice(r.start, r.end);
    sp.style.font = cssFont(r.style, r.style.size * zoom);
    sp.style.lineHeight = String(o.lineHeight);
    sp.style.color = `rgb(${r.style.color.map((v) => Math.round(v * 255)).join(",")})`;
    el.append(sp);
  }
  // Keeps an empty last line visible (and gives an empty box its height).
  if (!o.text || o.text.endsWith("\n")) {
    const br = document.createElement("br");
    br.dataset.end = "1";
    el.append(br);
  }
}

function TextEditor({ o, zoom, ctx, pageWidth }: { o: TextObj; zoom: number; ctx: EditorCtx; pageWidth: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // A brand-new box is inserted just before editing starts: undo should remove it entirely.
  const before = useRef<Obj[]>(
    !o.sourceId && !o.text ? ctx.getObjects().filter((x) => x.id !== o.id) : ctx.getObjects(),
  );
  const latest = useRef(o);
  latest.current = o;
  const fromInput = useRef(false);
  const rendered = useRef("");
  const pendingSel = useRef<[number, number] | null>(null);

  // Put the first baseline of the box where the text's baseline is.
  const plain = layoutText({ ...o, text: "x", spans: undefined });
  const lh = o.size * o.lineHeight;
  const top = o.baseline - plain.ascent - (lh - plain.ascent - plain.descent) / 2;
  const renderKey = JSON.stringify([o.spans ?? [], styleKey(baseStyle(o)), zoom, o.lineHeight]);

  useLayoutEffect(() => {
    const el = ref.current!;
    if (fromInput.current && !pendingSel.current) {
      // The browser already shows what was typed; redrawing would lose the caret.
      fromInput.current = false;
      rendered.current = renderKey;
      return;
    }
    fromInput.current = false;
    if (!pendingSel.current && rendered.current === renderKey && readText(el) === latest.current.text) return;
    const first = !rendered.current;
    const sel = pendingSel.current ?? (first ? [0, latest.current.text.length] : getOffsets(el));
    pendingSel.current = null;
    fill(el, latest.current, zoom);
    rendered.current = renderKey;
    if (first) el.focus();
    if (sel) setOffsets(el, sel[0], sel[1]);
  });

  // Remember the selected characters, for the side panel.
  useEffect(() => {
    const onSel = () => {
      const el = ref.current;
      if (!el) return;
      const r = getOffsets(el);
      if (r) ctx.setTextSel({ id: latest.current.id, start: Math.min(...r), end: Math.max(...r) });
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [ctx]);

  const put = (next: TextObj) => ctx.update((objs) => upsert(objs, { ...next, deleted: false }), false);

  const replaceSelection = (str: string) => {
    const el = ref.current!;
    const cur = latest.current;
    const [s, e] = getOffsets(el) ?? [cur.text.length, cur.text.length];
    pendingSel.current = [s + str.length, s + str.length];
    put(editText(cur, cur.text.slice(0, s) + str + cur.text.slice(e)));
  };

  const toggle = (which: "bold" | "italic") => {
    const el = ref.current!;
    const cur = latest.current;
    const r = getOffsets(el);
    if (!r || r[0] === r[1]) return;
    const st = styleAt(cur, r[0]);
    const bold = which === "bold" ? !st.bold : st.bold;
    const italic = which === "italic" ? !st.italic : st.italic;
    pendingSel.current = r;
    put(styleRange(cur, r[0], r[1], { bold, italic, font: variantOf(st.font, bold, italic) }));
  };

  const finish = () => {
    const cur = latest.current;
    ctx.stopEditing();
    if (!cur.text.trim()) {
      if (cur.sourceId) ctx.update((objs) => upsert(objs, { ...cur, text: "", deleted: true }), false);
      else {
        // an empty new box: drop it, nothing to undo
        ctx.update(() => before.current, false);
        return;
      }
    }
    ctx.checkpoint(before.current);
  };

  const pos: React.CSSProperties =
    o.anchor === "left"
      ? { left: o.x * zoom }
      : o.anchor === "right"
        ? { right: (pageWidth - o.x) * zoom, textAlign: "right" }
        : { left: o.x * zoom, transform: "translateX(-50%)", textAlign: "center" };

  return (
    <div
      ref={ref}
      className="text-editor"
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      dir="auto"
      spellCheck={false}
      style={{
        ...pos,
        top: top * zoom,
        minWidth: o.size * zoom,
        font: cssFont(o, o.size * zoom),
        lineHeight: String(o.lineHeight),
        color: `rgb(${o.color.map((v) => v * 255).join(",")})`,
      }}
      onInput={() => {
        fromInput.current = true;
        put(editText(latest.current, readText(ref.current!)));
      }}
      onPaste={(e) => {
        e.preventDefault();
        e.stopPropagation();
        replaceSelection((e.clipboardData.getData("text/plain") ?? "").replace(/\r/g, ""));
      }}
      onDrop={(e) => e.preventDefault()}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        const mod = e.ctrlKey || e.metaKey;
        if (e.key === "Escape" || (e.key === "Enter" && mod)) {
          e.preventDefault();
          ref.current?.blur();
        } else if (e.key === "Enter") {
          e.preventDefault();
          replaceSelection("\n");
        } else if (mod && (e.key.toLowerCase() === "b" || e.key.toLowerCase() === "i")) {
          e.preventDefault();
          toggle(e.key.toLowerCase() === "b" ? "bold" : "italic");
        }
      }}
    />
  );
}

export type { TextItem };
