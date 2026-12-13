import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Append-only JSON Lines read log. One line per proxied call:
 * { ts, bot, company, endpoint, path, status, rows, ms }
 */
export function createAuditLog(path) {
  mkdirSync(dirname(path), { recursive: true });
  return {
    path,
    write(entry) {
      appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    },
  };
}

/**
 * Best-effort row count for a JSON API payload. Fortnox wraps collections in
 * a named property, e.g. { MetaInformation: {...}, SupplierInvoices: [...] }.
 */
export function countRows(payload) {
  if (Array.isArray(payload)) return payload.length;
  if (!payload || typeof payload !== 'object') return null;
  for (const value of Object.values(payload)) {
    if (Array.isArray(value)) return value.length;
  }
  return null;
}
