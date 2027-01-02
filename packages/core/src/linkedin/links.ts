/** Where someone's LinkedIn pages are, from the last part of their profile's address. */
export function linkedinActivityUrl(slug: string): string {
  return `https://www.linkedin.com/in/${slug}/recent-activity/all/`;
}
export function linkedinProfileUrl(slug: string): string {
  return `https://www.linkedin.com/in/${slug}/`;
}
export function linkedinMessageUrl(slug: string): string {
  return `https://www.linkedin.com/messaging/compose/?recipient=${encodeURIComponent(slug)}`;
}
