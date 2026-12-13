import { GatewayError } from './errors.js';

const MAX_ATTEMPTS = 3;
const MAX_DELAY_MS = 8000;

/**
 * GET a Fortnox resource with bounded retries on 429. Honours Retry-After
 * when Fortnox sends it, otherwise exponential backoff with jitter.
 */
export async function apiGet({
  url,
  accessToken,
  tenantId,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  baseDelayMs = 400,
  attempts = MAX_ATTEMPTS,
}) {
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  if (tenantId) headers.TenantId = String(tenantId);

  let lastResponse = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, { method: 'GET', headers });
    } catch (err) {
      throw new GatewayError(502, 'FORTNOX_UNREACHABLE', `Could not reach Fortnox: ${err.message}`);
    }

    if (response.status !== 429) return response;
    lastResponse = response;

    if (attempt < attempts - 1) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, MAX_DELAY_MS)
        : Math.min(baseDelayMs * 2 ** attempt + Math.random() * 100, MAX_DELAY_MS);
      await sleep(delay);
    }
  }
  return lastResponse;
}

export async function readBody(response) {
  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
  if (contentType.includes('application/json')) {
    try {
      return { buffer, contentType, json: JSON.parse(buffer.toString('utf8')) };
    } catch {
      return { buffer, contentType, json: null };
    }
  }
  return { buffer, contentType, json: null };
}
