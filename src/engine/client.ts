// Promise-based access to the engine worker.
import type { EngineApi } from "./worker.ts";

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

export const engine = {
  open: (bytes: Uint8Array) => call("open", [bytes], [bytes.buffer]),
  extract: (page: number) => call("extract", [page]),
  render: (page: number, scale: number, edits: Parameters<EngineApi["render"]>[2] = null) =>
    call("render", [page, scale, edits]),
  image: (page: number, imageIndex: number) => call("image", [page, imageIndex]),
  export: (edits: Parameters<EngineApi["export"]>[0]) =>
    call(
      "export",
      [edits],
      edits.flatMap((e) => e.draw.flatMap((d) => (d.type === "image" ? [d.data.buffer] : []))),
    ),
};
