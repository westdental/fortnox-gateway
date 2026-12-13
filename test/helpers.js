import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizeConfig } from '../src/config.js';
import { createGateway } from '../src/server.js';

export const BOT_KEY = 'fng_test_bot_key_0123456789';

export function testConfig(overrides = {}) {
  const base = {
    host: '127.0.0.1',
    port: 0,
    rateLimit: { perMinute: 300, windowMs: 60_000 },
    auditPath: join(tmpdir(), `fortnox-audit-${process.pid}-${Math.random().toString(16).slice(2)}.jsonl`),
    companies: [
      {
        id: 'test-co',
        name: 'Test Company AB',
        tenantId: '12345',
        mode: 'authorization_code',
        scopes: 'companyinformation supplierinvoice',
      },
    ],
    bots: [
      {
        id: 'test-bot',
        sha256: createHash('sha256').update(BOT_KEY).digest('hex'),
        enabled: true,
      },
    ],
  };
  return normalizeConfig({ ...base, ...overrides });
}

export function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function stubTokenManager() {
  return {
    async getAccessToken() {
      return 'test-access-token';
    },
    buildAuthorizeUrl() {
      return { url: 'https://example.invalid/oauth', verifier: 'verifier' };
    },
    async exchangeAuthorizationCode() {
      return 'test-access-token';
    },
  };
}

export async function startGateway(options = {}) {
  const config = options.config ?? testConfig();
  const entries = [];
  const audit = options.audit ?? { write: (entry) => entries.push(entry) };
  const calls = [];

  const fetchImpl =
    options.fetchImpl ??
    (async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ CompanyInformation: { DatabaseNumber: 12345 } });
    });

  const gateway = createGateway({
    config,
    fetchImpl,
    audit,
    sleep: async () => {},
    tokenManager: options.tokenManager ?? stubTokenManager(),
    credentials: options.credentials,
  });

  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  const { port } = gateway.server.address();

  return {
    gateway,
    config,
    entries,
    calls,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => gateway.server.close(resolve)),
  };
}

export async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { response, body };
}
