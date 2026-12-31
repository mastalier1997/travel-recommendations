import type { Place } from '@/lib/types';

/** What to call a place on screen. An unresolved one has no real name yet, so it
 * shows the line the user typed. */
export function placeName(place: Place): string {
  return place.status === 'unresolved' ? place.raw : place.name;
}

/** A place with coordinates: it can go on the map, into a route or into an export. */
export function isLocated<P extends Place>(place: P): place is P & { lat: number; lon: number } {
  return place.lat !== null && place.lon !== null;
}
