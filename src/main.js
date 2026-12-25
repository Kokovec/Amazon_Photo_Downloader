'use strict';
const { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { AmazonClient, SITES, isAuthCookie } = require('./lib/client');
const { listAll } = require('./lib/lister');
const { downloadAll, sizeOf } = require('./lib/downloader');
const { mediaType } = require('./lib/paths');

const LAYOUTS = ['date', 'folders', 'flat'];
const TYPES = ['photo', 'video', 'other'];

let mainWindow = null;
let loginWindow = null;
let client = null;
let library = null; // result of the last scan
let job = null; // AbortController of the running scan or download

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { site: 'com', destination: '', layout: 'date' };

function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (SITES[saved.site]) settings.site = saved.site;
    if (typeof saved.destination === 'string') settings.destination = saved.destination;
    if (LAYOUTS.includes(saved.layout)) settings.layout = saved.layout;
  } catch { /* first run */ }
}
const saveSettings = () => fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));

// Amazon's cookies live in their own profile, separate from the app's window.
const amazonSession = () => session.fromPartition('persist:amazon');
const siteCookies = () => amazonSession().cookies.get({ url: `https://www.amazon.${settings.site}` });

async function connect() {
  const candidate = new AmazonClient({
    site: settings.site,
    fetch: (url, options) => amazonSession().fetch(url, options),
    getCookies: siteCookies,
  });
  const ok = await candidate.connect();
  client = ok ? candidate : null;
  return ok;
}

/** Shows Amazon's own sign-in page. The app never sees the password, only the resulting cookies. */
function signIn() {
  if (loginWindow) {
    loginWindow.focus();
    return Promise.resolve(false);
  }
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      width: 1000, height: 800, parent: mainWindow, title: 'Sign in to Amazon',
      autoHideMenuBar: true,
      webPreferences: { partition: 'persist:amazon', sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    loginWindow = win;
    let connected = false;
    let failure = null;
    const check = async () => {
      if (connected || win.isDestroyed()) return;
      const { hostname, pathname } = new URL(win.webContents.getURL());
      if (hostname !== `www.amazon.${settings.site}` || !pathname.startsWith('/photos')) return;
      if (!(await siteCookies()).some((c) => isAuthCookie(c.name))) return;
      try {
        connected = await connect();
        failure = null;
      } catch (err) {
        failure = err;
      }
      if (connected && !win.isDestroyed()) win.close();
    };
    win.webContents.on('did-finish-load', check);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) win.loadURL(url);
      return { action: 'deny' };
    });
    win.on('closed', () => {
      loginWindow = null;
      if (failure) reject(failure);
      else resolve(connected);
    });
    win.loadURL(`https://www.amazon.${settings.site}/photos/all`).catch(() => {});
  });
}

const send = (channel, data) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
};

function throttled(fn, ms = 200) {
  let last = 0;
  return (...args) => {
    if (Date.now() - last < ms) return;
    last = Date.now();
    fn(...args);
  };
}

/** Runs one scan or download at a time, cancellable, without letting the PC sleep. */
async function runJob(work) {
  if (job) throw new Error('Something is already running.');
  if (!client) throw new Error('Sign in to Amazon first.');
  job = new AbortController();
  const blocker = powerSaveBlocker.start('prevent-app-suspension');
  try {
    return await work(job.signal);
  } catch (err) {
    if (job.signal.aborted) return { cancelled: true };
    throw err;
  } finally {
    powerSaveBlocker.stop(blocker);
    job = null;
  }
}

function scan() {
  return runJob(async (signal) => {
    library = null;
    const files = await listAll(client, 'kind:FILE AND status:AVAILABLE', {
      signal, onProgress: throttled((found, total) => send('scan-progress', { found, total })),
    });
    const folders = await listAll(client, 'kind:FOLDER AND status:AVAILABLE', { signal });
    library = { nodes: files.nodes, folders: new Map(folders.nodes.map((f) => [f.id, f])) };

    const summary = Object.fromEntries(TYPES.map((t) => [t, { count: 0, bytes: 0 }]));
    for (const node of files.nodes) {
      const entry = summary[mediaType(node)];
      entry.count++;
      entry.bytes += sizeOf(node);
    }
    return { summary, missing: files.missing };
  });
}

function download({ types, layout }) {
  return runJob(async (signal) => {
    if (!library) throw new Error('Scan the library first.');
    if (!settings.destination) throw new Error('Choose a download folder first.');
    if (!LAYOUTS.includes(layout)) throw new Error('Unknown folder layout.');
    settings.layout = layout;
    saveSettings();
    return downloadAll({
      client, folders: library.folders, layout, signal,
      nodes: library.nodes.filter((n) => types.includes(mediaType(n))),
      destination: settings.destination,
      onProgress: throttled((stats) => send('download-progress', { ...stats })),
    });
  });
}

const requireIdle = () => {
  if (job) throw new Error('Stop the current scan or download first.');
};

const handlers = {
  'get-state': () => ({ ...settings, sites: SITES }),
  'check-connection': () => connect(),
  'sign-in': () => { requireIdle(); return signIn(); },
  'sign-out': async () => {
    requireIdle();
    client = library = null;
    await amazonSession().clearStorageData();
  },
  'set-site': (site) => {
    requireIdle();
    if (!SITES[site]) throw new Error('Unknown Amazon site.');
    settings.site = site;
    client = library = null;
    saveSettings();
    return connect();
  },
  'choose-folder': async () => {
    requireIdle();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose where to save your photos', defaultPath: settings.destination || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!result.canceled) {
      settings.destination = result.filePaths[0];
      saveSettings();
    }
    return settings.destination;
  },
  'open-folder': () => shell.openPath(settings.destination),
  'scan': scan,
  'download': download,
  'cancel': () => job?.abort(),
};

// Errors travel as data: Electron would otherwise prefix the message with internal wording.
for (const [channel, handler] of Object.entries(handlers)) {
  ipcMain.handle(channel, async (event, arg) => {
    if (event.sender !== mainWindow?.webContents) return { error: 'Not allowed' };
    try {
      return { value: await handler(arg) };
    } catch (err) {
      console.error(channel, err);
      return { error: err.message };
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 760, height: 820, minWidth: 560, minHeight: 600, autoHideMenuBar: true,
    backgroundColor: '#f4f5f7',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.on('close', (e) => {
    if (!job) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question', buttons: ['Keep running', 'Stop and quit'], defaultId: 0, cancelId: 0,
      message: 'A scan or download is still running.',
      detail: 'If you quit, finished files are kept and the next download carries on from there.',
    });
    if (choice === 0) e.preventDefault();
    else job?.abort();
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    loadSettings();
    // Present as the Chrome that Electron is built on; Amazon rejects unknown browsers.
    const ses = amazonSession();
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|amazon-photo-downloader|AmazonPhotoDownloader)\/\S+/gi, ''));
    ses.setPermissionRequestHandler((_wc, _permission, allow) => allow(false));
    createWindow();
  });
}
