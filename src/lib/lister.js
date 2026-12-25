'use strict';
// Amazon refuses to page past result 9,999 of any query. Larger libraries are listed by
// halving the upload-date range until every slice is small enough to page through fully.
const PAGE = 200;
const MAX_SLICE = 9000;
const EARLIEST = Date.UTC(2000, 0, 1);
const DAY = 86_400_000;

async function listAll(client, filter, { signal, onProgress = () => {}, now = Date.now() } = {}) {
  const found = new Map();
  const query = (filters, offset, limit) =>
    client.nodes({ filters, offset, limit, sort: "['createdDate ASC']" }, signal);
  const countOf = async (filters) => {
    const { count } = await query(filters, 0, 1);
    if (!Number.isFinite(count)) throw new Error('Amazon did not report how many items the library has.');
    return count;
  };

  const readSlice = async (filters, count) => {
    for (let offset = 0; offset < count; offset += PAGE) {
      const { data } = await query(filters, offset, PAGE);
      if (!data.length) break;
      for (const node of data) found.set(node.id, node);
      onProgress(found.size, total);
    }
  };

  const readRange = async (from, to) => {
    // Neighbouring ranges share their boundary instant; the Map removes the overlap.
    const filters = `${filter} AND createdDate:["${new Date(from).toISOString()}" TO "${new Date(to).toISOString()}"]`;
    const count = await countOf(filters);
    if (count === 0) return;
    if (count <= MAX_SLICE) return readSlice(filters, count);
    if (to - from <= 1000) throw new Error('Too many items share one upload time to list them all.');
    const middle = Math.floor((from + to) / 2);
    await readRange(from, middle);
    await readRange(middle, to);
  };

  const total = await countOf(filter);
  if (total <= MAX_SLICE) await readSlice(filter, total);
  else await readRange(EARLIEST, now + DAY);

  // `missing` lets the caller warn instead of presenting a short list as complete.
  return { nodes: [...found.values()], missing: Math.max(0, total - found.size) };
}

module.exports = { listAll };
