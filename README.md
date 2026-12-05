<div align="center">

# StreamingDevice-Host

**A turnkey, living-room streaming appliance built on Electron, Ubuntu Server, LightDM, and Openbox.**

[![Ubuntu](https://img.shields.io/badge/Ubuntu-22.04%20%7C%2024.04%20LTS-E95420?style=for-the-badge&logo=ubuntu&logoColor=white)](https://ubuntu.com/download/server)
[![Electron](https://img.shields.io/badge/Electron-Widevine%20DRM-47848F?style=for-the-badge&logo=electron&logoColor=white)](https://github.com/castlabs/electron-releases)
[![Node.js](https://img.shields.io/badge/Node.js-20%20LTS-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Session](https://img.shields.io/badge/Kiosk-LightDM%20%2B%20Openbox-2B2D42?style=for-the-badge&logo=linux&logoColor=white)](#architecture)

<p>
  <a href="#features">Features</a> •
  <a href="#quick-install">Quick Install</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#controls">Controls</a> •
  <a href="#integrations--persistence">Integrations</a> •
  <a href="#roadmap">Roadmap</a>
</p>

</div>

---

**StreamingDevice-Host** turns a fresh Ubuntu Server box into a dedicated, couch-friendly TV hub with native DRM streaming, multi-user profiles, live sports scoreboards, screen reservations, background alarms with hardware RTC wake, an on-demand plugin manager, and full gamepad & TV remote support.

> [!NOTE]
> Designed with planned companion support for a second tablet-style controller device running the same setup.
> *Vibecoded with Google Gemini and Antigravity.*

---

## Features

### Streaming Hub & Dynamic Hero Banner
- **Curated App Shelves** — Preconfigured categories for **Movies & TV** (Jellyfin, YouTube TV UI, Netflix, Hulu, Max, Disney+, Prime Video, Apple TV+, Peacock, Paramount+, Crunchyroll), **Live TV** (YouTube TV, Pluto TV, Tubi, Plex Live TV, The Roku Channel, Sling TV, Fubo, ESPN, Fox One, Twitch), **Music & Audio** (Spotify, YouTube Music, Apple Music, Tidal, SoundCloud, Radio Garden), **Cloud Gaming** (Xbox Cloud, GeForce NOW, Amazon Luna, Jackbox), and **Utilities**.
- **Customizable Layout** — Drag-and-drop Edit Mode to reorder, add, or hide apps per user profile.
- **Live Hero Carousel** — Automatically surfaces live ESPN scoreboards with direct **Watch Now** links, live followed Twitch streamers, Jellyfin/TMDB picks, and active screen reservations.
- **Widevine DRM Playback** — Automatically overlays CastLabs Widevine-enabled Electron (`+wvcus`) and falls back to Google Chrome in kiosk mode for strict Widevine VMP services (such as Disney+).

### Multi-User Profiles & Ephemeral Guest Mode
- Up to **8 color-coded user profiles**, each with an isolated Electron webview partition (`persist:profile_<id>`), separate Chrome kiosk profile directory, and independent app layouts, banner preferences, and linked accounts.
- **Guest Mode** runs in an in-memory ephemeral partition (`guest_ephemeral`) that wipes cookies, storage, and logins automatically.

### TV-First Input Engine (`controller.js`)
- **Universal Gamepad Support** — Works over USB, 2.4 GHz wireless, and Bluetooth via the Web Gamepad API plus a Linux `/dev/input/js*` fallback, with auto-detected **Xbox, PlayStation, Nintendo Switch, and Generic** button glyphs, haptic rumble, and full button remapping.
- **TV Remote & Raw Evdev Reader** — Intercepts Home, Back, Volume, and Media keys (including right-click-as-back air mice) and reads raw Linux `/dev/input/event*` devices so kernel remote keys are never dropped by X11/Chromium.
- **Virtual Air-Mouse & On-Screen UI** — Right-stick virtual cursor with Electron `<webview>` click/scroll forwarding, controller-friendly `<select>` menus, and a built-in On-Screen Keyboard.

### Built-In Living-Room Apps
| App | Highlights |
| :--- | :--- |
| **Live Sports** (`stats/`) | Real-time ESPN scoreboards across Pro (NFL, NBA, MLB, NHL, WNBA), College, Soccer (MLS, Premier League, Champions League, La Liga, Bundesliga, Serie A, Liga MX), UFC, F1, PGA, and ATP/WTA with smart **Watch Now** service resolution. |
| **Reservations** (`reservations/`) | Book shared screen time slots with live reservation status badges shown on the profile login screen and Home banner. |
| **Clock & Alarms** (`clock/`) | Persistent background alarms, timers, and stopwatch that ring across all views and program Linux hardware RTC wakealarms (`/sys/class/rtc/rtc0/wakealarm`) to wake the system from sleep before an alarm fires. |
| **Lists** (`lists/`) | Clean living-room list viewer and editor synced with a configurable Rowe Lists API endpoint. |

### Appliance Settings, Plugins & OTA Updates
- **Full System Settings (`settings.html`)** — Manage `nmcli` Wi-Fi, `bluetoothctl` pairing, PipeWire/PulseAudio outputs & volume, `xrandr` display resolution/refresh rate/orientation/UI scaling, NTP/timezone, Wake-from-USB, power key actions, and live CPU/GPU/temperature stats without leaving the kiosk UI.
- **On-Demand Plugin System (`plugins.js`)** — Fetches a lightweight plugin registry from [`StreamingDevice-Plugins`](https://github.com/JakeRowe113/StreamingDevice-Plugins) to install optional native Flatpak apps (e.g., Steam Link) and system helper plugins (e.g., Travel Router) into `~/.config/streaming-device/plugins/`.
- **GitHub Self-Updater (`updater.js`)** — One-click OTA updates and branch switching directly from GitHub, with optional auto-update on boot and disk-backed settings persistence (`~/.config/streaming-device/settings.json`).

---

## Quick Install

### Turnkey Ubuntu Server Setup (Recommended)

On a fresh **Ubuntu Server 22.04 LTS** or **24.04 LTS+** machine, run the automated installer:

```bash
curl -fsSL https://raw.githubusercontent.com/JakeRowe113/StreamingDevice-Host/main/install.sh | sudo bash -s -- --reboot
```

### Install Alongside Ubuntu Desktop (Dedicated TTY8)

Keep your existing **Ubuntu Desktop (GNOME/GDM3)** and background processes running untouched, and run StreamingDevice-Host on its own dedicated TTY (`tty8`, `Ctrl+Alt+F8`):

```bash
curl -fsSL https://raw.githubusercontent.com/JakeRowe113/StreamingDevice-Host/main/install.sh | sudo bash -s -- --alongside-desktop
```

- **Switch to Streaming Hub:** Press `Ctrl+Alt+F8` (or launch **Streaming Hub (TTY8)** from Ubuntu Applications / run `sudo streaming-kiosk-start`)
- **Switch back to Ubuntu Desktop:** Press `Ctrl+Alt+F2` (or `Ctrl+Alt+F1`)
- **Stop Streaming Hub completely:** Run `sudo streaming-kiosk-stop`

#### Installer Options

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--user <username>` | `kiosk` | Dedicated Linux user created for the kiosk session |
| `--repo <git-url>` | `https://github.com/JakeRowe113/StreamingDevice-Host.git` | Git repository URL to clone and track for OTA updates |
| `--branch <branch>` | `main` | Git branch to deploy and track |
| `--alongside-desktop` | *off* | Install on a dedicated TTY alongside Ubuntu Desktop without modifying GDM3/GNOME |
| `--tty <number>` | `8` | Virtual terminal number (`3`–`12`) used with `--alongside-desktop` |
| `--reboot` | *off* | Automatically reboot upon completion |

<details>
<summary><strong>What <code>install.sh</code> configures under the hood</strong></summary>

1. **Display & Kiosk Session** — Installs X11, LightDM (with zero-timeout autologin), Openbox (borderless maximized windows), Mesa/VA-API GPU drivers, `unclutter`, and registers `/usr/local/bin/streaming-kiosk-session` with DPMS/blanking disabled, saved `xrandr` display restoration, and an automatic Electron respawn loop.
2. **Audio Stack** — Configures PipeWire, `pipewire-pulse`, `pipewire-alsa`, WirePlumber, Bluetooth audio (`libspa-0.2-bluetooth`), and systemd user lingering so HDMI/analog/Bluetooth audio is ready on boot.
3. **Networking, Bluetooth & Hardware Permissions** — Enables NetworkManager (`nmcli`), BlueZ (`bluetoothctl`), disables boot-blocking `wait-online` services, installs udev rules for USB/2.4 GHz/Bluetooth remotes & gamepads, and adds scoped Polkit & sudoers rules for passwordless reboot/suspend/hibernate, `rfkill`, `power-helper.sh`, and plugin helpers.
4. **Runtime & DRM** — Installs Node.js 20 LTS, clones the repository, installs Electron, overlays the latest **CastLabs Widevine (`+wvcus`)** release, configures AppArmor/SUID sandbox permissions, pre-adds Flathub for plugins, and installs Google Chrome (`amd64`) as a strict Widevine VMP fallback.

</details>

### Local Development

`package.json` and `node_modules/` are intentionally gitignored so OTA Git updates stay clean on kiosk devices. To run locally on a development machine:

```bash
git clone https://github.com/JakeRowe113/StreamingDevice-Host.git
cd StreamingDevice-Host
npm init -y
npm pkg set main=main.js scripts.start="electron ."
npm install --save-dev electron
npm start
```

---

## Architecture

```mermaid
flowchart LR
    Boot["Ubuntu Server Boot"] --> LDM["LightDM Autologin"]
    LDM --> Session["streaming-kiosk-session"]
    Session --> WM["Openbox + PipeWire + xrandr"]
    Session --> Electron["Electron main.js (CastLabs Widevine)"]
    Electron --> Profiles["profiles/profiles.html (Isolated Partitions)"]
    Profiles --> Home["index.html (Home Hub + Hero Banner)"]
    Home --> Viewer["viewer.html (Webview + Flyout Nav)"]
    Home --> Chrome["Google Chrome Kiosk (Strict DRM Fallback)"]
    Home --> Apps["Built-in Apps (Stats · Clock · Lists · Reservations)"]
    Home --> Settings["settings.html (System · Plugins · OTA Updater)"]
    Settings --> Plugins["Native Flatpak & Helper Plugins"]
```

### Repository Layout

```text
StreamingDevice-Host/
├── main.js                   # Electron main process, Widevine CDM, IPC, Chrome/plugin launcher
├── index.html                # Main Home screen, customizable app shelves & live hero banner
├── viewer.html               # Fullscreen webview wrapper with draggable flyout nav & DRM support
├── settings.html             # Appliance settings UI (System, Hardware, Network, Audio, Display, etc.)
├── controller.js             # Gamepad, TV remote, raw evdev, virtual cursor & OSK engine
├── storage.js                # Disk-backed persistent settings store (~/.config/streaming-device/)
├── plugins.js                # On-demand GitHub/Flatpak plugin manager
├── updater.js                # GitHub HTTPS OTA self-updater & branch switcher
├── twitch.js                 # Per-profile Twitch Helix & OAuth Device Code QR flow
├── install.sh                # Fresh Ubuntu Server -> LightDM kiosk automated installer
├── power-helper.sh           # Privileged logind power-key, Wake-from-USB & RTC wakealarm helper
├── profiles/                 # Multi-user profile picker, editor & isolated partition store
├── stats/                    # Live ESPN sports scoreboards & streaming broadcast resolver
├── clock/                    # Persistent background alarms, timers, stopwatch & RTC wake sync
├── reservations/             # Shared screen reservation scheduler
└── lists/                    # Synced personal lists client
```

---

## Controls

| Action | Gamepad | TV Remote / Keyboard |
| :--- | :--- | :--- |
| **Navigate** | D-Pad / Left Stick | Arrow Keys |
| **Confirm / Select** | `A` / `✕` (customizable for Nintendo layout) | `Enter` / `OK` |
| **Back** | `B` / `○` | `Esc` / `BrowserBack` / Right-Click (in webview) |
| **Scroll Page / Webview** | `LT` / `RT` (`L2` / `R2`) | Up / Down |
| **Switch Tabs / Shelves** | `LB` / `RB` (`L1` / `R1`) | `PageUp` / `PageDown` |
| **Virtual Air-Mouse** | Right Stick (`R3` to toggle) | Mouse / Air Mouse |
| **Menu / Flyout** | `Start` / `Options` / tap `Guide` | `ContextMenu` / hover left edge in Viewer |
| **Return Home** | Hold `Guide` (800 ms) or `Select + Start` | `Home` / `BrowserHome` / `Alt + Home` |
| **Volume / Mute** | — | Hardware Volume & Mute keys |

All gamepad and remote bindings, stick deadzones, cursor speed, and button prompt styles can be customized in **Settings → Controllers**.

---

## Integrations & Persistence

Optional integrations can be configured directly from **Settings → Services**:

| Integration | Scope | Purpose |
| :--- | :--- | :--- |
| **TMDB (v3 API)** | Per profile | Featured movie & TV artwork/metadata on the Home banner |
| **Jellyfin** | Per profile | Direct library launch & featured media slides |
| **Twitch (Device Code QR)** | Per profile | Displays live followed creators on the Home banner via QR sign-in |
| **Rowe Lists API** | Per profile | Syncs personal lists in the built-in Lists app |

### Local Storage & Logs

All persistent configuration lives outside the Git repository at `~/.config/streaming-device/` (`chmod 700`) so updates never overwrite user data:

- `settings.json` (+ `.bak`) — Disk-mirrored app settings, API keys, display preferences, profiles, alarms, and reservations (`chmod 600`)
- `updater.json` — OTA repository URL, tracked branch, and auto-update toggle
- `plugins/` — On-demand installed plugin manifests and helper scripts
- `chrome-profiles/<profileId>/` — Per-profile Chrome kiosk sessions for strict DRM apps
- `kiosk.log`, `chrome-kiosk.log`, `plugin-*.log` — Runtime logs for troubleshooting

---

## Roadmap

- [ ] Companion tablet controller mode running the same setup
- [ ] Optional PIN protection on user profiles
- [ ] Restrict Guest profile from editing settings, reservations, alarms, and lists
- [ ] Filter the login screen to the reserving user during an active reservation & match reservation accent colors to profile colors
- [ ] Reservation editing improvements and bug fixes

---

<div align="center">
  <sub>Built for the living room • Powered by Ubuntu, Electron, PipeWire &amp; Openbox</sub>
</div>
