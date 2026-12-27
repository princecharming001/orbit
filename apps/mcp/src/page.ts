const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The few plain pages this address shows a person: a sign-in that expired or failed. */
export function page(title: string, text: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)} | Orbit</title><meta name="robots" content="noindex"><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;
place-content:center;padding:24px;text-align:center}h1{font-size:22px;font-weight:600;margin:0 0 8px}
p{margin:0;max-width:36ch;opacity:.7}</style></head><body><h1>${esc(title)}</h1><p>${esc(text)}</p></body></html>`;
}
