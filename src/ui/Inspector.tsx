// Side panel: properties of the selected object, and the list of changes.
import { useRef } from "react";
import type { Anchor, FontFamily, SourceItem } from "../engine/types.ts";
import { hexToRgb, isChanged, objBounds, rgbToHex, savesAsVectorText, type Obj } from "../editor/model.ts";
import { layoutText } from "../editor/text.ts";
import { Icon } from "./icons.tsx";

interface Props {
  selected: Obj | null;
  source: SourceItem | null;
  objects: Obj[];
  sourceMap: Map<string, SourceItem>;
  onChange(o: Obj, record?: boolean): void;
  onDelete(o: Obj): void;
  onRevert(id: string): void;
  onReplaceImage(o: Obj, file: File): void;
  onSelect(id: string, page: number): void;
  onEditText(id: string): void;
  getObjects(): Obj[];
  checkpoint(before: Obj[]): void;
}

export function Inspector(p: Props) {
  return (
    <aside className="inspector">
      {p.selected ? <Properties {...p} selected={p.selected} /> : <Help />}
      <Changes {...p} />
    </aside>
  );
}

function Help() {
  return (
    <section className="panel help">
      <h3>طريقة الاستخدام</h3>
      <ul>
        <li>
          <b>نقرتين</b> على أي سطر لتعديل كلامه مباشرة.
        </li>
        <li>
          <b>اسحب</b> أي نص أو صورة لتحريكه، ومن الأركان لتكبيره أو تصغيره.
        </li>
        <li>
          اختر عنصر ثم <kbd>Delete</kbd> لحذفه.
        </li>
        <li>
          <b>مسح منطقة</b>: ارسم مربع فوق أي جزء (حتى في الملفات المصورة) لإزالته.
        </li>
        <li>
          <kbd>Ctrl</kbd>+<kbd>Z</kbd> تراجع، <kbd>Ctrl</kbd>+<kbd>Y</kbd> إعادة.
        </li>
      </ul>
      <p className="muted">كل الشغل بيتم على جهازك، الملف مش بيترفع على أي سيرفر.</p>
    </section>
  );
}

function Properties(p: Props & { selected: Obj }) {
  const o = p.selected;
  const fileRef = useRef<HTMLInputElement>(null);
  const typingBefore = useRef<Obj[] | null>(null);
  const changed = isChanged(o, p.sourceMap);
  const set = (patch: Partial<Obj>, record = true) => p.onChange({ ...o, ...patch } as Obj, record);

  const header = (
    <div className="panel-head">
      <h3>{o.kind === "text" ? "نص" : o.kind === "image" ? "صورة" : o.kind === "erase" ? "منطقة ممسوحة" : "مستطيل"}</h3>
      <div className="row-actions">
        {"sourceId" in o && o.sourceId && changed && (
          <button className="icon-btn" title="رجّع الأصلي" onClick={() => p.onRevert(o.id)}>
            <Icon.Revert />
          </button>
        )}
        <button className="icon-btn danger" title="حذف (Delete)" onClick={() => p.onDelete(o)}>
          <Icon.Trash />
        </button>
      </div>
    </div>
  );

  if (o.kind === "text") {
    const src = p.source?.kind === "text" ? p.source : null;
    const setAnchor = (anchor: Anchor) => {
      // Keep the text where it is on the page, only change which edge is fixed.
      const b = layoutText(o).bbox;
      const x = anchor === "left" ? b[0] : anchor === "right" ? b[2] : (b[0] + b[2]) / 2;
      set({ anchor, x });
    };
    return (
      <section className="panel">
        {header}
        <label className="field">
          <span>الكلام</span>
          <textarea
            dir="auto"
            rows={Math.min(6, Math.max(2, o.text.split("\n").length + 1))}
            value={o.text}
            onFocus={() => (typingBefore.current = p.getObjects())}
            onChange={(e) => set({ text: e.target.value, deleted: false }, false)}
            onBlur={() => {
              if (typingBefore.current) p.checkpoint(typingBefore.current);
              typingBefore.current = null;
            }}
          />
        </label>
        <button className="link-btn" onClick={() => p.onEditText(o.id)}>
          عدّل على الصفحة مباشرة
        </button>
        <div className="grid2">
          <label className="field">
            <span>الحجم</span>
            <input
              type="number"
              min={2}
              max={400}
              step={0.5}
              value={Math.round(o.size * 10) / 10}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (v > 0) set({ size: v });
              }}
            />
          </label>
          <label className="field">
            <span>اللون</span>
            <input type="color" value={rgbToHex(o.color)} onChange={(e) => set({ color: hexToRgb(e.target.value) })} />
          </label>
        </div>
        <label className="field">
          <span>الخط</span>
          <select value={o.family} onChange={(e) => set({ family: e.target.value as FontFamily })}>
            <option value="sans">Sans (Arial / Helvetica)</option>
            <option value="serif">Serif (Times)</option>
            <option value="mono">Mono (Courier)</option>
          </select>
        </label>
        <div className="toggles">
          <button className={"toggle" + (o.bold ? " on" : "")} title="عريض" onClick={() => set({ bold: !o.bold })}>
            <Icon.Bold />
          </button>
          <button className={"toggle" + (o.italic ? " on" : "")} title="مائل" onClick={() => set({ italic: !o.italic })}>
            <Icon.Italic />
          </button>
          <span className="sep" />
          <button className={"toggle" + (o.anchor === "left" ? " on" : "")} title="ثابت من الشمال" onClick={() => setAnchor("left")}>
            <Icon.AlignLeft />
          </button>
          <button className={"toggle" + (o.anchor === "center" ? " on" : "")} title="في المنتصف" onClick={() => setAnchor("center")}>
            <Icon.AlignCenter />
          </button>
          <button className={"toggle" + (o.anchor === "right" ? " on" : "")} title="ثابت من اليمين" onClick={() => setAnchor("right")}>
            <Icon.AlignRight />
          </button>
        </div>
        <label className="field">
          <span>الشفافية {Math.round(o.opacity * 100)}%</span>
          <input type="range" min={0.05} max={1} step={0.05} value={o.opacity} onChange={(e) => set({ opacity: parseFloat(e.target.value) })} />
        </label>
        <div className="info">
          {src && (
            <div>
              الخط الأصلي: <code>{src.fontName}</code> · {src.size.toFixed(1)}pt
            </div>
          )}
          <div>{savesAsVectorText(o) ? "هيتحفظ كنص حقيقي (ينفع تنسخه وتدور فيه)." : "هيتحفظ كصورة عالية الدقة عشان الحروف العربية تظهر صح."}</div>
        </div>
      </section>
    );
  }

  if (o.kind === "image") {
    const b = o.rect;
    return (
      <section className="panel">
        {header}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) p.onReplaceImage(o, f);
            e.target.value = "";
          }}
        />
        <button className="btn wide" onClick={() => fileRef.current?.click()}>
          <Icon.Replace /> استبدل الصورة
        </button>
        <div className="grid2">
          <label className="field">
            <span>العرض</span>
            <input
              type="number"
              value={Math.round((b[2] - b[0]) * 10) / 10}
              onChange={(e) => {
                const w = parseFloat(e.target.value);
                if (w > 1) set({ rect: [b[0], b[1], b[0] + w, b[3]] });
              }}
            />
          </label>
          <label className="field">
            <span>الارتفاع</span>
            <input
              type="number"
              value={Math.round((b[3] - b[1]) * 10) / 10}
              onChange={(e) => {
                const h = parseFloat(e.target.value);
                if (h > 1) set({ rect: [b[0], b[1], b[2], b[1] + h] });
              }}
            />
          </label>
        </div>
        <label className="field">
          <span>الشفافية {Math.round(o.opacity * 100)}%</span>
          <input type="range" min={0.05} max={1} step={0.05} value={o.opacity} onChange={(e) => set({ opacity: parseFloat(e.target.value) })} />
        </label>
        <p className="muted">اسحب الأركان لتغيير الحجم مع الحفاظ على النسبة، أو امسك Shift للتغيير بحرية.</p>
      </section>
    );
  }

  if (o.kind === "erase") {
    return (
      <section className="panel">
        {header}
        <p className="muted">كل اللي تحت المربع ده (نص، صور، خطوط) بيتشال فعلًا من الملف.</p>
        <label className="check">
          <input type="checkbox" checked={!!o.fill} onChange={(e) => set({ fill: e.target.checked ? [1, 1, 1] : null })} />
          <span>لوّن المكان بعد المسح</span>
        </label>
        {o.fill && (
          <label className="field">
            <span>لون الخلفية</span>
            <input type="color" value={rgbToHex(o.fill)} onChange={(e) => set({ fill: hexToRgb(e.target.value) })} />
          </label>
        )}
      </section>
    );
  }

  return (
    <section className="panel">
      {header}
      <div className="grid2">
        <label className="field">
          <span>اللون</span>
          <input type="color" value={rgbToHex(o.fill)} onChange={(e) => set({ fill: hexToRgb(e.target.value) })} />
        </label>
        <label className="field">
          <span>الشفافية {Math.round(o.opacity * 100)}%</span>
          <input type="range" min={0.05} max={1} step={0.05} value={o.opacity} onChange={(e) => set({ opacity: parseFloat(e.target.value) })} />
        </label>
      </div>
    </section>
  );
}

function describe(o: Obj, sources: Map<string, SourceItem>): string {
  const src = "sourceId" in o && o.sourceId ? sources.get(o.sourceId) : undefined;
  if (o.kind === "text") {
    if (o.deleted) return `حذف: «${src?.kind === "text" ? src.text : ""}»`;
    if (src?.kind === "text" && src.text !== o.text) return `«${src.text}» ← «${o.text}»`;
    if (src) return `تنسيق: «${o.text}»`;
    return `نص جديد: «${o.text}»`;
  }
  if (o.kind === "image") {
    if (o.deleted) return "حذف صورة";
    if (!src) return "صورة جديدة";
    return o.version > 0 ? "استبدال صورة" : "تحريك/تحجيم صورة";
  }
  if (o.kind === "erase") return "مسح منطقة";
  return "مستطيل";
}

function Changes(p: Props) {
  const changes = p.objects.filter((o) => isChanged(o, p.sourceMap));
  return (
    <section className="panel changes">
      <h3>
        التعديلات <span className="count">{changes.length}</span>
      </h3>
      {changes.length === 0 && <p className="muted">لسه مفيش تعديلات.</p>}
      <ol>
        {changes.map((o) => (
          <li key={o.id} className={p.selected?.id === o.id ? "active" : ""}>
            <button className="change" onClick={() => p.onSelect(o.id, o.page)} title={describe(o, p.sourceMap)}>
              <span className="pg">ص{o.page + 1}</span>
              <span className="txt">{describe(o, p.sourceMap)}</span>
            </button>
            <button className="icon-btn small" title={"sourceId" in o && o.sourceId ? "رجّع الأصلي" : "احذف"} onClick={() => p.onRevert(o.id)}>
              <Icon.Revert />
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

export { objBounds };
