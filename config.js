// Where BeStill's API lives.
// Empty means "this same site" (the Cloudflare Worker serves both the pages and the API).
// When the pages are hosted somewhere else, scripts/publish-pages.mjs sets this to the Worker's address.
export const API_BASE = 'https://still-journal.extradeadfred.workers.dev';

export function apiUrl(path) {
  const clean = path.replace(/^\//, '');
  return API_BASE ? `${API_BASE.replace(/\/$/, '')}/${clean}` : clean;
}
