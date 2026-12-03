'use strict';

const { app, BrowserWindow, ipcMain, Menu, session, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

const CONFIG_PATH = path.join(app.getPath('userData'), 'quayside-client-config.json');

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch {}
  return { active: null, profiles: [], autoConnect: true };
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to save config:', e);
  }
}

function getOrigin(urlStr) {
  try {
    return new URL(urlStr).origin;
  } catch {
    return '';
  }
}

// Collect all saved HTTP origins and register them BEFORE app.whenReady()
// so Web Serial, Camera, and crypto.randomUUID work on LAN / HTTP VPS without chrome://flags.
const bootConfig = loadConfig();
const httpOrigins = new Set();
const addIfHttp = (u) => {
  const o = getOrigin(u);
  if (o && o.startsWith('http://')) httpOrigins.add(o);
};
if (bootConfig.active && bootConfig.active.url) addIfHttp(bootConfig.active.url);
for (const p of bootConfig.profiles || []) {
  if (p && p.url) addIfHttp(p.url);
}
if (httpOrigins.size > 0) {
  app.commandLine.appendSwitch(
    'unsafely-treat-insecure-origin-as-secure',
    [...httpOrigins].join(',')
  );
}

let mainWin = null;
let pickerWin = null;
let currentMode = 'launcher'; // 'launcher' | 'app'

// Keep a single instance so operators don't open duplicate weighbridge windows
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.focus();
    }
  });
}

function normalizeUrl(mode, rawHost, protocol) {
  let s = String(rawHost || '').trim();
  if (!s) throw new Error('Please enter a server IP address or domain.');
  s = s.replace(/\/+$/, '');

  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    return u.origin;
  }

  let proto = protocol || (mode === 'local' ? 'http' : 'https');
  if (mode === 'cloud') proto = 'https';

  // For Local VM, default port 8080 if no port was typed
  if (mode === 'local' && !s.includes(':')) {
    s = s + ':8080';
  }
  const u = new URL(`${proto}://${s}`);
  return u.origin;
}

function probeServer(baseUrl) {
  const tryUrl = (target) =>
    new Promise((resolve) => {
      const mod = target.startsWith('https://') ? https : http;
      const req = mod.get(target, { timeout: 6000 }, (res) => {
        let data = '';
        res.on('data', (c) => {
          if (data.length < 16384) data += c;
        });
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, body: data }));
      });
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'Connection timed out (6s)' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, error: err.message || 'Unreachable' });
      });
    });

  return (async () => {
    // 1. Check /api/branding (exists on both Cloud and VM)
    const b = await tryUrl(`${baseUrl}/api/branding`);
    if (b.ok) {
      let name = 'Quayside TOS';
      try {
        const j = JSON.parse(b.body);
        if (j && j.app_name) name = j.app_name;
      } catch {}
      return { ok: true, name, status: b.status };
    }
    // 2. Fallback to /healthz (VM health endpoint)
    const h = await tryUrl(`${baseUrl}/healthz`);
    if (h.ok) return { ok: true, name: 'Quayside TOS (VM)', status: h.status };
    // 3. Fallback to root /
    const r = await tryUrl(`${baseUrl}/`);
    if (r.ok) return { ok: true, name: 'Quayside TOS', status: r.status };
    return { ok: false, error: b.error || r.error || `HTTP ${r.status || 'Error'}` };
  })();
}

function openSerialPicker(portList, callback) {
  if (!portList || portList.length === 0) {
    dialog.showMessageBox(mainWin, {
      type: 'info',
      title: 'No Serial Devices Found',
      message: 'No COM / USB serial devices detected.',
      detail: 'Plug in your weighbridge scale, ESC/POS printer, or RFID reader and try again.'
    });
    return callback('');
  }

  let settled = false;
  const finish = (portId) => {
    if (settled) return;
    settled = true;
    ipcMain.removeAllListeners('serial-picker-choice');
    if (pickerWin && !pickerWin.isDestroyed()) pickerWin.close();
    pickerWin = null;
    callback(portId || '');
  };

  ipcMain.once('serial-picker-choice', (_e, portId) => finish(portId));

  pickerWin = new BrowserWindow({
    parent: mainWin,
    modal: true,
    width: 460,
    height: 400,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'Select Serial Device',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  pickerWin.setMenuBarVisibility(false);
  pickerWin.on('closed', () => finish(''));
  pickerWin.loadFile(path.join(__dirname, 'serial-picker.html'));
  pickerWin.webContents.once('did-finish-load', () => {
    pickerWin.webContents.send('serial-ports', portList);
  });
}

function setupPermissions() {
  const ses = session.defaultSession;

  // Auto-grant camera, serial, clipboard, and notification permissions
  ses.setPermissionCheckHandler((_wc, permission) => {
    const allowed = ['media', 'serial', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen'];
    return allowed.includes(permission);
  });

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = ['media', 'serial', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen'];
    callback(allowed.includes(permission));
  });

  // Allow previously paired serial devices to auto-reconnect via navigator.serial.getPorts()
  ses.setDevicePermissionHandler((details) => {
    if (details.deviceType === 'serial') return true;
    return false;
  });

  // Show serial port picker when Quayside calls navigator.serial.requestPort()
  ses.on('select-serial-port', (event, portList, _webContents, callback) => {
    event.preventDefault();
    openSerialPicker(portList, callback);
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'Server',
      submenu: [
        {
          label: 'Switch Server (Local / VPS / Cloud)…',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => showLauncher()
        },
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWin && mainWin.webContents.reload()
        },
        {
          label: 'Hard Reload (Clear Cache)',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: async () => {
            if (!mainWin) return;
            await session.defaultSession.clearCache();
            mainWin.webContents.reloadIgnoringCache();
          }
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'toggleDevTools' }
      ]
    },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function showLauncher(errorMessage = '') {
  currentMode = 'launcher';
  if (!mainWin) return;
  mainWin.setTitle('Quayside TOS — Connect to Server');
  mainWin.loadFile(path.join(__dirname, 'launcher.html')).then(() => {
    if (errorMessage) {
      mainWin.webContents.send('launcher-error', errorMessage);
    }
  });
}

function connectToUrl(targetUrl, profileName = '') {
  const origin = getOrigin(targetUrl);
  // If this is a brand-new HTTP origin not yet registered on Chromium's command line,
  // relaunch Electron once (~0.5s) so Web Serial & Camera are unlocked immediately.
  if (origin.startsWith('http://') && !httpOrigins.has(origin)) {
    app.relaunch();
    app.exit(0);
    return;
  }
  currentMode = 'app';
  mainWin.setTitle(profileName ? `Quayside TOS — ${profileName}` : 'Quayside TOS');
  mainWin.loadURL(targetUrl);
}

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: 'Quayside TOS',
    backgroundColor: '#e4eaf1',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // Handle popups (e.g. Print Preview "New Tab" or photo links)
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 980,
          height: 820,
          autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false }
        }
      };
    }
    const curOrigin = getOrigin(mainWin.webContents.getURL());
    if (curOrigin && getOrigin(url) === curOrigin) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1080,
          height: 820,
          autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false }
        }
      };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // If the saved server fails to load (e.g. VM offline / IP changed), return to launcher with clear message
  mainWin.webContents.on('did-fail-load', (_e, code, desc, validatedURL, isMainFrame) => {
    if (!isMainFrame || currentMode !== 'app' || code === -3) return;
    showLauncher(`Could not reach ${validatedURL} (${desc || code}). Check the server or switch connection.`);
  });

  const cfg = loadConfig();
  if (cfg.autoConnect !== false && cfg.active && cfg.active.url) {
    connectToUrl(cfg.active.url, cfg.active.name || '');
  } else {
    showLauncher();
  }
}

// ---------- IPC Handlers ----------
ipcMain.handle('cfg:get', () => loadConfig());

ipcMain.handle('cfg:test', async (_e, { mode, host, protocol }) => {
  try {
    const url = normalizeUrl(mode, host, protocol);
    const res = await probeServer(url);
    return { ...res, url };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('cfg:connect', async (_e, { mode, host, protocol, name, autoConnect }) => {
  const url = normalizeUrl(mode, host, protocol);
  const cfg = loadConfig();
  const label = (name || '').trim() || (mode === 'local' ? `Local Server (${host})` : mode === 'vps' ? `Cloud VPS (${host})` : `Quayside Cloud (${host})`);
  const entry = {
    id: `${mode}:${url}`,
    mode,
    host: String(host || '').trim(),
    protocol: url.startsWith('https://') ? 'https' : 'http',
    url,
    name: label,
    lastUsed: new Date().toISOString()
  };

  cfg.active = entry;
  cfg.autoConnect = autoConnect !== false;
  cfg.profiles = [entry, ...(cfg.profiles || []).filter((p) => p.url !== url)].slice(0, 10);
  saveConfig(cfg);

  const needsRelaunch = url.startsWith('http://') && !httpOrigins.has(url);
  setTimeout(() => connectToUrl(url, label), 120);
  return { ok: true, url, needsRelaunch };
});

ipcMain.handle('cfg:delete-profile', (_e, url) => {
  const cfg = loadConfig();
  cfg.profiles = (cfg.profiles || []).filter((p) => p.url !== url);
  if (cfg.active && cfg.active.url === url) cfg.active = null;
  saveConfig(cfg);
  return cfg;
});

app.whenReady().then(() => {
  setupPermissions();
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
