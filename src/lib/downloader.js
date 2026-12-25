'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { AuthError } = require('./client');
const { planPaths, nodeDate, withTag, safeName } = require('./paths');

const STATE_DIR = '.amazon-photo-downloader';
const MAX_ATTEMPTS = 5;
const STALL_MS = 60_000;
// Problems with the destination drive: carrying on would only fail every remaining file.
const FATAL_CODES = new Set(['ENOSPC', 'EROFS', 'ENODEV', 'ENXIO', 'EIO']);

const sizeOf = (node) => Number(node.contentProperties?.size) || 0;

async function statOrNull(file) {
  try {
    return await fs.stat(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Settles like `promise`, or rejects as soon as `signal` aborts. The listener is removed every time:
 * one left behind would keep the chunk it was waiting for in memory for the rest of the run.
 */
function orAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function md5File(file) {
  const hash = createHash('md5');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Finished downloads, one JSON object per line, so an interrupted run loses at most one entry. */
async function readManifest(file) {
  const done = new Map();
  let text = '';
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line);
      done.set(entry.id, entry);
    } catch { /* blank or half-written line */ }
  }
  return done;
}

async function downloadAll({
  client, nodes, folders, destination, layout, signal,
  concurrency = 4, retryBaseMs = 1000, stallMs = STALL_MS, onProgress = () => {},
}) {
  const stateDir = path.join(destination, STATE_DIR);
  await fs.mkdir(stateDir, { recursive: true });
  const manifestFile = path.join(stateDir, 'manifest.jsonl');
  const manifest = await readManifest(manifestFile);

  const stats = {
    total: nodes.length, totalBytes: nodes.reduce((sum, n) => sum + sizeOf(n), 0),
    downloaded: 0, skipped: 0, failed: 0, bytes: 0, current: '',
  };
  const errors = [];

  // Files finished by an earlier run stay where they are, even if the layout option changed.
  const pending = [];
  const taken = new Set();
  for (const node of nodes) {
    signal?.throwIfAborted();
    const entry = manifest.get(node.id);
    const stat = entry && await statOrNull(path.join(destination, entry.path));
    if (stat && stat.size === entry.size) {
      taken.add(entry.path.toLowerCase());
      stats.skipped++;
      stats.bytes += sizeOf(node);
    } else {
      pending.push(node);
    }
  }
  const queue = planPaths(pending, { layout, folders, taken });
  onProgress(stats);

  const needed = pending.reduce((sum, n) => sum + sizeOf(n), 0);
  const disk = await fs.statfs(destination);
  const free = disk.bavail * disk.bsize;
  if (needed > free) {
    const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;
    throw new Error(`Not enough space: ${gb(needed)} still to download, ${gb(free)} free on the chosen drive.`);
  }

  // One fatal error stops every worker.
  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;

  // The leading newline closes off a line left half-written by a crash.
  const record = (node, relative, size) =>
    fs.appendFile(manifestFile, `\n${JSON.stringify({ id: node.id, path: relative, size })}`);

  async function transfer(node, target) {
    const part = path.join(stateDir, `${safeName(node.id)}.part`);
    const attempt = new AbortController();
    const stopAttempt = () => attempt.abort(active.reason);
    if (active.aborted) stopAttempt();
    else active.addEventListener('abort', stopAttempt, { once: true });
    let timer;
    const resetStall = () => {
      clearTimeout(timer);
      timer = setTimeout(() => attempt.abort(new Error('The download stalled')), stallMs);
    };

    let received = 0;
    let file;
    try {
      resetStall();
      const res = await orAbort(client.openDownload(node.id, attempt.signal), attempt.signal);
      if (!res.body) throw new Error('Amazon returned an empty file');
      file = await fs.open(part, 'w');
      const hash = createHash('md5');
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await orAbort(reader.read(), attempt.signal);
        if (done) break;
        resetStall();
        hash.update(value);
        await file.writeFile(value);
        received += value.length;
        stats.bytes += value.length;
        onProgress(stats);
      }
      await file.close();
      file = null;

      const { size, md5 } = node.contentProperties ?? {};
      if (size != null && Number(size) !== received) throw new Error(`Incomplete file: got ${received} of ${size} bytes`);
      if (md5 && md5.toLowerCase() !== hash.digest('hex')) throw new Error('Checksum does not match Amazon\'s');

      const date = nodeDate(node);
      if (date) await fs.utimes(part, date, date);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(part, target);
      return received;
    } catch (err) {
      stats.bytes -= received;
      attempt.abort();
      await file?.close().catch(() => {});
      await fs.rm(part, { force: true }).catch(() => {});
      throw err;
    } finally {
      clearTimeout(timer);
      active.removeEventListener('abort', stopAttempt);
    }
  }

  async function processItem({ node, relative }) {
    // A file we did not record may already be there. Keep it if identical, never overwrite it otherwise.
    const existing = await statOrNull(path.join(destination, relative));
    if (existing) {
      const { md5 } = node.contentProperties ?? {};
      if (md5 && existing.isFile() && existing.size === sizeOf(node)
        && await md5File(path.join(destination, relative)) === md5.toLowerCase()) {
        await record(node, relative, existing.size);
        stats.skipped++;
        stats.bytes += existing.size;
        return;
      }
      const tag = safeName(node.id);
      const original = relative;
      relative = withTag(original, tag);
      for (let n = 2; await statOrNull(path.join(destination, relative)); n++) relative = withTag(original, `${tag}-${n}`);
    }

    stats.current = relative;
    for (let attempt = 1; ; attempt++) {
      try {
        const size = await transfer(node, path.join(destination, relative));
        await record(node, relative, size);
        stats.downloaded++;
        return;
      } catch (err) {
        active.throwIfAborted();
        if (err instanceof AuthError || FATAL_CODES.has(err.code) || err.permanent || attempt >= MAX_ATTEMPTS) throw err;
        await sleep(retryBaseMs * 2 ** (attempt - 1), undefined, { signal: active });
      }
    }
  }

  let next = 0;
  let fatal = null;
  async function worker() {
    while (next < queue.length && !active.aborted) {
      const item = queue[next++];
      try {
        await processItem(item);
      } catch (err) {
        if (active.aborted) return;
        if (err instanceof AuthError || FATAL_CODES.has(err.code) || !(await statOrNull(destination).catch(() => null))) {
          fatal = err;
          stop.abort(err);
          return;
        }
        stats.failed++;
        errors.push({ name: item.relative, id: item.node.id, message: err.message });
      }
      onProgress(stats);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  const errorFile = path.join(stateDir, 'failed.txt');
  if (errors.length) {
    await fs.writeFile(errorFile, errors.map((e) => `${e.name}\t${e.id}\t${e.message}`).join('\r\n')).catch(() => {});
  } else if (!fatal) {
    await fs.rm(errorFile, { force: true }).catch(() => {});
  }
  if (fatal) throw fatal;
  return { ...stats, cancelled: Boolean(signal?.aborted), errorFile: errors.length ? errorFile : null };
}

module.exports = { downloadAll, sizeOf };
