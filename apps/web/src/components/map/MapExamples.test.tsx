import type { Person } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { exampleQueries, MapExamples, shortSchool, topCompanies } from './MapExamples';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = (org: string | undefined) => ({ currentOrganizationRaw: org }) as Person;

describe('map examples', () => {
  it('picks the companies the student knows the most people at, and never a place that is no company', () => {
    const people = [
      ...Array(4).fill(at('Stripe')),
      ...Array(3).fill(at('Google')),
      ...Array(9).fill(at('Independent')),
      ...Array(8).fill(at('Stealth AI Startup')),
      ...Array(2).fill(at('Figma')),
      at('Ramp'),
      at(undefined),
    ];
    expect(topCompanies(people)).toEqual(['Stripe', 'Google', 'Figma']);
  });

  it('words each search the way a person would type it, with the school when the student has one', () => {
    expect(exampleQueries(['Stripe', 'Google', 'Figma'], 'Cornell').map((q) => q.text)).toEqual([
      'People at Stripe',
      'Engineers at Google',
      'Cornell alumni at Figma',
    ]);
    expect(exampleQueries(['Stripe']).map((q) => q.text)).toEqual([
      'People at Stripe',
      'Recruiters at Stripe',
    ]);
    expect(exampleQueries([])).toEqual([]);
  });

  it('says a long school name the short way a person would type it', () => {
    expect(shortSchool('University of California, Berkeley')).toBe('Berkeley');
    expect(shortSchool('The University of Texas at Austin')).toBe('University of Texas at Austin');
    expect(shortSchool('Cornell')).toBe('Cornell');
    expect(exampleQueries(['Stripe', 'Google', 'UCLA'], 'University of California, Berkeley')[2]?.text).toBe(
      'Berkeley alumni at UCLA',
    );
  });

  it('runs a tapped search and hands the box to the student for a name', async () => {
    const onTry = vi.fn();
    const onName = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <MapExamples queries={exampleQueries(['Stripe', 'Google'])} onTry={onTry} onName={onName} />,
      );
    });
    const click = async (el: Element | null | undefined) => {
      await act(async () => {
        el?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    };
    await click(host.querySelectorAll('[data-testid="map-example"]')[1]);
    expect(onTry).toHaveBeenCalledWith('Engineers at Google');
    await click(host.querySelector('[data-testid="map-example-name"]'));
    expect(onName).toHaveBeenCalledTimes(1);
    expect(host.textContent ?? '').not.toMatch(/[—!]/);
    await act(async () => root.unmount());
    host.remove();
  });
});
