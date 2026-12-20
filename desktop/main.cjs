// Desktop shell (Electron) for the web app in ../app.
// The same web app runs on GitHub Pages and here, unchanged.
// Window size and allowed browser permissions come from the "desktop" field in package.json.
'use strict';

const { app, BrowserWindow, Menu, net, protocol, session, shell, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const pkg = require('../package.json');

const APP_DIR = path.join(__dirname, '..', 'app');
const SCHEME = 'app';
const ORIGIN = `${SCHEME}://local`;
const cfg = pkg.desktop || {};
const allowedPermissions = new Set(cfg.permissions || []);

// Serve the web app from a private, secure origin so ES modules, fetch and storage behave like on the web.
// "stream" lets <video> play from it (without it the explainer video never loads).
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Only one copy runs; opening it again focuses the existing window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

function isSafeExternal(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: cfg.width || 1100,
    height: cfg.height || 800,
    minWidth: 360,
    minHeight: 520,
    title: pkg.build?.productName || pkg.name,
    backgroundColor: cfg.background || '#0f1218',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // Links to other sites open in the user's normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(ORIGIN + '/')) return;
    event.preventDefault();
    if (isSafeExternal(url)) shell.openExternal(url);
  });

  win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

app.on('second-instance', () => {
  const [win] = BrowserWindow.getAllWindows();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(async () => {
  if (!gotLock) return; // a second copy: quit without ever opening a window
  protocol.handle(SCHEME, async (request) => {
    const { host, pathname } = new URL(request.url);
    if (host !== 'local') return new Response('Not found', { status: 404 });
    let rel;
    try {
      rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    const filePath = path.normalize(path.join(APP_DIR, rel));
    if (!filePath.startsWith(APP_DIR + path.sep)) return new Response('Not found', { status: 404 });
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
    if (!range) return net.fetch(pathToFileURL(filePath).toString()).catch(() => new Response('Not found', { status: 404 }));
    // Byte ranges (206), so the video can seek.
    const size = await fs.promises.stat(filePath).then((s) => s.size, () => -1);
    if (size < 0) return new Response('Not found', { status: 404 });
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })), {
      status: 206,
      headers: {
        'content-type': filePath.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream',
        'content-length': String(end - start + 1),
        'content-range': `bytes ${start}-${end}/${size}`,
        'accept-ranges': 'bytes',
      },
    });
  });

  // Grant only the browser permissions this app declares; deny everything else.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const fromApp = (details.requestingUrl || '').startsWith(ORIGIN);
    callback(fromApp && allowedPermissions.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return requestingOrigin.startsWith(ORIGIN) && allowedPermissions.has(permission);
  });

  if (process.platform === 'darwin' && allowedPermissions.has('media')) {
    try {
      await systemPreferences.askForMediaAccess('camera');
    } catch {
      /* the user can still allow the camera later in System Settings */
    }
  }

  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
