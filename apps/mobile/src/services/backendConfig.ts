/** @file Validates development and built-in API origins for native and web clients. */

/** Trim trailing slashes and reject non-HTTP URLs, embedded credentials, queries, or fragments. */
function normalizeBackendUrl(value: string) {
  const cleaned = value.trim().replace(/\/+$/, '');
  const parsed = new URL(cleaned);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Enter an HTTP or HTTPS server address without a password, query, or fragment.');
  return cleaned;
}

/**
 * Prefer a development override, otherwise require a configured native or web service origin.
 */
export function resolveBackendUrl(developmentUrl: string, serviceOrigin?: string) {
  if (developmentUrl.trim()) return normalizeBackendUrl(developmentUrl);
  if (serviceOrigin) return normalizeBackendUrl(serviceOrigin);
  throw new Error('Little Say’s service is not configured in this build. Please install an updated version.');
}
