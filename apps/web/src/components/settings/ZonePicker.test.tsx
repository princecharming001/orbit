/**
 * The time zone choice (audit PL-41, PL-19): the United States first, a short list of other places by region, a search for
 * the rest, and a profile zone that follows the city it names.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allZones,
  findZones,
  isUnsetZone,
  listedZone,
  OTHER_ZONES,
  US_ZONES,
  ZonePicker,
  zoneForProfile,
  zoneLabel,
} from './ZonePicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const valid = (z: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

describe('the lists', () => {
  it('only name real zones, once each, and the United States come first with seven', () => {
    const all = [...US_ZONES, ...OTHER_ZONES.flatMap((r) => r.zones)];
    for (const [z] of all) expect(valid(z), z).toBe(true);
    expect(new Set(all.map(([z]) => z)).size).toBe(all.length);
    expect(US_ZONES).toHaveLength(7);
    // short: a list a student reads in a glance, not four hundred names
    expect(all.length).toBeLessThan(60);
  });
  it('labels a listed zone by its city and an unlisted one city first, region after', () => {
    expect(zoneLabel('Europe/London')).toBe('London');
    expect(zoneLabel('America/New_York')).toBe('Eastern time (New York)');
    expect(zoneLabel('Europe/Lisbon')).toBe('Lisbon');
    expect(zoneLabel('America/Indiana/Indianapolis')).toBe('Indianapolis, Indiana (America)');
    expect(zoneLabel('UTC')).toBe('UTC');
  });
});

describe('findZones', () => {
  const zones = allZones();
  it('finds a place by what a student types, the ones that start with it first', () => {
    expect(zones.length).toBeGreaterThan(100);
    expect(findZones('lisb', zones)).toContain('Europe/Lisbon');
    expect(findZones('kolk', zones)[0]).toBe('Asia/Kolkata');
    expect(findZones('new york', zones)).toContain('America/New_York');
    expect(findZones('africa', zones).every((z) => z.startsWith('Africa/'))).toBe(true);
    expect(findZones('lagos', zones)).toEqual(['Africa/Lagos']);
  });
  it('gives nothing for nothing or for a place that is not one, and never more than eight', () => {
    expect(findZones('', zones)).toEqual([]);
    expect(findZones('zzzzqq', zones)).toEqual([]);
    expect(findZones('a', zones).length).toBeLessThanOrEqual(8);
  });
});

describe('zoneForProfile', () => {
  it('follows a city Orbit knows', () => {
    expect(zoneForProfile('Ithaca, NY', 'UTC', 'UTC')).toBe('America/New_York');
    expect(zoneForProfile('Austin, TX', 'America/New_York', 'America/New_York')).toBe('America/Chicago');
    expect(zoneForProfile('Ithaca, NY', 'America/New_York', 'UTC')).toBeUndefined();
  });
  it('else a zone that was never set takes the browser zone, and a chosen one stays', () => {
    expect(zoneForProfile('', 'UTC', 'America/Chicago')).toBe('America/Chicago');
    expect(zoneForProfile(undefined, 'Etc/UTC', 'America/Denver')).toBe('America/Denver');
    expect(zoneForProfile('Somewhere nice', 'UTC', 'America/Chicago')).toBe('America/Chicago');
    expect(zoneForProfile('Somewhere nice', 'America/Denver', 'America/Chicago')).toBeUndefined();
    // a browser that does not know where it is changes nothing
    expect(zoneForProfile('', 'UTC', 'UTC')).toBeUndefined();
    expect(isUnsetZone('UTC')).toBe(true);
    expect(isUnsetZone('America/New_York')).toBe(false);
  });
});

describe('the picker', () => {
  let root: Root | undefined;
  let host: HTMLDivElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
  });
  const mount = async (value: string, onChange = vi.fn()) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<ZonePicker id="tz" value={value} onChange={onChange} />));
    return onChange;
  };

  it('lists the United States first, then the other places by region, in one short list', async () => {
    await mount('America/New_York');
    const groups = [...host!.querySelectorAll('optgroup')].map((g) => g.label);
    expect(groups[0]).toBe('United States');
    expect(groups.slice(1)).toEqual(OTHER_ZONES.map((r) => r.region));
    expect(host!.querySelectorAll('option').length).toBeLessThan(60);
    expect(host!.textContent).not.toMatch(/[—–!]/);
  });

  it('a zone that was never set asks to be chosen, and a saved one outside the list shows as itself', async () => {
    await mount('UTC');
    expect(host!.querySelector('option')!.textContent).toBe('Choose your time zone');
    act(() => root?.unmount());
    host?.remove();
    await mount('Atlantic/Reykjavik');
    expect(host!.querySelector('option')!.textContent).toMatch(/^Reykjavik/);
  });

  it('shows the zone a browser in Michigan reports, America/Detroit, as Eastern time, and changes nothing by it', async () => {
    const onChange = await mount('America/Detroit');
    expect(host!.querySelector('select')!.value).toBe('America/New_York');
    expect(host!.querySelector('select')!.selectedOptions[0]!.textContent).toBe('Eastern time (New York)');
    // no extra first option for it
    expect(host!.querySelectorAll('option').length).toBe(
      US_ZONES.length + OTHER_ZONES.reduce((n, r) => n + r.zones.length, 0),
    );
    expect(onChange).not.toHaveBeenCalled();
    for (const z of ['US/Pacific', 'America/Indiana/Indianapolis', 'Asia/Calcutta'])
      expect(listedZone(z), z).not.toBe(z);
    expect(listedZone('Atlantic/Reykjavik')).toBe('Atlantic/Reykjavik');
  });

  it('search finds any place, and picking it sets the zone', async () => {
    const onChange = await mount('America/New_York');
    expect(host!.querySelector('[data-testid="zone-search"]')).toBeNull();
    await act(async () => host!.querySelector<HTMLElement>('[data-testid="zone-search-open"]')!.click());
    const input = host!.querySelector<HTMLInputElement>('[data-testid="zone-search"] input')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, 'reykja');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (let i = 0; i < 10; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    const option = document.querySelector<HTMLElement>('[data-testid="suggest-option"]');
    expect(option?.textContent).toContain('Reykjavik');
    await act(async () => option!.click());
    expect(onChange).toHaveBeenCalledWith('Atlantic/Reykjavik');
    expect(host!.querySelector('[data-testid="zone-search"]')).toBeNull();
  });
});
