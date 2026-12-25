'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AmazonClient } = require('../src/lib/client');

const md5 = (data) => createHash('md5').update(data).digest('hex');

function makeNode(id, name, body = `body of ${id}`, extra = {}) {
  return {
    id, name, kind: 'FILE', parents: ['root'], createdDate: '2020-05-06T07:08:09.000Z', body,
    contentProperties: { size: Buffer.byteLength(body), md5: md5(body), contentType: 'image/jpeg', contentDate: '2019-02-03T04:05:06.000Z' },
    ...extra,
  };
}

/** In-memory Amazon that enforces the real paging limits. `onDownload(id, nth)` may return a Response. */
function fakeAmazon(nodes, { onDownload = () => {}, onNodes = () => {} } = {}) {
  const downloads = new Map();
  const calls = { nodes: 0 };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
  const fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === '/photos/all') return new Response('{"applicationId":"YXBw","downloadServiceEndpoint":"https://evil.example"}');
    if (url.pathname === '/drive/v1/nodes') {
      const override = onNodes(++calls.nodes);
      if (override) return override;
      const filters = url.searchParams.get('filters');
      if (filters === 'isRoot:true') return json({ count: 1, data: [{ id: 'root', ownerId: 'owner', isRoot: true }] });
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      if (limit > 200 || offset + limit > 9999) return json({ message: 'Offset + limit cannot be greater than 9999' }, 400);
      const range = /createdDate:\["(.+?)" TO "(.+?)"\]/.exec(filters);
      const hits = range ? nodes.filter((n) => n.createdDate >= range[1] && n.createdDate <= range[2]) : nodes;
      return json({ count: hits.length, data: hits.slice(offset, offset + limit) });
    }
    const id = url.pathname.split('/').pop();
    if (url.hostname !== 'download-photos.amazon.com') throw new Error(`Unexpected host ${url.hostname}`);
    downloads.set(id, (downloads.get(id) ?? 0) + 1);
    return onDownload(id, downloads.get(id)) ?? new Response(byId.get(id).body);
  };
  return { fetch, downloads, calls };
}

async function connected(amazon) {
  const client = new AmazonClient({
    site: 'com', fetch: amazon.fetch, retryBaseMs: 1,
    getCookies: async () => [{ name: 'at-main', value: 'x' }, { name: 'session-id', value: 's' }],
  });
  if (!(await client.connect())) throw new Error('fake sign-in failed');
  return client;
}

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'apd-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

module.exports = { makeNode, fakeAmazon, connected, tempDir };
