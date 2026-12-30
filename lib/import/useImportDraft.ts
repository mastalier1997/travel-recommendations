'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DraftRow, ImportDraft } from '@/lib/types';
import {
  createDraft,
  draftReducer,
  isReadyToCommit,
  toPlaces,
  unresolvedCount,
  type DraftAction,
} from './draft';
import { resolveAll, fetchGeocoder, type Geocoder } from './resolve';
import { normalizeQuery } from '@/lib/geo/normalize';
import { candidateKey } from './candidateKey';
import { pickPriorCandidateIndex, priorChoiceStorageKey } from './priorChoice';

const DRAFT_KEY_PREFIX = 'wanderlist:draft:';

function loadOrCreate(planId: string): ImportDraft {
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(DRAFT_KEY_PREFIX + planId);
      if (raw) {
        const saved = JSON.parse(raw) as ImportDraft;
        // A lookup in flight when the page went away will never answer: queue it again.
        const rows = saved.rows.map((r) => (r.state === 'resolving' ? { ...r, state: 'pending' as const } : r));
        return { ...saved, rows };
      }
    } catch {
      // Corrupt localStorage entry — start fresh rather than crash the import screen.
    }
  }
  return createDraft(planId, 'paste');
}

function applyPriorChoice(draft: ImportDraft, rowId: string): ImportDraft {
  const row = draft.rows.find((r) => r.id === rowId);
  if (!row || row.decision !== null) return draft; // already decided (e.g. auto-accepted)
  if (row.state !== 'single' && row.state !== 'multiple') return draft;

  const stored = localStorage.getItem(priorChoiceStorageKey(normalizeQuery(row.raw)));
  const index = pickPriorCandidateIndex(row.candidates, stored);
  if (index === null) return draft;
  return draftReducer(draft, { type: 'select-candidate', rowId, index });
}

/**
 * Owns the draft state machine (lib/import/draft.ts), its localStorage persistence
 * under `wanderlist:draft:{planId}`, and the concurrency-1 resolve-loop orchestration
 * (lib/import/resolve.ts). Nothing here is unit-tested directly — the pieces it wires
 * together (draftReducer, resolveAll, pickPriorCandidateIndex) already are.
 */
export function useImportDraft(planId: string, geocode: Geocoder = fetchGeocoder) {
  const [draft, setDraft] = useState<ImportDraft>(() => loadOrCreate(planId));

  useEffect(() => {
    localStorage.setItem(DRAFT_KEY_PREFIX + planId, JSON.stringify(draft));
  }, [draft, planId]);

  const dispatch = useCallback((action: DraftAction) => {
    setDraft((cur) => {
      const next = draftReducer(cur, action);
      return action.type === 'resolved' ? applyPriorChoice(next, action.rowId) : next;
    });
  }, []);

  // Rows queued or being looked up, so that no row is asked for twice.
  const queued = useRef(new Set<string>());
  const removed = useRef(new Set<string>());
  // The newest draft, for callers holding on to an `addRows` across an await (file upload).
  const latest = useRef(draft);
  latest.current = draft;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const kickResolve = useCallback(
    (next: ImportDraft) => {
      const pending = next.rows.filter((r) => r.state === 'pending' && !queued.current.has(r.id));
      if (!pending.length) return;
      pending.forEach((r) => queued.current.add(r.id));
      const settle = (action: DraftAction) => {
        if (action.type === 'resolved' || action.type === 'geocode-error') queued.current.delete(action.rowId);
        dispatch(action);
      };
      // Once the import screen is gone the answers have nowhere to go; the next visit asks again.
      void resolveAll(pending, settle, geocode, (rowId) => !mounted.current || removed.current.has(rowId));
    },
    [dispatch, geocode],
  );

  // Carry on with whatever a reload or a closed tab left unfinished.
  const restored = useRef(draft);
  useEffect(() => kickResolve(restored.current), [kickResolve]);

  // draftReducer must run exactly once per call here: add-rows mints fresh random
  // ids on every invocation, so kickResolve and the committed state would see two
  // different id sets if this recomputed against a second, possibly-newer `cur` —
  // silently stranding every row it just added in 'pending' forever. `latest` being
  // one render behind (e.g. a remove-row that lands in the same tick) is the
  // narrower, purely theoretical risk in exchange.
  const addRows = useCallback(
    (text: string, origin: DraftRow['origin']) => {
      const next = draftReducer(latest.current, { type: 'add-rows', text, origin });
      latest.current = next;
      setDraft(next);
      kickResolve(next);
    },
    [kickResolve],
  );

  const retry = useCallback(
    (rowId: string) => {
      const next = draftReducer(draft, { type: 'retry', rowId });
      setDraft(next);
      kickResolve(next);
    },
    [draft, kickResolve],
  );

  const retype = useCallback(
    (rowId: string, raw: string) => {
      const next = draftReducer(draft, { type: 'retype', rowId, raw });
      setDraft(next);
      kickResolve(next);
    },
    [draft, kickResolve],
  );

  const selectCandidate = useCallback(
    (rowId: string, index: number) => {
      const row = draft.rows.find((r) => r.id === rowId);
      const candidate = row?.candidates[index];
      if (row && candidate) {
        localStorage.setItem(priorChoiceStorageKey(normalizeQuery(row.raw)), candidateKey(candidate));
      }
      dispatch({ type: 'select-candidate', rowId, index });
    },
    [dispatch, draft.rows],
  );

  const decide = useCallback(
    (rowId: string, decision: 'skip' | 'keep-unresolved') => dispatch({ type: 'decide', rowId, decision }),
    [dispatch],
  );

  const removeRow = useCallback(
    (rowId: string) => {
      removed.current.add(rowId);
      dispatch({ type: 'remove-row', rowId });
    },
    [dispatch],
  );

  const clear = useCallback(() => localStorage.removeItem(DRAFT_KEY_PREFIX + planId), [planId]);

  return {
    draft,
    addRows,
    retry,
    retype,
    selectCandidate,
    decide,
    removeRow,
    clear,
    unresolvedCount: unresolvedCount(draft),
    readyToCommit: isReadyToCommit(draft),
    toPlaces: (now?: string) => toPlaces(draft, now),
  };
}
