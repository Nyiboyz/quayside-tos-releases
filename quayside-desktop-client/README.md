# Quayside TOS — Cross-Platform Electron Desktop Client

Desktop wrapper for **Quayside TOS** supporting:
- **Local VM (LAN IP over HTTP)** — automatically unlocks Web Serial, Camera, and `crypto.randomUUID()` without `chrome://flags`
- **Cloud VPS VM (HTTP or HTTPS)** — supports domain or IP with custom port
- **Cloud (Cloudflare)** — connects directly over HTTPS

## Features
- **3-Mode Server Launcher** with saved server profiles and 1-click connection testing
- **Built-in Serial Port Picker** for RS-232/USB weighbridge scales, ESC/POS thermal printers, and serial RFID readers (auto-reconnects after first pairing)
- **Auto-granted Camera & Clipboard permissions** for Gate Pass photos and OCR plate scanning
- **Instant Server Switcher** (`Ctrl+Shift+S` on Windows/Linux, `Cmd+Shift+S` on macOS)

## Quick Start (Test Locally)
```bash
npm install
npm start
```

## Build Installers
> Replace `build/icon.png` with your own 512x512 PNG terminal logo before building.

- **Windows** (`.exe` NSIS installer + Portable `.exe` — run on Windows):
  ```bash
  npm run build:win
  ```
- **macOS** (`.dmg` + `.zip` for Apple Silicon & Intel — run on macOS):
  ```bash
  npm run build:mac
  ```
- **Linux** (`.AppImage` + `.deb` — run on Linux):
  ```bash
  npm run build:linux
  ```

Compiled installers will be placed in the `dist/` folder.
