// Desktop shell (Electron) for the web app in ../app.
// The same web app runs on GitHub Pages and here, unchanged.
// Window size and allowed browser permissions come from the "desktop" field in package.json.
'use strict';

const { app, BrowserWindow, Menu, net, protocol, session, shell, systemPreferences } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const pkg = require('../package.json');

const APP_DIR = path.join(__dirname, '..', 'app');
const SCHEME = 'app';
const ORIGIN = `${SCHEME}://local`;
const cfg = pkg.desktop || {};
const allowedPermissions = new Set(cfg.permissions || []);

// Serve the web app from a private, secure origin so ES modules, fetch and storage behave like on the web.
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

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
  protocol.handle(SCHEME, (request) => {
    const { host, pathname } = new URL(request.url);
    if (host !== 'local') return new Response('Not found', { status: 404 });
    const rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const filePath = path.normalize(path.join(APP_DIR, rel));
    if (!filePath.startsWith(APP_DIR + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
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
