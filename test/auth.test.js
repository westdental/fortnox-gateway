import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TokenManager } from '../src/auth.js';
import { normalizeConfig } from '../src/config.js';
import { GatewayError } from '../src/errors.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeConfig(companyOverrides = {}) {
  return normalizeConfig({
    host: '127.0.0.1',
    port: 4711,
    tokenSkewMs: 300_000,
    companies: [
      {
        id: 'test-co',
        name: 'Test Company AB',
        tenantId: '12345',
        mode: 'authorization_code',
        ...companyOverrides,
      },
    ],
  });
}

function makeCredentials(overrides = {}) {
  const state = { refreshToken: 'refresh-1', saved: [] };
  return {
    state,
    getClientId: () => 'client-id',
    getClientSecret: () => 'client-secret',
    async getRefreshToken() {
      return state.refreshToken;
    },
    async setRefreshToken(_companyId, token) {
      state.refreshToken = token;
      state.saved.push(token);
    },
    ...overrides,
  };
}

function tokenResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('ten concurrent calls trigger exactly one refresh', async () => {
  const config = makeConfig();
  const company = config.companies[0];
  const credentials = makeCredentials();
  let calls = 0;

  const manager = new TokenManager({
    config,
    credentials,
    now: () => 1_000,
    fetchImpl: async () => {
      calls += 1;
      await delay(20);
      return tokenResponse({ access_token: 'access-1', expires_in: 3600, refresh_token: 'refresh-2' });
    },
  });

  const tokens = await Promise.all(
    Array.from({ length: 10 }, () => manager.getAccessToken(company)),
  );

  assert.equal(calls, 1, 'single-flight must collapse concurrent refreshes');
  assert.deepEqual(new Set(tokens), new Set(['access-1']));
  assert.equal(credentials.state.refreshToken, 'refresh-2', 'rotated refresh token is stored');
});

test('cached token is reused until the skew window', async () => {
  const config = makeConfig();
  const company = config.companies[0];
  const credentials = makeCredentials();
  let now = 1_000_000;
  let calls = 0;

  const manager = new TokenManager({
    config,
    credentials,
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return tokenResponse({ access_token: `access-${calls}`, expires_in: 3600, refresh_token: `refresh-${calls + 1}` });
    },
  });

  assert.equal(await manager.getAccessToken(company), 'access-1');
  now += 3600_000 - 300_001;
  assert.equal(await manager.getAccessToken(company), 'access-1');
  now += 2;
  assert.equal(await manager.getAccessToken(company), 'access-2', 'refreshed inside the 5 minute skew');
  assert.equal(calls, 2);
});

test('refresh sends the rotated token, never the original', async () => {
  const config = makeConfig();
  const company = config.companies[0];
  const credentials = makeCredentials();
  const bodies = [];

  const manager = new TokenManager({
    config,
    credentials,
    now: () => 1_000,
    fetchImpl: async (_url, init) => {
      bodies.push(new URLSearchParams(init.body));
      return tokenResponse({ access_token: 'a', expires_in: 3600, refresh_token: 'refresh-2' });
    },
  });

  await manager.refresh(company);
  await manager.refresh(company);

  assert.equal(bodies[0].get('grant_type'), 'refresh_token');
  assert.equal(bodies[0].get('refresh_token'), 'refresh-1');
  assert.equal(bodies[1].get('refresh_token'), 'refresh-2');
});

test('an expired or revoked grant gives a clear TOKEN_EXPIRED error', async () => {
  const config = makeConfig();
  const company = config.companies[0];

  const manager = new TokenManager({
    config,
    credentials: makeCredentials(),
    now: () => 1_000,
    fetchImpl: async () => tokenResponse({ error: 'invalid_grant', error_description: 'Invalid refresh token' }, 400),
  });

  await assert.rejects(
    () => manager.getAccessToken(company),
    (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.status, 401);
      assert.equal(error.code, 'TOKEN_EXPIRED');
      assert.match(error.message, /system administrator/);
      assert.match(error.message, /\/oauth\/authorize\/test-co/);
      return true;
    },
  );
});

test('missing refresh token explains how to authorize the company', async () => {
  const config = makeConfig();
  const company = config.companies[0];
  const credentials = makeCredentials();
  credentials.getRefreshToken = async () => null;

  const manager = new TokenManager({
    config,
    credentials,
    now: () => 1_000,
    fetchImpl: async () => {
      throw new Error('must not be called');
    },
  });

  await assert.rejects(
    () => manager.getAccessToken(company),
    (error) => error.code === 'TOKEN_EXPIRED' && /\/oauth\/authorize\/test-co/.test(error.message),
  );
});

test('client_credentials mode sends TenantId and no refresh token', async () => {
  const config = makeConfig({ mode: 'client_credentials' });
  const company = config.companies[0];
  let seen = null;

  const manager = new TokenManager({
    config,
    credentials: makeCredentials({ getRefreshToken: async () => null }),
    now: () => 1_000,
    fetchImpl: async (_url, init) => {
      seen = init;
      return tokenResponse({ access_token: 'cc-token', expires_in: 3600 });
    },
  });

  assert.equal(await manager.getAccessToken(company), 'cc-token');
  assert.equal(seen.headers.TenantId, '12345');
  assert.equal(new URLSearchParams(seen.body).get('grant_type'), 'client_credentials');
});

test('missing client credentials is reported before any network call', async () => {
  const config = makeConfig();
  const manager = new TokenManager({
    config,
    credentials: makeCredentials({ getClientId: () => null, getClientSecret: () => null }),
    now: () => 1_000,
    fetchImpl: async () => {
      throw new Error('must not be called');
    },
  });

  await assert.rejects(
    () => manager.getAccessToken(config.companies[0]),
    (error) => error.code === 'CLIENT_CREDENTIALS_MISSING',
  );
});
