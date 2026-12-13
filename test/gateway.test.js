import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_KEY, getJson, jsonResponse, startGateway, testConfig } from './helpers.js';

const AUTH = { 'x-bot-key': BOT_KEY };

test('health lists companies without secrets', async () => {
  const server = await startGateway();
  try {
    const { response, body } = await getJson(`${server.base}/health`);
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.companies, [{ id: 'test-co', name: 'Test Company AB' }]);
    assert.equal(body.bots, 1);
    assert.ok(!JSON.stringify(body).includes('sha256'));
  } finally {
    await server.close();
  }
});

test('proxies an allowlisted GET and audits bot, endpoint, rows and time', async () => {
  let seenUrl = null;
  let seenInit = null;
  const server = await startGateway({
    fetchImpl: async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return jsonResponse({
        MetaInformation: { '@TotalResources': 2 },
        SupplierInvoices: [{ GivenNumber: 1 }, { GivenNumber: 2 }],
      });
    },
  });

  try {
    const { response, body } = await getJson(
      `${server.base}/fortnox/test-co/supplierinvoices?filter=unpaid&limit=50&evil=1`,
      AUTH,
    );

    assert.equal(response.status, 200);
    assert.equal(body.SupplierInvoices.length, 2);

    assert.match(seenUrl, /^https:\/\/api\.fortnox\.se\/3\/supplierinvoices\?/);
    assert.match(seenUrl, /filter=unpaid/);
    assert.match(seenUrl, /limit=50/);
    assert.ok(!seenUrl.includes('evil=1'), 'unknown query parameter is dropped');

    assert.equal(seenInit.method, 'GET');
    assert.equal(seenInit.headers.Authorization, 'Bearer test-access-token');
    assert.equal(seenInit.headers.TenantId, '12345');

    assert.equal(server.entries.length, 1);
    const entry = server.entries[0];
    assert.equal(entry.bot, 'test-bot');
    assert.equal(entry.company, 'test-co');
    assert.equal(entry.endpoint, 'supplierinvoices');
    assert.equal(entry.status, 200);
    assert.equal(entry.rows, 2);
    assert.match(entry.ts, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    await server.close();
  }
});

test('rejects a request without a bot key and never contacts Fortnox', async () => {
  const server = await startGateway();
  try {
    const { response, body } = await getJson(`${server.base}/fortnox/test-co/supplierinvoices`);
    assert.equal(response.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
    assert.equal(server.calls.length, 0);
  } finally {
    await server.close();
  }
});

test('unknown bot key is rejected', async () => {
  const server = await startGateway();
  try {
    const { response, body } = await getJson(
      `${server.base}/fortnox/test-co/supplierinvoices`,
      { 'x-bot-key': 'not-a-real-key' },
    );
    assert.equal(response.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally {
    await server.close();
  }
});

test('a disabled bot is refused even with a valid key', async () => {
  const config = testConfig();
  config.bots[0].enabled = false;
  const server = await startGateway({ config });
  try {
    const { response, body } = await getJson(`${server.base}/fortnox/test-co/supplierinvoices`, AUTH);
    assert.equal(response.status, 403);
    assert.equal(body.error.code, 'BOT_DISABLED');
    assert.equal(server.calls.length, 0);
  } finally {
    await server.close();
  }
});

test('bot restricted to other companies cannot read this one', async () => {
  const config = testConfig();
  config.bots[0].companies = ['another-co'];
  config.companies.push({ id: 'another-co', name: 'Another AB', tenantId: null, mode: 'authorization_code' });
  const server = await startGateway({ config });
  try {
    const { response, body } = await getJson(`${server.base}/fortnox/test-co/supplierinvoices`, AUTH);
    assert.equal(response.status, 403);
    assert.equal(body.error.code, 'COMPANY_NOT_ALLOWED');
  } finally {
    await server.close();
  }
});

test('write attempts get 405 and non-allowlisted resources 403', async () => {
  const server = await startGateway();
  try {
    const post = await fetch(`${server.base}/fortnox/test-co/supplierinvoices`, { method: 'POST', headers: AUTH });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET');

    const customers = await getJson(`${server.base}/fortnox/test-co/customers`, AUTH);
    assert.equal(customers.response.status, 403);
    assert.equal(customers.body.error.code, 'ENDPOINT_NOT_ALLOWED');
    assert.equal(server.calls.length, 0, 'nothing reaches Fortnox');
  } finally {
    await server.close();
  }
});

test('unknown company is 404', async () => {
  const server = await startGateway();
  try {
    const { response, body } = await getJson(`${server.base}/fortnox/nope/supplierinvoices`, AUTH);
    assert.equal(response.status, 404);
    assert.equal(body.error.code, 'COMPANY_NOT_FOUND');
  } finally {
    await server.close();
  }
});

test('upstream 429 is retried with backoff, then passed through', async () => {
  let attempts = 0;
  const server = await startGateway({
    fetchImpl: async () => {
      attempts += 1;
      return jsonResponse({ error: 'too many requests' }, 429, { 'retry-after': '0' });
    },
  });

  try {
    const { response, body } = await getJson(`${server.base}/fortnox/test-co/suppliers`, AUTH);
    assert.equal(attempts, 3, 'two retries after the first 429');
    assert.equal(response.status, 429);
    assert.equal(body.error, 'too many requests');
    assert.equal(server.entries.at(-1).status, 429);
  } finally {
    await server.close();
  }
});

test('a 429 followed by success returns the data', async () => {
  let attempts = 0;
  const server = await startGateway({
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return jsonResponse({ error: 'slow down' }, 429);
      return jsonResponse({ Suppliers: [{ SupplierNumber: '1' }] });
    },
  });

  try {
    const { response, body } = await getJson(`${server.base}/fortnox/test-co/suppliers`, AUTH);
    assert.equal(response.status, 200);
    assert.equal(body.Suppliers.length, 1);
    assert.equal(attempts, 2);
  } finally {
    await server.close();
  }
});

test('local limit of 300 calls per minute is enforced per company', async () => {
  const config = testConfig({ rateLimit: { perMinute: 2, windowMs: 60_000 } });
  const server = await startGateway({ config });
  try {
    assert.equal((await getJson(`${server.base}/fortnox/test-co/supplierinvoices`, AUTH)).response.status, 200);
    assert.equal((await getJson(`${server.base}/fortnox/test-co/supplierinvoices`, AUTH)).response.status, 200);

    const third = await getJson(`${server.base}/fortnox/test-co/supplierinvoices`, AUTH);
    assert.equal(third.response.status, 429);
    assert.equal(third.body.error.code, 'LOCAL_RATE_LIMIT');
    assert.ok(Number(third.response.headers.get('retry-after')) >= 0);
    assert.equal(server.calls.length, 2);
  } finally {
    await server.close();
  }
});

test('binary archive responses pass through unchanged', async () => {
  const pdf = Buffer.from('%PDF-1.4 test');
  const server = await startGateway({
    fetchImpl: async () =>
      new Response(pdf, { headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="invoice.pdf"' } }),
  });

  try {
    const response = await fetch(`${server.base}/fortnox/test-co/archive?fileid=abc`, { headers: AUTH });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.match(response.headers.get('content-disposition'), /invoice\.pdf/);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString(), '%PDF-1.4 test');
    assert.equal(server.entries.at(-1).endpoint, 'archive');
    assert.equal(server.entries.at(-1).rows, null);
  } finally {
    await server.close();
  }
});

test('token errors surface as 401 with the re-authorize instructions', async () => {
  const server = await startGateway({
    tokenManager: {
      async getAccessToken() {
        const { GatewayError } = await import('../src/errors.js');
        throw new GatewayError(401, 'TOKEN_EXPIRED', 'A Fortnox system administrator must authorize it again: open /oauth/authorize/test-co.');
      },
    },
  });

  try {
    const { response, body } = await getJson(`${server.base}/fortnox/test-co/companyinformation`, AUTH);
    assert.equal(response.status, 401);
    assert.equal(body.error.code, 'TOKEN_EXPIRED');
    assert.match(body.error.message, /system administrator/);
  } finally {
    await server.close();
  }
});
