'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { downloadAll } = require('../src/lib/downloader');
const { AuthError } = require('../src/lib/client');
const { makeNode, fakeAmazon, connected, tempDir } = require('./helpers');

async function run(amazon, nodes, destination, options = {}) {
  return downloadAll({ client: await connected(amazon), nodes, destination, layout: 'flat', retryBaseMs: 1, ...options });
}
const read = (...parts) => fs.readFile(path.join(...parts), 'utf8');
const visible = async (dir) => (await fs.readdir(dir)).filter((n) => !n.startsWith('.')).sort();

test('downloads files, keeps the date taken, and skips them next time', async (t) => {
  const dir = await tempDir(t);
  const nodes = [makeNode('1', 'a.jpg'), makeNode('2', 'a.jpg'), makeNode('3', 'b.jpg')];
  const amazon = fakeAmazon(nodes);
  const first = await run(amazon, nodes, dir);
  assert.equal(first.downloaded, 3);
  assert.equal(first.bytes, first.totalBytes);
  assert.deepEqual(await visible(dir), ['a (2).jpg', 'a.jpg', 'b.jpg']);
  assert.equal(await read(dir, 'a (2).jpg'), 'body of 2');
  assert.equal((await fs.stat(path.join(dir, 'b.jpg'))).mtime.toISOString(), '2019-02-03T04:05:06.000Z');

  const second = await run(amazon, nodes, dir, { layout: 'date' });
  assert.equal(second.skipped, 3);
  assert.equal(amazon.downloads.get('1'), 1);
});

test('fetches a file again if it was deleted locally', async (t) => {
  const dir = await tempDir(t);
  const nodes = [makeNode('1', 'a.jpg')];
  const amazon = fakeAmazon(nodes);
  await run(amazon, nodes, dir);
  await fs.rm(path.join(dir, 'a.jpg'));
  assert.equal((await run(amazon, nodes, dir)).downloaded, 1);
  assert.equal(await read(dir, 'a.jpg'), 'body of 1');
});

test('never overwrites a different file, and adopts an identical one', async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'a.jpg'), 'my own file');
  await fs.writeFile(path.join(dir, 'b.jpg'), 'body of 2');
  const nodes = [makeNode('1', 'a.jpg'), makeNode('2', 'b.jpg')];
  const amazon = fakeAmazon(nodes);
  const result = await run(amazon, nodes, dir);
  assert.equal(await read(dir, 'a.jpg'), 'my own file');
  assert.equal(await read(dir, 'a (1).jpg'), 'body of 1');
  assert.equal(result.skipped, 1);
  assert.equal(amazon.downloads.has('2'), false);
});

test('retries corrupt and stalled transfers', async (t) => {
  const dir = await tempDir(t);
  const nodes = [makeNode('1', 'a.jpg'), makeNode('2', 'b.jpg')];
  const amazon = fakeAmazon(nodes, {
    onDownload: (id, nth) => {
      if (nth > 1) return null;
      return id === '1' ? new Response('BODY OF 1') : new Response(new ReadableStream({}));
    },
  });
  const result = await run(amazon, nodes, dir, { stallMs: 100 });
  assert.equal(result.downloaded, 2);
  assert.equal(result.bytes, result.totalBytes);
  assert.equal(await read(dir, 'a.jpg'), 'body of 1');
});

test('one bad file does not stop the rest and leaves nothing partial', async (t) => {
  const dir = await tempDir(t);
  const nodes = [makeNode('1', 'a.jpg'), makeNode('2', 'b.jpg')];
  const amazon = fakeAmazon(nodes, { onDownload: (id) => (id === '1' ? new Response('', { status: 404 }) : null) });
  const result = await run(amazon, nodes, dir);
  assert.equal(result.failed, 1);
  assert.equal(result.downloaded, 1);
  assert.deepEqual(await visible(dir), ['b.jpg']);
  assert.match(await read(result.errorFile), /a\.jpg.*404/);
});

test('an expired sign-in stops the run', async (t) => {
  const dir = await tempDir(t);
  const nodes = Array.from({ length: 50 }, (_, i) => makeNode(`${i}`, `${i}.jpg`));
  const amazon = fakeAmazon(nodes, { onDownload: () => new Response('', { status: 401 }) });
  await assert.rejects(run(amazon, nodes, dir), AuthError);
  assert.ok(amazon.downloads.size <= 4);
});

test('stopping keeps finished files and the next run resumes', async (t) => {
  const dir = await tempDir(t);
  const nodes = Array.from({ length: 20 }, (_, i) => makeNode(`${i}`, `${i}.jpg`));
  const amazon = fakeAmazon(nodes);
  const stop = new AbortController();
  const first = await run(amazon, nodes, dir, {
    signal: stop.signal, concurrency: 1, onProgress: (s) => { if (s.downloaded >= 5) stop.abort(); },
  });
  assert.equal(first.cancelled, true);
  assert.equal(first.downloaded, 5);
  const second = await run(amazon, nodes, dir);
  assert.equal(second.skipped, 5);
  assert.equal(second.downloaded, 15);
});

test('refuses to start when the drive is too full', async (t) => {
  const dir = await tempDir(t);
  const node = makeNode('1', 'a.jpg');
  node.contentProperties.size = 1e17;
  await assert.rejects(run(fakeAmazon([node]), [node], dir), /Not enough space/);
});

test('does not keep downloaded data in memory', async (t) => {
  const { setFlagsFromString } = require('node:v8');
  setFlagsFromString('--expose-gc');
  const gc = require('node:vm').runInNewContext('gc');
  const dir = await tempDir(t);
  const MB = 1024 * 1024;
  const nodes = Array.from({ length: 150 }, (_, i) => makeNode(`${i}`, `${i}.jpg`, '', { contentProperties: { size: MB } }));
  const amazon = fakeAmazon(nodes, { onDownload: () => new Response(new Uint8Array(MB)) });
  const stop = new AbortController(); // stays alive for the whole run, as it does in the app
  gc();
  const before = process.memoryUsage().arrayBuffers;
  const result = await run(amazon, nodes, dir, { signal: stop.signal });
  assert.equal(result.downloaded, 150);
  await new Promise((resolve) => setImmediate(resolve));
  gc();
  const kept = (process.memoryUsage().arrayBuffers - before) / MB;
  assert.ok(kept < 30, `${kept.toFixed(0)} MB still held after downloading 150 MB`);
  stop.abort();
});
