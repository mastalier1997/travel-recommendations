'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { openSaveQueue, type PlanDoc, type Save } from '@/lib/plan/saveQueue';
import type { SaveState } from '@/lib/plan/saveState';

export type { SaveResult, SaveStatus } from '@/lib/plan/saveState';

type Args = {
  planId: string;
  /** What the server sent. The queue may hold a newer copy — see `doc` below. */
  initialDoc: PlanDoc;
  initialVersion: number;
  /** Absent in fixture mode — there is nothing to persist to. */
  onSave?: Save;
};

const IDLE: SaveState = { status: 'idle', version: 0, error: null };
const noSubscribe = () => () => {};

/**
 * Binds a planner to its plan's save queue (lib/plan/saveQueue.ts), which holds the
 * rules. `doc` is what the planner should start from; it reports every change back
 * through `update`.
 *
 * `onSave` (a bound server action) does not have a stable identity across renders,
 * so it is handed to the queue rather than used as an effect dependency.
 */
export function useAutosave({ planId, initialDoc, initialVersion, onSave }: Args) {
  const [queue] = useState(() =>
    onSave ? openSaveQueue(planId, initialDoc, initialVersion, onSave) : null,
  );
  const [doc] = useState(() => queue?.doc ?? initialDoc);
  const state = useSyncExternalStore(
    queue?.subscribe ?? noSubscribe,
    queue?.getState ?? (() => IDLE),
    queue?.getState ?? (() => IDLE),
  );

  useEffect(() => {
    if (onSave) queue?.setSave(onSave);
  });
  // Send what is still waiting when the planner closes.
  useEffect(() => () => queue?.flush(), [queue]);

  return { doc, status: state.status, error: state.error, update: queue?.update };
}
