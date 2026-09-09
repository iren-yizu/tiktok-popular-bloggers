import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import * as cache from './tikhub-sec-user-id-cache.mjs';

const { readSecUserIds, writeSecUserIds } = cache;

test('sec_user_id cache returns an empty Map when its file is missing', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  assert.deepEqual(await readSecUserIds(path.join(directory, 'missing.json')), new Map());
});

test('sec_user_id cache writes nested directories atomically and preserves mappings', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, 'nested', 'tikhub-sec-user-ids.json');
  const mappings = new Map([['example.account', 'sec-example']]);

  await writeSecUserIds(cachePath, mappings);
  await writeSecUserIds(cachePath, new Map([['replacement.account', 'sec-replacement']]));

  assert.deepEqual(await readSecUserIds(cachePath), new Map([['replacement.account', 'sec-replacement']]));
  assert.deepEqual(await readdir(path.dirname(cachePath)), ['tikhub-sec-user-ids.json']);
  assert.deepEqual(JSON.parse(await readFile(cachePath, 'utf8')), { 'replacement.account': 'sec-replacement' });
});

test('sec_user_id cache wraps write failures without exposing mappings', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, 'tikhub-sec-user-ids.json');
  await mkdir(cachePath);

  await assert.rejects(
    () => writeSecUserIds(cachePath, new Map([['private.account', 'sec-private-value']])),
    (error) => (
      error instanceof cache.SecUserIdCacheWriteError
      && !error.message.includes('sec-private-value')
    ),
  );
  assert.deepEqual(await readdir(directory), ['tikhub-sec-user-ids.json']);
});

test('sec_user_id cache reports invalid JSON without exposing its contents', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, 'tikhub-sec-user-ids.json');
  await writeFile(cachePath, '{not-json-sec-sensitive-value');

  await assert.rejects(
    () => readSecUserIds(cachePath),
    (error) => /Could not read TikHub user cache/.test(error.message) && !error.message.includes('sec-sensitive-value'),
  );
});

test('sec_user_id cache rejects invalid mapping values and trims valid ones', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, 'tikhub-sec-user-ids.json');

  for (const value of ['', null, 42]) {
    await writeFile(cachePath, JSON.stringify({ 'invalid.account': value }));
    await assert.rejects(() => readSecUserIds(cachePath), /expected a non-empty string/);
  }
  await writeFile(cachePath, JSON.stringify({ 'trimmed.account': '  sec-trimmed  ' }));
  assert.deepEqual(await readSecUserIds(cachePath), new Map([['trimmed.account', 'sec-trimmed']]));
});

test('sec_user_id cache rejects invalid mappings before creating files', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tikhub-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  for (const [name, value] of [['object', {}], ['whitespace', '  '], ['number', 7]]) {
    const cacheDirectory = path.join(directory, name);
    const cachePath = path.join(cacheDirectory, 'tikhub-sec-user-ids.json');
    await mkdir(cacheDirectory);
    await assert.rejects(
      () => writeSecUserIds(cachePath, new Map([['invalid.account', value]])),
      (error) => error instanceof cache.SecUserIdCacheWriteError,
    );
    assert.deepEqual(await readdir(cacheDirectory), []);
  }
});
