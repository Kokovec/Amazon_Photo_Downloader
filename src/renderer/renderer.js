'use strict';
const $ = (id) => document.getElementById(id);
const state = { connected: false, destination: '', summary: null, busy: false };
let started = null; // { time, bytes } once the first download progress arrives

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
function size(bytes) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1000 && i < units.length - 1) { bytes /= 1000; i++; }
  return `${bytes.toFixed(i > 1 ? 1 : 0)} ${units[i]}`;
}
const selectedTypes = () => [...document.querySelectorAll('#types input:checked')].map((el) => el.value);

function render() {
  const { connected, destination, summary, busy } = state;
  $('account').textContent = connected ? 'Signed in' : 'Not signed in';
  $('signIn').hidden = connected;
  $('signOut').hidden = !connected;
  $('destination').textContent = destination || 'No folder chosen';
  $('openFolder').hidden = !destination;
  for (const id of ['site', 'signIn', 'signOut', 'chooseFolder', 'layout']) $(id).disabled = busy;
  for (const el of document.querySelectorAll('#types input')) el.disabled = busy;
  $('scan').disabled = busy || !connected;
  $('download').disabled = busy || !connected || !destination || !selectedTypes().length;
  $('cancel').hidden = !busy;
  for (const el of document.querySelectorAll('[data-count]')) {
    const entry = summary?.[el.dataset.count];
    el.textContent = entry ? `${entry.count.toLocaleString()} (${size(entry.bytes)})` : '';
  }
}

function say(status = '', detail = '') {
  $('status').textContent = status;
  $('detail').textContent = detail;
}

/** Runs one user action: locks the controls, shows any error, unlocks. */
async function act(fn, { cancellable = false } = {}) {
  state.busy = true;
  $('error').textContent = '';
  render();
  $('cancel').hidden = !cancellable;
  try {
    await fn();
  } catch (err) {
    say();
    $('error').textContent = err.message;
  } finally {
    state.busy = false;
    $('progress').hidden = true;
    render();
  }
}

/** Returns false if stopped. */
async function scan() {
  state.summary = null;
  say('Reading your library…');
  $('progress').hidden = false;
  $('progress').removeAttribute('value');
  const result = await api.scan();
  if (result.cancelled) {
    say('Scan stopped.');
    return false;
  }
  state.summary = result.summary;
  say('Scan finished.');
  if (result.missing) {
    $('error').textContent = `Amazon reported ${plural(result.missing, 'more file')} than it listed. Scan again before relying on this as a full copy.`;
  }
  return true;
}

async function download() {
  if (!state.summary && !(await scan())) return;
  render();
  $('cancel').hidden = false;
  started = null;
  say('Checking what is already downloaded…');
  $('progress').hidden = false;
  $('progress').removeAttribute('value');
  const r = await api.download({ types: selectedTypes(), layout: $('layout').value });
  if (r.total === undefined) {
    say('Download stopped.');
    return;
  }
  const parts = [`${plural(r.downloaded, 'file')} downloaded`];
  if (r.skipped) parts.push(`${r.skipped.toLocaleString()} already there`);
  if (r.failed) parts.push(`${r.failed.toLocaleString()} failed`);
  say(`${r.cancelled ? 'Stopped' : 'Finished'}: ${parts.join(', ')}.`, r.cancelled ? 'Press Download to carry on from here.' : '');
  if (r.failed) $('error').textContent = `Press Download to retry the failed files. They are listed in:\n${r.errorFile}`;
}

api.onScanProgress(({ found, total }) => {
  $('progress').value = total ? found / total : 0;
  say(`Reading your library: ${found.toLocaleString()} of ${plural(total, 'file')}`);
});

api.onDownloadProgress((s) => {
  if (!state.busy) return;
  started ??= { time: Date.now(), bytes: s.bytes };
  const seconds = (Date.now() - started.time) / 1000;
  const speed = seconds > 3 ? Math.max(0, s.bytes - started.bytes) / seconds : 0;
  $('progress').value = s.totalBytes ? s.bytes / s.totalBytes : 0;
  const done = s.downloaded + s.skipped + s.failed;
  say(`${done.toLocaleString()} of ${plural(s.total, 'file')}, ${size(s.bytes)} of ${size(s.totalBytes)}`
    + (speed ? `, ${size(speed)}/s` : '') + (s.failed ? `, ${s.failed.toLocaleString()} failed` : ''), s.current);
});

$('signIn').onclick = () => act(async () => { state.connected = await api.signIn(); });
$('signOut').onclick = () => act(async () => {
  await api.signOut();
  state.connected = false;
  state.summary = null;
  say();
});
$('site').onchange = () => act(async () => {
  state.connected = false;
  state.summary = null;
  say();
  state.connected = await api.setSite($('site').value);
});
$('chooseFolder').onclick = () => act(async () => { state.destination = await api.chooseFolder(); });
$('openFolder').onclick = () => api.openFolder();
$('scan').onclick = () => act(scan, { cancellable: true });
$('download').onclick = () => act(download, { cancellable: true });
$('cancel').onclick = () => api.cancel();
$('types').onchange = render;

(async () => {
  const saved = await api.getState();
  for (const [value, name] of Object.entries(saved.sites)) $('site').add(new Option(`${name} (amazon.${value})`, value));
  $('site').value = saved.site;
  $('layout').value = saved.layout;
  state.destination = saved.destination;
  await act(async () => { state.connected = await api.checkConnection(); });
})();
