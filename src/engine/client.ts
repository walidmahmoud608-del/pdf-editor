// Promise-based access to the engine worker.
import type { EngineApi } from "./worker.ts";
import type { PageEdits, Rect } from "./types.ts";

type Method = keyof EngineApi;
type Result<M extends Method> = ReturnType<EngineApi[M]>;

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let seq = 0;

worker.onmessage = (ev: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
  const p = pending.get(ev.data.id);
  if (!p) return;
  pending.delete(ev.data.id);
  if (ev.data.error !== undefined) p.reject(new Error(ev.data.error));
  else p.resolve(ev.data.result);
};

function call<M extends Method>(method: M, args: Parameters<EngineApi[M]>, transfer: Transferable[] = []): Promise<Result<M>> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker.postMessage({ id, method, args }, transfer);
  });
}

/** The engine, bound to one open document. */
export function engineFor(docId: string) {
  return {
    open: (bytes: Uint8Array) => call("open", [docId, bytes], [bytes.buffer]),
    fonts: () => call("fonts", [docId]),
    extract: (page: number) => call("extract", [docId, page]),
    render: (page: number, scale: number, edits: PageEdits | null = null) => call("render", [docId, page, scale, edits]),
    region: (page: number, rect: Rect, scale: number) => call("region", [docId, page, rect, scale]),
    image: (page: number, imageIndex: number) => call("image", [docId, page, imageIndex]),
    export: (edits: PageEdits[]) =>
      call(
        "export",
        [docId, edits],
        edits.flatMap((e) =>
          e.draw.flatMap((d) =>
            d.type === "image" ? [d.data.buffer] : d.type === "text" && d.fallback ? [d.fallback.data.buffer] : [],
          ),
        ),
      ),
  };
}

export type Engine = ReturnType<typeof engineFor>;
