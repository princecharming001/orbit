/**
 * The time zone choice in Settings, Profile (audit PL-41). Seven zones in the United States come first, by the names
 * students use; then a short list of the other places students are, by region; and for anywhere else a search, so no
 * one scrolls past four hundred names. `zoneForProfile` is how the profile's zone follows the city it names.
 */
import { zoneFromPlace } from '@orbit/core';
import { useState } from 'react';
import { Select } from '../../ui';
import { Suggest } from '../../ui/Suggest';

export const US_ZONES: [string, string][] = [
  ['America/New_York', 'Eastern time (New York)'],
  ['America/Chicago', 'Central time (Chicago)'],
  ['America/Denver', 'Mountain time (Denver)'],
  ['America/Phoenix', 'Arizona (Phoenix)'],
  ['America/Los_Angeles', 'Pacific time (Los Angeles)'],
  ['America/Anchorage', 'Alaska (Anchorage)'],
  ['Pacific/Honolulu', 'Hawaii (Honolulu)'],
];

/** The other places students are, by region: a short list, with a search for the rest. */
export const OTHER_ZONES: { region: string; zones: [string, string][] }[] = [
  {
    region: 'Canada and Mexico',
    zones: [
      ['America/Toronto', 'Toronto'],
      ['America/Vancouver', 'Vancouver'],
      ['America/Edmonton', 'Edmonton'],
      ['America/Winnipeg', 'Winnipeg'],
      ['America/Halifax', 'Halifax'],
      ['America/Mexico_City', 'Mexico City'],
    ],
  },
  {
    region: 'Europe',
    zones: [
      ['Europe/London', 'London'],
      ['Europe/Dublin', 'Dublin'],
      ['Europe/Lisbon', 'Lisbon'],
      ['Europe/Paris', 'Paris'],
      ['Europe/Madrid', 'Madrid'],
      ['Europe/Berlin', 'Berlin'],
      ['Europe/Amsterdam', 'Amsterdam'],
      ['Europe/Zurich', 'Zurich'],
      ['Europe/Rome', 'Rome'],
      ['Europe/Athens', 'Athens'],
      ['Europe/Istanbul', 'Istanbul'],
    ],
  },
  {
    region: 'Asia and the Middle East',
    zones: [
      ['Asia/Dubai', 'Dubai'],
      ['Asia/Jerusalem', 'Tel Aviv'],
      ['Asia/Karachi', 'Karachi'],
      ['Asia/Kolkata', 'India (Kolkata)'],
      ['Asia/Dhaka', 'Dhaka'],
      ['Asia/Bangkok', 'Bangkok'],
      ['Asia/Singapore', 'Singapore'],
      ['Asia/Hong_Kong', 'Hong Kong'],
      ['Asia/Shanghai', 'China (Shanghai)'],
      ['Asia/Seoul', 'Seoul'],
      ['Asia/Tokyo', 'Tokyo'],
    ],
  },
  {
    region: 'Africa',
    zones: [
      ['Africa/Cairo', 'Cairo'],
      ['Africa/Lagos', 'Lagos'],
      ['Africa/Nairobi', 'Nairobi'],
      ['Africa/Johannesburg', 'Johannesburg'],
    ],
  },
  {
    region: 'Australia and New Zealand',
    zones: [
      ['Australia/Sydney', 'Sydney'],
      ['Australia/Melbourne', 'Melbourne'],
      ['Australia/Perth', 'Perth'],
      ['Pacific/Auckland', 'Auckland'],
    ],
  },
  {
    region: 'South America',
    zones: [
      ['America/Sao_Paulo', 'São Paulo'],
      ['America/Argentina/Buenos_Aires', 'Buenos Aires'],
      ['America/Bogota', 'Bogotá'],
      ['America/Santiago', 'Santiago'],
      ['America/Lima', 'Lima'],
    ],
  },
];

const LISTED = new Map<string, string>([...US_ZONES, ...OTHER_ZONES.flatMap((r) => r.zones)]);

/** UTC and its look-alikes: what a computer reports when it was never told where it is. */
export const isUnsetZone = (z: string | undefined): boolean => !z || /^(?:utc|gmt|etc\/.*)$/i.test(z);

/** "London (Europe)" rather than "Europe/London": the city first, the way people look for it. */
export function zoneLabel(z: string): string {
  const listed = LISTED.get(z);
  if (listed) return listed;
  const parts = z.split('/');
  if (parts.length < 2) return z.replace(/_/g, ' ');
  const city = parts.slice(1).reverse().join(', ').replace(/_/g, ' ');
  return `${city} (${parts[0]!.replace(/_/g, ' ')})`;
}

/** Every zone this browser knows plus the listed ones (a browser may know India as "Calcutta"), for the search. */
export function allZones(): string[] {
  let known: string[] = [];
  try {
    known =
      (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ??
      [];
  } catch {}
  return [...new Set([...LISTED.keys(), ...known])];
}

/** The zones matching what was typed, by city or region, best first: a name that starts with it before one that has it inside. */
export function findZones(query: string, zones: string[] = allZones(), limit = 8): string[] {
  const words = query
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (!words.length) return [];
  const scored: [number, string][] = [];
  for (const z of zones) {
    const label = zoneLabel(z).toLowerCase();
    const id = z.toLowerCase().replace(/_/g, ' ');
    if (!words.every((w) => label.includes(w) || id.includes(w))) continue;
    scored.push([label.startsWith(words[0]!) ? 0 : 1, z]);
  }
  return scored
    .sort((a, b) => a[0] - b[0] || zoneLabel(a[1]).localeCompare(zoneLabel(b[1])))
    .slice(0, limit)
    .map(([, z]) => z);
}

/**
 * The zone the profile should have, or undefined to leave it: the zone of the city it names when Orbit knows the city
 * ("Ithaca, NY" is Eastern), else the browser's own when the saved one was never set (UTC), else as it is.
 */
export function zoneForProfile(
  city: string | undefined,
  current: string | undefined,
  host: string | undefined,
): string | undefined {
  const known = zoneFromPlace(city);
  if (known) return known === current ? undefined : known;
  if (isUnsetZone(current) && host && !isUnsetZone(host)) return host;
  return undefined;
}

export function ZonePicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (zone: string) => void;
}) {
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  return (
    <div data-testid="zone-picker">
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="w-full">
        {/* a saved zone that is in none of the lists (or was never set) shows as itself, first */}
        {!LISTED.has(value) && (
          <option value={value}>{isUnsetZone(value) ? 'Choose your time zone' : zoneLabel(value)}</option>
        )}
        <optgroup label="United States">
          {US_ZONES.map(([z, l]) => (
            <option key={z} value={z}>
              {l}
            </option>
          ))}
        </optgroup>
        {OTHER_ZONES.map((r) => (
          <optgroup key={r.region} label={r.region}>
            {r.zones.map(([z, l]) => (
              <option key={z} value={z}>
                {l}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
      {searching ? (
        <div className="mt-2" data-testid="zone-search">
          <Suggest
            value={q}
            onChange={setQ}
            minChars={2}
            placeholder="A city or country"
            aria-label="Search every time zone"
            suggest={(text) => findZones(text).map((z) => ({ value: zoneLabel(z), data: z }))}
            onPick={(s) => {
              onChange(s.data as string);
              setQ('');
              setSearching(false);
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          className="mt-1.5 text-[12.5px] text-ink-3 underline underline-offset-2 hover:text-ink"
          onClick={() => setSearching(true)}
          data-testid="zone-search-open"
        >
          Not in the list? Search all places
        </button>
      )}
    </div>
  );
}
