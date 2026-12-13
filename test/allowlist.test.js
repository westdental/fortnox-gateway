import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterQuery, resolveEndpoint } from '../src/allowlist.js';

test('allows every required read resource', () => {
  const paths = [
    '/3/supplierinvoices',
    '/3/supplierinvoices/101',
    '/3/supplierinvoicefileconnections',
    '/3/supplierinvoicepayments',
    '/3/supplierinvoicepayments/7',
    '/3/suppliers',
    '/3/suppliers/42',
    '/3/vouchers',
    '/3/vouchers/A/12',
    '/3/archive',
    '/3/companyinformation',
  ];
  for (const path of paths) {
    assert.ok(resolveEndpoint(path), `${path} should be allowed`);
  }
});

test('rejects anything outside the allowlist', () => {
  const paths = [
    '/3/customers',
    '/3/invoices',
    '/3/projects',
    '/3/supplierinvoices/1/payments',
    '/3/../secrets',
    '/2/supplierinvoices',
    '/3/archive/../../etc/passwd',
    '',
  ];
  for (const path of paths) {
    assert.equal(resolveEndpoint(path), null, `${path} must be rejected`);
  }
});

test('query filter keeps known keys and drops unknown ones', () => {
  const endpoint = resolveEndpoint('/3/supplierinvoices');
  const input = new URLSearchParams({
    filter: 'unpaid',
    lastmodified: '2026-01-01',
    limit: '100',
    arbitrary: 'drop-me',
    access_token: 'drop-me-too',
  });
  const filtered = filterQuery(input, endpoint.params);
  assert.equal(filtered.get('filter'), 'unpaid');
  assert.equal(filtered.get('lastmodified'), '2026-01-01');
  assert.equal(filtered.get('limit'), '100');
  assert.equal(filtered.get('arbitrary'), null);
  assert.equal(filtered.get('access_token'), null);
});
