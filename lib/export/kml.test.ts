import { describe, it, expect } from 'vitest';
import { toKml } from './kml';
import { SAMPLE_PLAN } from '@/lib/fixtures/sample-plan';
import { UNRESOLVED_PLACE } from '@/lib/fixtures/place';

describe('toKml', () => {
  it('includes every confirmed place by name', () => {
    const xml = toKml(SAMPLE_PLAN);
    for (const p of SAMPLE_PLAN.places) {
      expect(xml).toContain(`<name>${p.name}</name>`);
    }
  });

  it('includes a Route placemark when the plan has a route', () => {
    expect(toKml(SAMPLE_PLAN)).toContain('<name>Route</name>');
  });

  it('omits the Route placemark when the plan has no route', () => {
    const xml = toKml({ ...SAMPLE_PLAN, route: null });
    expect(xml).not.toContain('<name>Route</name>');
  });

  it('skips unresolved places without crashing', () => {
    const plan = { ...SAMPLE_PLAN, places: [...SAMPLE_PLAN.places, UNRESOLVED_PLACE] };
    const xml = toKml(plan);
    expect(xml).not.toContain(UNRESOLVED_PLACE.name);
  });

  it('escapes a description containing an apostrophe', () => {
    expect(toKml(SAMPLE_PLAN)).toContain('Tenryū-ji&apos;s garden');
  });

  it('produces well-formed XML with a matching Document tag pair', () => {
    const xml = toKml(SAMPLE_PLAN);
    expect(xml.match(/<Document>/g)?.length).toBe(1);
    expect(xml.match(/<\/Document>/g)?.length).toBe(1);
    expect(xml.match(/<Placemark>/g)?.length).toBe(xml.match(/<\/Placemark>/g)?.length);
  });
});
