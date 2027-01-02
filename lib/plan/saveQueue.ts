import {
  applyResult,
  decideSave,
  shouldRetryAfterInFlight,
  type SaveResult,
  type SaveState,
} from './saveState';
import type { Place, Route, SavedItem } from '@/lib/types';

export type PlanDoc = { places: Place[]; route: Route | null; savedItems: SavedItem[] };
export type Save = (input: PlanDoc & { version: number }) => Promise<SaveResult>;

const DEBOUNCE_MS = 1500;
const GIVE_UP_MS = 20_000;

export type SaveQueue = ReturnType<typeof createSaveQueue>;

/**
 * Debounced write-behind for one plan. It lives outside the planner component, so a
 * save that is waiting, running or failed carries on when the planner closes.
 * Only one save runs at a time, and each builds on the version the last one returned.
 */
export function createSaveQueue(initial: PlanDoc, version: number, save: Save) {
  let state: SaveState = { status: 'idle', version, error: null };
  let latest = initial;
  let saved = initial;
  let send = save;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let pending = false;
  let paused = false;
  let closed = false;
  let resent = false;
  const listeners = new Set<() => void>();

  const dirty = () =>
    latest.places !== saved.places ||
    latest.route !== saved.route ||
    latest.savedItems !== saved.savedItems;
  const setState = (next: SaveState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  const decide = () =>
    decideSave({ enabled: true, primed: true, paused, status: state.status, inFlight });

  /**
   * One write, or null if it never answers. Next can drop a server action that is sent
   * while a navigation is under way, and its promise then never settles.
   */
  function write(doc: PlanDoc): Promise<SaveResult | null> {
    const request = send({ ...doc, version: state.version }).catch(
      (): SaveResult => ({ ok: false, error: 'The server could not be reached.' }),
    );
    return new Promise((resolve) => {
      let givenUp = false;
      const giveUp = setTimeout(() => {
        givenUp = true;
        resolve(null);
      }, GIVE_UP_MS);
      void request.then((result) => {
        clearTimeout(giveUp);
        if (!givenUp) return resolve(result);
        // It was only slow. Take its version, or the next write would look like a conflict.
        if (result.ok && result.version > state.version) {
          saved = doc;
          resent = false;
          // A write under way reports its own outcome; otherwise this is the latest news.
          setState(
            inFlight
              ? { ...state, version: result.version }
              : { status: 'saved', version: result.version, error: null },
          );
          if (!inFlight) void run();
        }
      });
    });
  }

  async function run() {
    clearTimeout(timer);
    if (!dirty()) return;
    const decision = decide();
    if (decision === 'defer') pending = true;
    if (decision !== 'save') return;

    inFlight = true;
    const doc = latest;
    const sentVersion = state.version;
    setState({ ...state, status: 'saving' });
    const result = await write(doc);
    inFlight = false;

    if (!result) {
      setState({ ...state, status: 'error', error: 'The save did not finish.' });
      if (!resent) {
        resent = true;
        void run();
      }
      return;
    }
    // A slow write of our own landed after this one was sent: not someone else's edit.
    if (!result.ok && 'conflict' in result && state.version !== sentVersion) {
      setState({ ...state, status: 'saved' });
      void run();
      return;
    }
    if (result.ok) {
      saved = doc;
      resent = false;
    }
    setState(applyResult(state, result));

    const again = shouldRetryAfterInFlight(pending, state.status);
    pending = false;
    if (!again) return;
    // With the planner still open, wait as for any change: it may be navigating away,
    // and closing sends at once, after the navigation (see `write`).
    if (closed) void run();
    else {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), DEBOUNCE_MS);
    }
  }

  return {
    get doc() {
      return latest;
    },
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setSave(next: Save) {
      send = next;
    },
    /** The plan as it is now on screen. `midDrag` holds the write back. */
    update(doc: PlanDoc, midDrag = false) {
      latest = doc;
      paused = midDrag;
      closed = false;
      clearTimeout(timer);
      if (!dirty()) return;
      const decision = decide();
      if (decision === 'defer') pending = true;
      if (decision === 'save') timer = setTimeout(() => void run(), DEBOUNCE_MS);
    },
    /** Sends what is waiting now: the planner is closing, or the connection is back. */
    flush() {
      paused = false;
      closed = true;
      void run();
    },
    /** Sends what is waiting and resolves once no write is under way. */
    async settle() {
      this.flush();
      while (inFlight) {
        await new Promise<void>((resolve) => {
          const stop = this.subscribe(() => {
            stop();
            resolve();
          });
        });
      }
    },
    /** True while closing the tab would lose a change. A conflict cannot be saved anyway. */
    unsaved: () => inFlight || (dirty() && state.status !== 'conflict'),
    busy: () => inFlight,
  };
}

const queues = new Map<string, SaveQueue>();

/**
 * The queue for a plan, kept for the life of the tab. A planner reopened right after
 * closing may be handed an older copy by the server or the router cache; the kept
 * queue has the newer one. A server copy with a higher version replaces it, unless
 * that would drop a change that has not been written yet.
 */
export function openSaveQueue(planId: string, doc: PlanDoc, version: number, save: Save): SaveQueue {
  // On the server this module is shared between requests: keep nothing there.
  if (typeof window === 'undefined') return createSaveQueue(doc, version, save);

  const kept = queues.get(planId);
  if (kept && (version <= kept.getState().version || kept.unsaved())) {
    kept.setSave(save);
    return kept;
  }
  const queue = createSaveQueue(doc, version, save);
  queues.set(planId, queue);
  return queue;
}

/**
 * For another screen about to write this plan: lets the planner's changes land first.
 * A save that is under way when the page changes does not refresh the new page's
 * version, so the caller should use the higher of its own and this one.
 */
export async function settlePlan(planId: string): Promise<{ saved: boolean; version: number }> {
  const queue = queues.get(planId);
  if (!queue) return { saved: true, version: 0 };
  await queue.settle();
  return { saved: !queue.unsaved(), version: queue.getState().version };
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => queues.forEach((queue) => queue.flush()));
  window.addEventListener('beforeunload', (event) => {
    if (![...queues.values()].some((queue) => queue.unsaved())) return;
    event.preventDefault();
    // Older browsers only ask when this is set.
    event.returnValue = true;
  });
}
