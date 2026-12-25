'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AmazonClient } = require('../src/lib/client');
const { listAll } = require('../src/lib/lister');
const { makeNode, fakeAmazon, connected } = require('./helpers');

const FILTER = 'kind:FILE';

test('lists every item of a library beyond the 9,999 limit', async () => {
  const start = Date.UTC(2015, 0, 1);
  const nodes = Array.from({ length: 25_000 }, (_, i) =>
    makeNode(`n${i}`, `${i}.jpg`, 'x', { createdDate: new Date(start + i * 3_600_000).toISOString() }));
  const result = await listAll(await connected(fakeAmazon(nodes)), FILTER);
  assert.equal(new Set(result.nodes.map((n) => n.id)).size, 25_000);
  assert.equal(result.missing, 0);
});

test('gives up instead of looping when a date range cannot be split', async () => {
  const nodes = Array.from({ length: 10_000 }, (_, i) => makeNode(`n${i}`, `${i}.jpg`, 'x'));
  await assert.rejects(listAll(await connected(fakeAmazon(nodes)), FILTER), /share one upload time/);
});

test('reports items Amazon counted but did not return', async () => {
  const client = { nodes: async ({ offset }) => ({ count: 5, data: offset ? [] : [{ id: 'a' }, { id: 'b' }] }) };
  assert.equal((await listAll(client, FILTER)).missing, 3);
});

test('retries throttling and server errors', async () => {
  const amazon = fakeAmazon([makeNode('a', 'a.jpg')], {
    onNodes: (n) => (n === 2 ? new Response('', { status: 429 }) : n === 3 ? new Response('', { status: 503 }) : null),
  });
  assert.equal((await listAll(await connected(amazon), FILTER)).nodes.length, 1);
});

test('is not connected without cookies or with an expired session', async () => {
  const make = (cookies, options) => new AmazonClient({
    site: 'com', fetch: fakeAmazon([], options).fetch, getCookies: async () => cookies, retryBaseMs: 1,
  });
  assert.equal(await make([]).connect(), false);
  assert.equal(await make([{ name: 'at-main', value: 'x' }], { onNodes: () => new Response('', { status: 401 }) }).connect(), false);
});

test('ignores a download host outside Amazon', async () => {
  assert.equal((await connected(fakeAmazon([]))).downloadUrl, 'https://download-photos.amazon.com');
});
