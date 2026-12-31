'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DescribeRequest, DescribeResponse, Description, Place } from '@/lib/types';

/** The describe route looks this many up in parallel, so one batch is one round. */
const BATCH = 5;

/** Without any of these the description ladder has nothing to start from. */
const canDescribe = (p: Place) =>
  p.description === null && (p.lat !== null || !!p.wikidata || !!p.wikipedia || !!p.osm);

async function fetchDescriptions(places: Place[]): Promise<Record<string, Description>> {
  const body: DescribeRequest = {
    places: places.map(({ id, name, lat, lon, wikidata, wikipedia, osm }) => ({
      id, name, lat, lon, wikidata, wikipedia, osm,
    })),
  };
  try {
    const res = await fetch('/api/describe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      // Batches wait for each other, so one that hangs must not hold up the rest.
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return {};
    const { descriptions } = (await res.json()) as DescribeResponse;
    return Object.fromEntries(
      Object.entries(descriptions).filter((e): e is [string, Description] => !!e[1]),
    );
  } catch {
    // Descriptions are an extra: the next visit asks again.
    return {};
  }
}

/**
 * Fills in descriptions for stops that have none: when the planner opens and when
 * stops are added. Each stop is asked for once per visit. An answer only ever fills
 * an empty description on the list as it is by then, so changes made while waiting
 * are kept. `paused` holds it back mid-drag.
 */
export function useDescriptions(
  places: Place[],
  setPlaces: Dispatch<SetStateAction<Place[]>>,
  paused: boolean,
) {
  const [found, setFound] = useState<Record<string, Description>>({});
  const asked = useRef(new Set<string>());
  const queue = useRef(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const wanted = places.filter((p) => canDescribe(p) && !asked.current.has(p.id));
    wanted.forEach((p) => asked.current.add(p.id));
    for (let i = 0; i < wanted.length; i += BATCH) {
      const batch = wanted.slice(i, i + BATCH);
      // One batch after another, also across several additions.
      queue.current = queue.current.then(async () => {
        if (!mounted.current) return;
        const answers = await fetchDescriptions(batch);
        setFound((cur) => ({ ...cur, ...answers }));
      });
    }
  }, [places]);

  // Kept apart from the request so that a stop brought back by Undo, or by any other
  // replacement of the list, gets the description that already arrived.
  useEffect(() => {
    const fillable = (p: Place) => p.description === null && !!found[p.id];
    if (paused || !places.some(fillable)) return;
    setPlaces((cur) => cur.map((p) => (fillable(p) ? { ...p, description: found[p.id] } : p)));
  }, [places, found, paused, setPlaces]);
}
