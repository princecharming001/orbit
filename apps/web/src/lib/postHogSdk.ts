/**
 * PostHog's own code, with everything but plain counting switched off. In a file of its own so it is downloaded only
 * by a build with a key, after the first page, for someone who is counted (lib/analytics.ts asks for it). The "no
 * external" build never adds a script of its own to the page, so the page's script rule stays "this site only".
 */
import posthog, { type CaptureResult } from 'posthog-js/dist/module.slim.no-external';

export type { CaptureResult };

export function openPostHog(
  key: string,
  host: string,
  beforeSend: (e: CaptureResult | null) => CaptureResult | null,
  /** the signed-in account, when that is known before anything is sent */
  accountId?: string,
) {
  // A new tab starts as the account itself: a random id in every tab, joined to them each time, would run a person
  // into PostHog's limit of ids. A tab that was a visitor's keeps that id's events, joined once.
  posthog.init(key, {
    api_host: host,
    ...(accountId ? { bootstrap: { distinctID: accountId, isIdentifiedID: true } } : {}),
    before_send: beforeSend,
    // nothing by itself: only what lib/analytics.ts asks for
    autocapture: false,
    rageclick: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_performance: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_surveys_automatic_display: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    opt_in_site_apps: false,
    disable_external_dependency_loading: true,
    // no feature flags and no settings read from PostHog: the counts are the only requests
    advanced_disable_flags: true,
    // only signed-in students become a person, by Orbit's id alone; what is kept here goes when the tab closes
    person_profiles: 'identified_only',
    persistence: 'sessionStorage',
    save_referrer: false,
    save_campaign_params: false,
    respect_dnt: true,
    ip: false,
  });
  return posthog;
}
