'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import type { OptimizeResponse, Plan, Place, Route, SavedItem, UnreachableDiagnosis } from '@/lib/types';
import { isRouteStale, orderHash } from '@/lib/routing/order';
import { isLocated, placeName } from '@/lib/plan/place';
import { focusIndexAfterRemove, insertAt, moveTo, removeAt } from '@/lib/plan/reorder';
import { useIsMobile, usePrefersReducedMotion } from '@/lib/hooks/useMediaQuery';
import { useAutosave, type SaveResult } from '@/lib/hooks/useAutosave';
import { useDescriptions } from '@/lib/hooks/useDescriptions';
import type { RenameResult } from '@/lib/plan/title';
import { MapView } from './MapView';
import { PlaceList } from './PlaceList';
import { SummaryBar } from './SummaryBar';
import { BottomSheet, SHEET_PEEK_PX } from './BottomSheet';
import { Header } from './Header';
import { AddStopSearch } from './AddStopSearch';
import { SavedPanel } from './SavedPanel';
import styles from './planner.module.css';

const UNDO_MS = 10_000;

type Tab = 'stops' | 'saved';

function nameForId(places: Place[], id: string): string | null {
  const p = places.find((x) => x.id === id);
  return p ? placeName(p) : null;
}

/** The server can only send an id (see OptimizeRequest — no place names cross
 * that wire). Composing the human-readable version is a client job, done live
 * against the current `places` so a since-removed id just drops out instead of
 * going stale. Only the truly-unsnappable-coordinate case reaches this now — a
 * road gap between two otherwise-fine stops is routed with a direct line instead
 * of erroring (see lib/routing/reachability.ts). */
function describeUnreachable(diagnosis: UnreachableDiagnosis, places: Place[]): string | null {
  const name = nameForId(places, diagnosis.stopId);
  return name && `${name} doesn't seem to be reachable by road — its location may be off. Try relocating or removing it.`;
}

type Props = {
  initialPlan: Plan;
  /** Absent in fixture mode: the demo planner on `/` persists nothing. */
  onSave?: (input: {
    places: Place[];
    route: Route | null;
    savedItems: SavedItem[];
    version: number;
  }) => Promise<SaveResult>;
  plans?: { id: string; title: string }[];
  /** Absent in fixture mode: nowhere real to persist a rename to. */
  onRename?: (title: string) => Promise<RenameResult>;
  /** Undefined in fixture mode — there is no signed-in user to show or sign out. */
  account?: { email: string };
};

export function Planner({ initialPlan, onSave, onRename, plans, account }: Props) {
  const save = useAutosave({
    planId: initialPlan.id,
    initialDoc: {
      places: initialPlan.places,
      route: initialPlan.route,
      savedItems: initialPlan.savedItems,
    },
    initialVersion: initialPlan.version,
    onSave,
  });
  const [places, setPlaces] = useState<Place[]>(save.doc.places);
  const [route, setRoute] = useState<Route | null>(save.doc.route);
  const [savedItems, setSavedItems] = useState<SavedItem[]>(save.doc.savedItems);
  const [tab, setTab] = useState<Tab>('stops');
  const [title, setTitle] = useState(initialPlan.title);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [selectionSource, setSelectionSource] = useState<'map' | 'list' | null>(null);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; unreachable?: UnreachableDiagnosis } | null>(null);
  const [errorToken, setErrorToken] = useState(0);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [removed, setRemoved] = useState<{ place: Place; index: number } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conflictAlertRef = useRef<HTMLParagraphElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  const isMobile = useIsMobile();
  const reducedMotion = usePrefersReducedMotion();
  const routeStale = isRouteStale(places, route);

  useEffect(() => () => void (undoTimer.current && clearTimeout(undoTimer.current)), []);

  const { update } = save;
  useEffect(() => {
    // Writing on every frame of a reorder would be pointless traffic.
    update?.({ places, route, savedItems }, dragging);
  }, [update, places, route, savedItems, dragging]);

  useDescriptions(places, setPlaces, dragging);

  // The alert names an action ("Reload the latest version") but role="alert" never
  // moves focus on its own — without this a keyboard/screen-reader user hears there's
  // a button and has to go hunt for it.
  useEffect(() => {
    if (save.status === 'conflict') {
      requestAnimationFrame(() => conflictAlertRef.current?.focus());
    }
  }, [save.status]);

  // Same reasoning, for a failed optimize: role="alert" never moves focus on its
  // own. Keyed on a token (bumped only from the optimize() failure path below, not
  // from removeUnreachableStop's follow-up updates) so acting on the alert doesn't
  // yank focus back into it.
  useEffect(() => {
    if (errorToken > 0) requestAnimationFrame(() => errorRef.current?.focus());
  }, [errorToken]);

  const selectFromMap = useCallback((id: string) => {
    setSelectedStopId(id);
    setSelectionSource('map');
    setTab('stops');
    // Otherwise focus would land in an inert list.
    setSheetExpanded(true);
  }, []);

  const selectFromList = useCallback((id: string) => {
    setSelectedStopId((cur) => (cur === id ? null : id));
    setSelectionSource('list');
  }, []);

  // Appends to the end of the itinerary — same route-staleness handling as reorder,
  // since the solver's answer no longer describes the (now longer) list either.
  const addPlace = useCallback((place: Place) => {
    setPlaces((cur) => [...cur, place]);
    setRoute((cur) => (cur ? { ...cur, optimized: false } : cur));
  }, []);

  // One path for every order change — drag, arrow keys, and the actions menu all land here.
  const reorder = useCallback((from: number, to: number) => {
    setPlaces((cur) => moveTo(cur, from, Math.max(0, Math.min(to, cur.length - 1))));
    // The solver's answer no longer describes this list; orderHash makes that visible.
    setRoute((cur) => (cur ? { ...cur, optimized: false } : cur));
  }, []);

  const remove = useCallback(
    (index: number) => {
      setPlaces((cur) => {
        const place = cur[index];
        if (!place) return cur;

        if (undoTimer.current) clearTimeout(undoTimer.current);
        setRemoved({ place, index });
        undoTimer.current = setTimeout(() => setRemoved(null), UNDO_MS);

        // Whichever path removed this place (the alert below, or the card's own
        // "Remove from plan"), a flagged id it was carrying is now stale.
        setError((cur) => (cur?.unreachable?.stopId === place.id ? null : cur));

        const next = removeAt(cur, index);
        const focus = focusIndexAfterRemove(index, cur.length);
        setFocusIndex(focus >= 0 ? focus : null);
        setSelectedStopId((sel) => (sel === place.id ? null : sel));
        return next;
      });
    },
    [],
  );

  // One action per flagged stop (see the optimize() error banner) — reuses `remove`
  // and `selectFromMap` as-is rather than a second removal/selection path.
  const removeUnreachableStop = useCallback(
    (id: string) => {
      const index = places.findIndex((p) => p.id === id);
      if (index === -1) return;
      // The button lives in the top banner, outside the mobile sheet — without this,
      // remove()'s own focus-the-neighbor step would land on a card inside an inert,
      // collapsed sheet. Same reasoning as selectFromMap.
      setSheetExpanded(true);
      setTab('stops');
      remove(index);
    },
    [places, remove],
  );

  const undoRemove = useCallback(() => {
    if (!removed) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setPlaces((cur) => insertAt(cur, removed.index, removed.place));
    setFocusIndex(removed.index);
    setRemoved(null);
  }, [removed]);

  const optimize = useCallback(async () => {
    const stops = places
      .filter(isLocated)
      .map((p) => ({ id: p.id, lat: p.lat, lon: p.lon }));
    if (stops.length < 2) return;

    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/optimize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stops, mode: 'driving', roundTrip: false }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError({ message: body.error ?? 'Could not optimize this route.', unreachable: body.unreachable });
        setErrorToken((t) => t + 1);
        return;
      }

      const { order, route: solved } = body as OptimizeResponse;
      // The solver returns a permutation; the list is what carries order, so reorder
      // `places` itself rather than storing the order twice.
      const byId = new Map(places.map((p) => [p.id, p]));
      const reordered = order.map((id) => byId.get(id)).filter((p): p is Place => !!p);
      const next = [...reordered, ...places.filter((p) => !order.includes(p.id))];

      setPlaces(next);
      setRoute({ ...solved, orderHash: orderHash(next, solved.mode, solved.roundTrip) });
    } catch {
      setError({ message: 'Could not reach the routing service.' });
      setErrorToken((t) => t + 1);
    } finally {
      setBusy(false);
    }
  }, [places]);

  const showTab = (next: Tab) => {
    setTab(next);
    setSheetExpanded(true);
  };
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = tab === 'stops' ? 'saved' : 'stops';
    showTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  const tabButton = (id: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      id={`tab-${id}`}
      className={styles.tab}
      aria-selected={tab === id}
      aria-controls={`panel-${id}`}
      tabIndex={tab === id ? 0 : -1}
      onClick={() => showTab(id)}
    >
      {label}
    </button>
  );
  const tabs = (
    <div role="tablist" aria-label="Trip details" className={styles.tabs} onKeyDown={onTabKey}>
      {tabButton('stops', `Stops (${places.length})`)}
      {tabButton('saved', `Links & notes (${savedItems.length})`)}
    </div>
  );
  // Both panels stay mounted and the other one is hidden, so switching tabs never
  // throws away a half-written note or the list's filter.
  const panelProps = (id: Tab) => ({
    role: 'tabpanel',
    id: `panel-${id}`,
    'aria-labelledby': `tab-${id}`,
    hidden: tab !== id,
  });
  const saved = <SavedPanel items={savedItems} onChange={setSavedItems} />;

  const undoRow = removed && (
    <div className={styles.undo}>
      <p role="status">
        Removed {placeName(removed.place)}.{' '}
        {places.length} stop{places.length === 1 ? '' : 's'} remaining.
      </p>
      <button type="button" className={styles.undoBtn} onClick={undoRemove}>
        Undo
      </button>
    </div>
  );

  const summary = (
    <SummaryBar
      places={places}
      route={route}
      routeStale={routeStale}
      onOptimize={optimize}
      busy={busy}
    />
  );

  // The flagged id, if it's still actually in the plan — see the error banner
  // below for why this is checked live rather than trusted as-is.
  const unreachableId = error?.unreachable?.stopId;
  const unreachableIds = new Set(unreachableId && places.some((p) => p.id === unreachableId) ? [unreachableId] : []);

  const list = (
    <PlaceList
      places={places}
      route={route}
      routeStale={routeStale}
      selectedStopId={selectedStopId}
      selectionSource={selectionSource}
      onSelect={selectFromList}
      onReorder={reorder}
      onRemove={remove}
      onDragStateChange={setDragging}
      focusIndex={focusIndex}
      onFocusHandled={() => setFocusIndex(null)}
      unreachableIds={unreachableIds}
    />
  );

  const map = (
    <MapView
      places={places}
      route={route}
      routeStale={routeStale}
      selectedStopId={selectedStopId}
      onSelectStop={selectFromMap}
      reducedMotion={reducedMotion}
      // Drag, a scrollable sheet and a pannable map are three gesture handlers over
      // the same pixels. One flag arbitrates: while a card is in the air, the map
      // stops panning and the sheet stops resizing.
      interactionLocked={dragging}
      bottomInset={isMobile ? SHEET_PEEK_PX : 0}
    />
  );

  return (
    <div className={styles.shell} data-mobile={isMobile} data-dragging={dragging}>
      <a href={tab === 'stops' ? '#stops' : '#panel-saved'} className={styles.skip}>
        {tab === 'stops' ? 'Skip to stops list' : 'Skip to links and notes'}
      </a>

      <Header
        title={title}
        onRename={onRename}
        onRenamed={setTitle}
        currentId={initialPlan.id}
        plans={plans}
        saveStatus={onSave ? save.status : undefined}
        places={places}
        route={route}
        isMobile={isMobile}
        canImport={!!onSave}
        account={account}
      />

      {save.status === 'conflict' && (
        <p ref={conflictAlertRef} tabIndex={-1} className={styles.error} role="alert">
          This plan was changed somewhere else, so your recent edits were not saved.{' '}
          <button type="button" className={styles.undoBtn} onClick={() => location.reload()}>
            Reload the latest version
          </button>
        </p>
      )}

      {save.status === 'error' && save.error && (
        <p className={styles.error} role="alert">
          Could not save: {save.error} Your changes are kept here and sent again after your next
          change or when you reconnect.
        </p>
      )}

      {error && (() => {
        const unreachable = error.unreachable;
        const flaggedId = [...unreachableIds][0];
        const message = (unreachable && describeUnreachable(unreachable, places)) ?? error.message;

        return (
          // A single role="alert" (not a role="group" wrapper around it) — same
          // element the conflict alert above already uses. axe's landmark-region
          // check exempts live-region roles like alert but not "group", and this
          // sits outside <main> same as that one.
          <div ref={errorRef} tabIndex={-1} role="alert" className={styles.error}>
            <p>{message}</p>
            {flaggedId && (
              <div className={styles.errorActions}>
                <button type="button" className={styles.undoBtn} onClick={() => removeUnreachableStop(flaggedId)}>
                  Remove {nameForId(places, flaggedId)} from plan
                </button>
              </div>
            )}
          </div>
        );
      })()}

      <main className={styles.body}>
        {/* The plan's <h1> now lives in Header (visible, with the rename trigger)
            rather than duplicated here as a screen-reader-only heading. */}
        {map}

        {isMobile ? (
          <BottomSheet
            expanded={sheetExpanded}
            onExpandedChange={setSheetExpanded}
            locked={dragging}
            label={tab === 'stops' ? 'stops list' : 'links and notes'}
            header={
              <>
                {tabs}
                {tab === 'stops' && undoRow}
                {tab === 'stops' && summary}
              </>
            }
          >
            <div {...panelProps('stops')}>
              <h2 className="sr-only">Stops</h2>
              {onSave && (
                // The header's "Import places" link has no room on mobile — it lives
                // here instead, next to the stops it adds to.
                <div className={styles.sheetActions}>
                  <Link href={`/plans/${initialPlan.id}/import`} className={styles.ghost}>
                    Import places
                  </Link>
                </div>
              )}
              <div id="stops">{list}</div>
            </div>
            <div {...panelProps('saved')}>{saved}</div>
          </BottomSheet>
        ) : (
          <aside className={styles.panel} aria-label="Trip details">
            {tabs}
            <div {...panelProps('stops')} className={styles.tabPanel}>
              <h2 className="sr-only">Stops</h2>
              <AddStopSearch places={places} route={route} selectedStopId={selectedStopId} onAddPlace={addPlace} />
              <p className={styles.dropzone}>
                Drop a PDF, Excel, Markdown or text file — one place per line
              </p>
              {undoRow}
              {summary}
              <div id="stops" className={styles.panelScroll} data-scroll>
                {list}
              </div>
            </div>
            <div {...panelProps('saved')} className={`${styles.tabPanel} ${styles.savedScroll}`} data-scroll>
              {saved}
            </div>
          </aside>
        )}
      </main>
    </div>
  );
}
