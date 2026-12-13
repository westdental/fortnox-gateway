import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const SRC = join(import.meta.dirname, '..', 'src');
const WRITE_METHOD = /['"](POST|PUT|PATCH|DELETE)['"]/g;

test('the only non-GET request is the OAuth token exchange', () => {
  const files = readdirSync(SRC).filter((file) => file.endsWith('.js'));
  const hits = [];

  for (const file of files) {
    const source = readFileSync(join(SRC, file), 'utf8');
    for (const match of source.matchAll(WRITE_METHOD)) {
      hits.push({ file, method: match[1] });
    }
  }

  assert.deepEqual(hits, [{ file: 'auth.js', method: 'POST' }], 'unexpected write method in source');
});

test('no write verb appears in a fetch call outside auth.js', () => {
  const files = readdirSync(SRC).filter((file) => file.endsWith('.js'));
  for (const file of files) {
    if (file === 'auth.js') continue;
    const source = readFileSync(join(SRC, file), 'utf8');
    assert.ok(!/method:\s*(POST|PUT|PATCH|DELETE)/i.test(source), `${file} must only use GET`);
  }
});
