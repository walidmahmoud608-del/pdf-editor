// Undo / redo over the list of objects.
import { useCallback, useRef, useState } from "react";
import type { Obj } from "./model.ts";

interface State {
  present: Obj[];
  past: Obj[][];
  future: Obj[][];
}

const LIMIT = 300;

export function useHistory() {
  const [state, setState] = useState<State>({ present: [], past: [], future: [] });
  const latest = useRef(state.present);
  latest.current = state.present;

  /** Changes the objects. With record=false the change joins the next checkpoint (drags, typing). */
  const update = useCallback((fn: (objs: Obj[]) => Obj[], record = true) => {
    setState((s) => {
      const next = fn(s.present);
      if (next === s.present) return s;
      latest.current = next;
      return record
        ? { present: next, past: [...s.past.slice(-LIMIT), s.present], future: [] }
        : { ...s, present: next };
    });
  }, []);

  /** Records one undo step back to `before` (the objects when a drag or edit started). */
  const checkpoint = useCallback((before: Obj[]) => {
    setState((s) => (s.present === before ? s : { present: s.present, past: [...s.past.slice(-LIMIT), before], future: [] }));
  }, []);

  const undo = useCallback(() => {
    setState((s) => {
      if (!s.past.length) return s;
      const prev = s.past[s.past.length - 1];
      return { present: prev, past: s.past.slice(0, -1), future: [s.present, ...s.future] };
    });
  }, []);

  const redo = useCallback(() => {
    setState((s) => {
      if (!s.future.length) return s;
      return { present: s.future[0], past: [...s.past, s.present], future: s.future.slice(1) };
    });
  }, []);

  const reset = useCallback(() => setState({ present: [], past: [], future: [] }), []);

  return {
    objects: state.present,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    getObjects: () => latest.current,
    update,
    checkpoint,
    undo,
    redo,
    reset,
  };
}

export type History = ReturnType<typeof useHistory>;
