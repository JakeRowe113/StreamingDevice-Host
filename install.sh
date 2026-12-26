#!/usr/bin/env bash
# ==============================================================================
# StreamingDevice-Host — Fresh Ubuntu Server Kiosk Installer
# ==============================================================================
# Configures a fresh Ubuntu Server (22.04 LTS / 24.04 LTS+) installation into a
# turnkey living-room streaming appliance:
#   - X11 + LightDM autologin + Openbox kiosk session (DPMS/blanking disabled)
#   - Dedicated kiosk user with GPU, audio, input, HID, Wi-Fi & Bluetooth access
#   - PipeWire + PulseAudio + ALSA audio stack (HDMI & analog output switching)
#   - NetworkManager (nmcli Wi-Fi management) & BlueZ (bluetoothctl pairing)
#   - Polkit & udev rules for passwordless reboot/shutdown, Wi-Fi, and gamepads
#   - Node.js 20 LTS, StreamingDevice-Host repository, and Electron runtime
#
# Usage:
#   sudo bash install.sh [options]
#   OR
#   curl -fsSL https://raw.githubusercontent.com/JakeRowe113/StreamingDevice-Host/main/install.sh | sudo bash -s -- --reboot
#
# Options:
#   --user <username>     Kiosk Linux username (default: kiosk)
#   --repo <git-url>      Git repository URL
#   --branch <branch>     Git branch to track (default: main)
#   --alongside-desktop   Install alongside Ubuntu Desktop on a dedicated TTY (leaves GDM3/GNOME untouched)
#   --tty <number>        TTY number for --alongside-desktop mode (default: 8, i.e. Ctrl+Alt+F8)
#   --reboot              Automatically reboot when installation finishes
# ==============================================================================

set -euo pipefail

KIOSK_USER="${KIOSK_USER:-kiosk}"
REPO_URL="${REPO_URL:-https://github.com/JakeRowe113/StreamingDevice-Host.git}"
BRANCH_EXPLICIT=false
if [[ -n "${REPO_BRANCH:-}" ]]; then
    BRANCH_EXPLICIT=true
fi
REPO_BRANCH="${REPO_BRANCH:-main}"
ALONGSIDE_DESKTOP=false
KIOSK_TTY=8
AUTO_REBOOT=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --user)
            KIOSK_USER="$2"
            shift 2
            ;;
        --repo)
            REPO_URL="$2"
            shift 2
            ;;
        --branch)
            REPO_BRANCH="$2"
            BRANCH_EXPLICIT=true
            shift 2
            ;;
        --alongside-desktop|--tty8)
            ALONGSIDE_DESKTOP=true
            shift
            ;;
        --tty)
            ALONGSIDE_DESKTOP=true
            KIOSK_TTY="$2"
            shift 2
            ;;
        --reboot)
            AUTO_REBOOT=true
            shift
            ;;
        -h|--help)
            sed -n '2,25p' "$0" | sed 's/^# \?//'
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            exit 1
            ;;
    esac
done

if [[ ! "${KIOSK_TTY}" =~ ^[0-9]+$ || "${KIOSK_TTY}" -lt 3 || "${KIOSK_TTY}" -gt 12 ]]; then
    echo "Invalid --tty value '${KIOSK_TTY}' (choose a TTY between 3 and 12, e.g. 8)." >&2
    exit 1
fi

APP_DIR="/home/${KIOSK_USER}/StreamingDevice-Host"

log_step() {
    printf '\n\033[1;33m==> %s\033[0m\n' "$1"
}

log_ok() {
    printf '\033[1;32m  ✓ %s\033[0m\n' "$1"
}

log_warn() {
    printf '\033[1;31m  ! %s\033[0m\n' "$1" >&2
}

if [[ "${EUID}" -ne 0 ]]; then
    log_warn "Please run this installer as root (e.g. sudo bash install.sh)"
    exit 1
fi

# Interactive branch selector (works even when piped from curl | sudo bash via /dev/tty)
if [[ "${BRANCH_EXPLICIT}" == "false" && -r /dev/tty && -w /dev/tty ]]; then
    log_step "Select StreamingDevice-Host branch to install"
    printf '  1) main        (Stable release - recommended)\n' >/dev/tty
    printf '  2) development (Latest features & testing)\n' >/dev/tty
    while true; do
        printf 'Choose branch [1-2] (default: 1): ' >/dev/tty
        IFS= read -r BRANCH_CHOICE </dev/tty || BRANCH_CHOICE=""
        case "${BRANCH_CHOICE,,}" in
            ""|1|main|stable)
                REPO_BRANCH="main"
                break
                ;;
            2|dev|development)
                REPO_BRANCH="development"
                break
                ;;
            *)
                printf '  Please enter 1 (main) or 2 (development).\n' >/dev/tty
                ;;
        esac
    done
    log_ok "Selected branch: ${REPO_BRANCH}"
fi

if [[ -f /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    if [[ "${ID:-}" != "ubuntu" && "${ID_LIKE:-}" != *"ubuntu"* && "${ID_LIKE:-}" != *"debian"* ]]; then
        log_warn "Detected OS '${PRETTY_NAME:-unknown}'. This script targets Ubuntu Server 22.04/24.04+."
    fi
fi

# Pick the first available package candidate across Ubuntu 22.04 / 24.04 (t64)
pick_pkg() {
    local candidate
    for candidate in "$@"; do
        if apt-cache show "$candidate" >/dev/null 2>&1; then
            echo "$candidate"
            return 0
        fi
    done
    return 1
}

# ==============================================================================
# 1. APT Update & System Packages
# ==============================================================================
log_step "Updating apt package index and installing system dependencies"

export DEBIAN_FRONTEND=noninteractive

apt-get update -y

if [[ "${ALONGSIDE_DESKTOP}" != true ]]; then
    # Preseed LightDM as the default display manager so apt never prompts interactively
    apt-get install -y debconf-utils
    echo "lightdm shared/default-x-display-manager select lightdm" | debconf-set-selections
fi

PKG_ASOUND="$(pick_pkg libasound2t64 libasound2 || true)"
PKG_GTK3="$(pick_pkg libgtk-3-0t64 libgtk-3-0 || true)"
PKG_ATK="$(pick_pkg libatk1.0-0t64 libatk1.0-0 || true)"
PKG_ATK_BRIDGE="$(pick_pkg libatk-bridge2.0-0t64 libatk-bridge2.0-0 || true)"
PKG_CUPS="$(pick_pkg libcups2t64 libcups2 || true)"
PKG_POLKIT="$(pick_pkg polkitd policykit-1 || true)"
PKG_UNCLUTTER="$(pick_pkg unclutter-xfixes unclutter || true)"
PKG_XCVT="$(pick_pkg xcvt || true)"
PKG_YARU_SOUND="$(pick_pkg yaru-theme-sound || true)"
PKG_WIRELESS="$(pick_pkg iw wireless-tools || true)"

PACKAGES=(
    # Core utilities
    ca-certificates
    curl
    gnupg
    git
    jq
    unzip
    sudo
    dbus-x11
    dbus-user-session
    libpam-systemd
    pciutils
    usbutils
    iproute2
    # X11 & Openbox window manager
    xorg
    xserver-xorg-video-all
    xserver-xorg-input-all
    x11-xserver-utils
    xdotool
    cifs-utils
    xinit
    openbox
    picom
    # GPU / VA-API / VDPAU / Mesa hardware acceleration (Intel, AMD, NVIDIA)
    libgl1-mesa-dri
    mesa-va-drivers
    mesa-vdpau-drivers
    mesa-vulkan-drivers
    libvdpau1
    vainfo
    # Electron shared libraries & fonts
    libnss3
    libdrm2
    libxkbcommon0
    libxcomposite1
    libxdamage1
    libxfixes3
    libxrandr2
    libgbm1
    libpango-1.0-0
    libcairo2
    libxss1
    libxtst6
    libxshmfence1
    fonts-liberation
    fonts-dejavu-core
    fonts-noto-color-emoji
    # Audio stack (PipeWire + PulseAudio compatibility + ALSA + Bluetooth audio + test sounds)
    pipewire
    pipewire-pulse
    pipewire-alsa
    libspa-0.2-bluetooth
    wireplumber
    pulseaudio-utils
    alsa-utils
    sound-theme-freedesktop
    rtkit
    # Networking (nmcli Wi-Fi management + host WAN lockdown firewall)
    network-manager
    wpasupplicant
    iw
    rfkill
    iptables
    # Bluetooth, Gamepad & Plugin (Flatpak) support
    bluez
    joystick
    flatpak
)

if [[ "${ALONGSIDE_DESKTOP}" != true ]]; then
    PACKAGES+=(lightdm lightdm-gtk-greeter)
fi

for opt_pkg in "$PKG_ASOUND" "$PKG_GTK3" "$PKG_ATK" "$PKG_ATK_BRIDGE" "$PKG_CUPS" "$PKG_POLKIT" "$PKG_UNCLUTTER" "$PKG_XCVT" "$PKG_YARU_SOUND"; do
    if [[ -n "$opt_pkg" ]]; then
        PACKAGES+=("$opt_pkg")
    fi
done

apt-get install -y --no-install-recommends "${PACKAGES[@]}"
log_ok "System, X11, LightDM, audio, network, and Bluetooth packages installed"

# ==============================================================================
# 2. Node.js 20 LTS
# ==============================================================================
log_step "Ensuring Node.js 20 LTS and npm are installed"

NEED_NODE=true
if command -v node >/dev/null 2>&1; then
    NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
    if [[ "${NODE_MAJOR}" -ge 18 ]]; then
        NEED_NODE=false
        log_ok "Existing Node.js $(node -v) satisfies requirements"
    fi
fi

if [[ "$NEED_NODE" == true ]]; then
    mkdir -p /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
        | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" \
        > /etc/apt/sources.list.d/nodesource.list
    apt-get update -y
    apt-get install -y nodejs
fi

if ! command -v npm >/dev/null 2>&1; then
    apt-get update -y
    apt-get install -y npm
fi

log_ok "Ready with Node.js $(node -v) and npm $(npm -v)"

# ==============================================================================
# 3. Create Kiosk User & Hardware Groups
# ==============================================================================
log_step "Configuring kiosk user '${KIOSK_USER}' and device groups"

groupadd -f nopasswdlogin
groupadd -f input
groupadd -f plugdev
groupadd -f netdev
groupadd -f audio
groupadd -f video
groupadd -f render

if ! id -u "${KIOSK_USER}" >/dev/null 2>&1; then
    useradd -m -s /bin/bash "${KIOSK_USER}"
    passwd -d "${KIOSK_USER}" >/dev/null 2>&1 || true
    log_ok "Created user '${KIOSK_USER}'"
else
    log_ok "User '${KIOSK_USER}' already exists"
fi

KIOSK_GROUPS=(video render audio input plugdev bluetooth netdev dialout cdrom nopasswdlogin)
for grp in "${KIOSK_GROUPS[@]}"; do
    if getent group "$grp" >/dev/null 2>&1; then
        usermod -aG "$grp" "${KIOSK_USER}"
    fi
done
log_ok "Added '${KIOSK_USER}' to hardware, audio, input, and autologin groups"

# Hide kiosk user from desktop login screens (GDM3, LightDM, SDDM)
mkdir -p /var/lib/AccountsService/users
cat > "/var/lib/AccountsService/users/${KIOSK_USER}" <<'EOF'
[User]
SystemAccount=true
EOF
chmod 0644 "/var/lib/AccountsService/users/${KIOSK_USER}"
systemctl restart accounts-daemon.service >/dev/null 2>&1 || true

# LightDM also checks /etc/lightdm/users.conf -> [UserList] hidden-users
if [[ -d /etc/lightdm ]]; then
    if [[ -f /etc/lightdm/users.conf ]]; then
        if grep -qE '^hidden-users=' /etc/lightdm/users.conf; then
            if ! grep -qE "^hidden-users=.*\b${KIOSK_USER}\b" /etc/lightdm/users.conf; then
                sed -i -E "s|^hidden-users=(.*)$|hidden-users=\1 ${KIOSK_USER}|" /etc/lightdm/users.conf
            fi
        else
            printf '\n[UserList]\nhidden-users=%s\n' "${KIOSK_USER}" >> /etc/lightdm/users.conf
        fi
    else
        cat > /etc/lightdm/users.conf <<EOF
[UserList]
minimum-uid=500
hidden-users=nobody nobody4 noaccess ${KIOSK_USER}
hidden-shells=/bin/false /usr/sbin/nologin /sbin/nologin
EOF
    fi
fi

# SDDM (if present)
if [[ -d /etc/sddm.conf.d ]]; then
    cat > /etc/sddm.conf.d/99-hide-kiosk.conf <<EOF
[Users]
HideUsers=${KIOSK_USER}
EOF
fi
log_ok "Hidden '${KIOSK_USER}' from desktop login screens (AccountsService, LightDM, SDDM)"

# ==============================================================================
# 4. NetworkManager, Bluetooth, Udev & Polkit Privileges
# ==============================================================================
log_step "Configuring NetworkManager, Bluetooth, udev controller rules, and Polkit"

if [[ "${ALONGSIDE_DESKTOP}" != true ]]; then
    # Allow NetworkManager to manage Wi-Fi and Ethernet interfaces on Ubuntu Server
    mkdir -p /etc/NetworkManager/conf.d
    touch /etc/NetworkManager/conf.d/10-globally-managed-devices.conf
    cat > /etc/NetworkManager/conf.d/99-streaming-kiosk.conf <<'EOF'
[main]
plugins=ifupdown,keyfile

[ifupdown]
managed=true

[device]
wifi.scan-rand-mac-address=no
EOF

    systemctl enable NetworkManager.service >/dev/null 2>&1 || true
    systemctl start NetworkManager.service >/dev/null 2>&1 || true

    # Remove 2-minute boot hang waiting for network connectivity
    systemctl disable --now systemd-networkd-wait-online.service >/dev/null 2>&1 || true
    systemctl mask systemd-networkd-wait-online.service >/dev/null 2>&1 || true
    systemctl disable --now NetworkManager-wait-online.service >/dev/null 2>&1 || true
    systemctl mask NetworkManager-wait-online.service >/dev/null 2>&1 || true
else
    log_ok "Alongside-desktop mode: keeping existing Ubuntu Desktop NetworkManager & display manager intact"
fi

systemctl enable bluetooth.service >/dev/null 2>&1 || true
systemctl start bluetooth.service >/dev/null 2>&1 || true
rfkill unblock wifi bluetooth >/dev/null 2>&1 || true

# Udev rules for USB / 2.4GHz / Bluetooth TV remotes, gamepads, and WebHID access
cat > /etc/udev/rules.d/99-streaming-kiosk-input.rules <<'EOF'
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", MODE="0660", GROUP="plugdev", TAG+="uaccess"
SUBSYSTEM=="input", KERNEL=="js[0-9]*", MODE="0660", GROUP="input", TAG+="uaccess"
SUBSYSTEM=="input", KERNEL=="event[0-9]*", MODE="0660", GROUP="input", TAG+="uaccess"
EOF
udevadm control --reload-rules >/dev/null 2>&1 || true
udevadm trigger --subsystem-match=input --subsystem-match=hidraw >/dev/null 2>&1 || true

# Polkit JS rules (Ubuntu 24.04+ / polkit >= 0.106)
if [[ -d /etc/polkit-1/rules.d ]] || mkdir -p /etc/polkit-1/rules.d; then
    cat > /etc/polkit-1/rules.d/49-streaming-kiosk.rules <<EOF
polkit.addRule(function(action, subject) {
    if (subject.user === "${KIOSK_USER}") {
        if (action.id === "org.freedesktop.login1.reboot" ||
            action.id === "org.freedesktop.login1.reboot-multiple-sessions" ||
            action.id === "org.freedesktop.login1.power-off" ||
            action.id === "org.freedesktop.login1.power-off-multiple-sessions" ||
            action.id.indexOf("org.freedesktop.NetworkManager.") === 0 ||
            action.id.indexOf("org.freedesktop.timedate1.") === 0 ||
            action.id.indexOf("org.bluez.") === 0 ||
            action.id === "org.freedesktop.urfkill.block" ||
            action.id === "org.freedesktop.rfkill.privilege") {
            return polkit.Result.YES;
        }
    }
});
EOF
fi

# Polkit .pkla fallback (Ubuntu 22.04 / polkit < 0.106)
mkdir -p /etc/polkit-1/localauthority/50-local.d
cat > /etc/polkit-1/localauthority/50-local.d/49-streaming-kiosk.pkla <<EOF
[Streaming Kiosk Power, Wi-Fi, and Bluetooth Permissions]
Identity=unix-user:${KIOSK_USER}
Action=org.freedesktop.login1.reboot;org.freedesktop.login1.reboot-multiple-sessions;org.freedesktop.login1.power-off;org.freedesktop.login1.power-off-multiple-sessions;org.freedesktop.NetworkManager.*;org.freedesktop.timedate1.*;org.bluez.*
ResultAny=yes
ResultInactive=yes
ResultActive=yes
EOF

# Sudoers rules for shutdown/rfkill and root-owned helper scripts ONLY
LIBEXEC_DIR="/usr/local/libexec/streaming-device"
mkdir -p "${LIBEXEC_DIR}"
chown root:root "${LIBEXEC_DIR}"
chmod 0755 "${LIBEXEC_DIR}"

cat > /etc/sudoers.d/streaming-kiosk <<EOF
${KIOSK_USER} ALL=(root) NOPASSWD: /sbin/shutdown, /usr/sbin/rfkill, /usr/bin/systemctl reboot, /usr/bin/systemctl poweroff, ${LIBEXEC_DIR}/*-helper.sh
EOF
chmod 0440 /etc/sudoers.d/streaming-kiosk

# Pre-configure Flathub remote for the kiosk user so optional plugins (e.g. Steam Link) install with one click
if command -v flatpak >/dev/null 2>&1; then
    sudo -u "${KIOSK_USER}" flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo >/dev/null 2>&1 || true
fi

# Install Google Chrome (amd64) for strict Widevine VMP streaming services (e.g. Disney+)
if [[ "$(dpkg --print-architecture 2>/dev/null || uname -m)" == "amd64" ]] && ! command -v google-chrome-stable >/dev/null 2>&1; then
    log_step "Installing Google Chrome (Widevine VMP fallback for Disney+)"
    TMP_CHROME_DEB="/tmp/google-chrome-stable_current_amd64.deb"
    if curl -fsSL "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb" -o "${TMP_CHROME_DEB}"; then
        apt-get install -y -qq "${TMP_CHROME_DEB}" || apt-get install -f -y -qq
        rm -f "${TMP_CHROME_DEB}"
        log_ok "Installed Google Chrome for strict DRM playback"
    else
        log_warn "Could not download Google Chrome; Disney+ will fall back to Electron webview"
    fi
fi

log_ok "Configured NetworkManager, Bluetooth, Flatpak, udev input rules, and Polkit permissions"

# ==============================================================================
# 5. Clone StreamingDevice-Host & Install Electron
# ==============================================================================
log_step "Downloading StreamingDevice-Host (${REPO_BRANCH}) into ${APP_DIR}"

if [[ -d "${APP_DIR}/.git" ]]; then
    sudo -u "${KIOSK_USER}" git -C "${APP_DIR}" remote set-url origin "${REPO_URL}"
    sudo -u "${KIOSK_USER}" git -C "${APP_DIR}" fetch origin "${REPO_BRANCH}"
    sudo -u "${KIOSK_USER}" git -C "${APP_DIR}" checkout -B "${REPO_BRANCH}" "origin/${REPO_BRANCH}"
else
    rm -rf "${APP_DIR}"
    sudo -u "${KIOSK_USER}" git clone --branch "${REPO_BRANCH}" "${REPO_URL}" "${APP_DIR}"
fi
chmod +x "${APP_DIR}/power-helper.sh" "${APP_DIR}/network-helper.sh" 2>/dev/null || true

# Sync root-owned copies of privileged helper scripts into /usr/local/libexec/streaming-device
for helper_name in power-helper.sh network-helper.sh smb-helper.sh; do
    if [[ -f "${APP_DIR}/${helper_name}" ]]; then
        install -o root -g root -m 0755 "${APP_DIR}/${helper_name}" "${LIBEXEC_DIR}/${helper_name}"
    fi
done
# Automatically install any installed plugin's *-helper.sh script (no hardcoded plugin list in Host)
shopt -s nullglob
for plugin_helper in /home/${KIOSK_USER}/.config/streaming-device/plugins/*/*-helper.sh; do
    install -o root -g root -m 0755 "${plugin_helper}" "${LIBEXEC_DIR}/$(basename "${plugin_helper}")"
done
shopt -u nullglob
log_ok "Installed root-owned privileged helpers in ${LIBEXEC_DIR}"

# Create untracked local package.json (preserved across OTA git updates)
if [[ ! -f "${APP_DIR}/package.json" ]]; then
    cat > "${APP_DIR}/package.json" <<'EOF'
{
  "name": "streaming-device-host",
  "version": "1.0.0",
  "private": true,
  "description": "StreamingDevice-Host Kiosk Application",
  "main": "main.js",
  "scripts": {
    "start": "electron ."
  }
}
EOF
    chown "${KIOSK_USER}:${KIOSK_USER}" "${APP_DIR}/package.json"
fi

# Configure updater.json for the kiosk user
CONFIG_DIR="/home/${KIOSK_USER}/.config/streaming-device"
mkdir -p "${CONFIG_DIR}"
if [[ ! -f "${CONFIG_DIR}/updater.json" ]]; then
    cat > "${CONFIG_DIR}/updater.json" <<EOF
{
  "repoUrl": "${REPO_URL}",
  "branch": "${REPO_BRANCH}",
  "autoUpdateOnBoot": false,
  "lastCheckedAt": null
}
EOF
else
    # Keep updater.json synced with the selected install branch
    TMP_UPDATER="$(mktemp)"
    if jq --arg br "${REPO_BRANCH}" --arg url "${REPO_URL}" '.branch = $br | .repoUrl = $url' "${CONFIG_DIR}/updater.json" > "${TMP_UPDATER}" 2>/dev/null; then
        mv "${TMP_UPDATER}" "${CONFIG_DIR}/updater.json"
    else
        rm -f "${TMP_UPDATER}"
    fi
fi
chmod 0700 "${CONFIG_DIR}"
chown -R "${KIOSK_USER}:${KIOSK_USER}" "/home/${KIOSK_USER}/.config"

log_step "Installing Widevine DRM-enabled Electron runtime in ${APP_DIR} (this may take a minute)"
sudo -u "${KIOSK_USER}" bash -lc "cd '${APP_DIR}' && npm install --omit=dev electron"

# Overlay CastLabs Widevine-enabled Electron (+wvcus) so DRM streaming services (Disney+, Netflix, Hulu, Max, etc.) play natively
ARCH_NAME="$(dpkg --print-architecture 2>/dev/null || uname -m)"
case "${ARCH_NAME}" in
    amd64|x86_64) EV_ARCH="x64" ;;
    arm64|aarch64) EV_ARCH="arm64" ;;
    *) EV_ARCH="x64" ;;
esac
CASTLABS_URL="$(curl -fsSL -H "User-Agent: StreamingDevice-Host" "https://api.github.com/repos/castlabs/electron-releases/releases?per_page=20" 2>/dev/null \
    | jq -r --arg arch "linux-${EV_ARCH}.zip" '[.[] | select(.draft == false and .prerelease == false and (.tag_name | contains("+wvcus"))) | .assets[] | select(.name | startswith("electron-v") and endswith($arch)) | .browser_download_url] | first // empty' || true)"
if [[ -n "${CASTLABS_URL}" ]]; then
    log_ok "Downloading Widevine-enabled Electron (${EV_ARCH}): ${CASTLABS_URL##*/}"
    TMP_EV_ZIP="/tmp/electron-widevine.zip"
    if curl -fsSL -H "User-Agent: StreamingDevice-Host" "${CASTLABS_URL}" -o "${TMP_EV_ZIP}"; then
        rm -rf "${APP_DIR}/node_modules/electron/dist"
        mkdir -p "${APP_DIR}/node_modules/electron/dist"
        unzip -qo "${TMP_EV_ZIP}" -d "${APP_DIR}/node_modules/electron/dist"
        rm -f "${TMP_EV_ZIP}"
        chown -R "${KIOSK_USER}:${KIOSK_USER}" "${APP_DIR}/node_modules/electron/dist"
        log_ok "Installed CastLabs Widevine-enabled Electron ($(cat "${APP_DIR}/node_modules/electron/dist/version" 2>/dev/null || echo 'wvcus'))"
    else
        log_warn "Widevine Electron download failed; keeping standard Electron"
    fi
else
    log_warn "Could not resolve CastLabs +wvcus release URL from GitHub API; keeping standard Electron"
fi

# Fix Electron SUID sandbox permissions & Ubuntu 24.04+ AppArmor userns profile
CHROME_SANDBOX="${APP_DIR}/node_modules/electron/dist/chrome-sandbox"
ELECTRON_BIN="${APP_DIR}/node_modules/electron/dist/electron"
if [[ -f "${CHROME_SANDBOX}" ]]; then
    chown root:root "${CHROME_SANDBOX}"
    chmod 4755 "${CHROME_SANDBOX}"
fi

if [[ -d /etc/apparmor.d ]] && command -v apparmor_parser >/dev/null 2>&1; then
    cat > /etc/apparmor.d/streaming-device-electron <<EOF
abi <abi/4.0>,
include <tunables/global>

profile streaming-device-electron "${ELECTRON_BIN}" flags=(unconfined) {
  userns,
  include if exists <local/streaming-device-electron>
}
EOF
    apparmor_parser -r /etc/apparmor.d/streaming-device-electron >/dev/null 2>&1 || true
fi

log_ok "StreamingDevice-Host and Electron installed successfully"

# ==============================================================================
# 6. Configure PipeWire, Openbox, Kiosk Session & LightDM / Dedicated TTY
# ==============================================================================
if [[ "${ALONGSIDE_DESKTOP}" == true ]]; then
    log_step "Configuring dedicated TTY${KIOSK_TTY} X11 kiosk session (alongside Ubuntu Desktop)"
else
    log_step "Configuring X11 kiosk session and LightDM autologin"
fi

# Enable PipeWire user sockets globally and linger for kiosk user so audio is always ready on boot
systemctl --global enable pipewire.socket pipewire-pulse.socket wireplumber.service >/dev/null 2>&1 || true
loginctl enable-linger "${KIOSK_USER}" >/dev/null 2>&1 || true

# Minimal Openbox config (disables window borders & accidental desktop popups)
OPENBOX_DIR="/home/${KIOSK_USER}/.config/openbox"
mkdir -p "${OPENBOX_DIR}"
cat > "${OPENBOX_DIR}/rc.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc" xmlns:xi="http://www.w3.org/2001/XInclude">
  <Desktops><number>1</number></Desktops>
  <applications>
    <application class="*">
      <decor>no</decor>
      <maximized>yes</maximized>
    </application>
  </applications>
</openbox_config>
EOF
chown -R "${KIOSK_USER}:${KIOSK_USER}" "/home/${KIOSK_USER}/.config"

# Create the X11 kiosk session launcher with automatic Electron respawn
cat > /usr/local/bin/streaming-kiosk-session <<EOF
#!/usr/bin/env bash
export HOME="/home/${KIOSK_USER}"
export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}"
cd "${APP_DIR}" || exit 1

# Prefer systemd's user D-Bus socket so systemctl --user and PipeWire work reliably
if [[ -z "\${DBUS_SESSION_BUS_ADDRESS:-}" && -S "\${XDG_RUNTIME_DIR}/bus" ]]; then
    export DBUS_SESSION_BUS_ADDRESS="unix:path=\${XDG_RUNTIME_DIR}/bus"
elif [[ -z "\${DBUS_SESSION_BUS_ADDRESS:-}" ]] && command -v dbus-launch >/dev/null 2>&1; then
    eval "\$(dbus-launch --sh-syntax --exit-with-session)"
fi

# Ensure PipeWire + PulseAudio compatibility layer + WirePlumber are running
systemctl --user start pipewire.socket pipewire-pulse.socket pipewire.service pipewire-pulse.service wireplumber.service >/dev/null 2>&1 || true
# Re-probe ALSA cards once this VT session is active (critical in --alongside-desktop mode)
systemctl --user restart wireplumber.service >/dev/null 2>&1 || true
if ! pgrep -u "\$(id -u)" -x pipewire >/dev/null 2>&1 && command -v pipewire >/dev/null 2>&1; then
    pipewire >/dev/null 2>&1 &
    sleep 0.5
    command -v pipewire-pulse >/dev/null 2>&1 && pipewire-pulse >/dev/null 2>&1 &
    command -v wireplumber >/dev/null 2>&1 && wireplumber >/dev/null 2>&1 &
fi

# Prevent TV screen blanking, screensaver, and DPMS standby during playback
xset s off || true
xset s noblank || true
xset -dpms || true

# Restore saved display resolution / refresh rate / orientation before Electron launches
SETTINGS_JSON="/home/${KIOSK_USER}/.config/streaming-device/settings.json"
if [[ -f "\${SETTINGS_JSON}" ]] && command -v jq >/dev/null 2>&1 && command -v xrandr >/dev/null 2>&1; then
    DISP_OUT="\$(jq -r '.system_display_output // empty' "\${SETTINGS_JSON}" 2>/dev/null || true)"
    DISP_MODE="\$(jq -r '.system_display_mode_name // .system_display_res // empty' "\${SETTINGS_JSON}" 2>/dev/null || true)"
    DISP_RATE="\$(jq -r '.system_display_rate // empty' "\${SETTINGS_JSON}" 2>/dev/null || true)"
    DISP_ROT="\$(jq -r '.system_display_orientation // "normal"' "\${SETTINGS_JSON}" 2>/dev/null || true)"
    if [[ -n "\${DISP_OUT}" && -n "\${DISP_MODE}" && "\${DISP_OUT}" != "Primary-Display" ]]; then
        XR_ARGS=(--output "\${DISP_OUT}" --mode "\${DISP_MODE}")
        [[ -n "\${DISP_RATE}" ]] && XR_ARGS+=(--rate "\${DISP_RATE}")
        [[ -n "\${DISP_ROT}" && "\${DISP_ROT}" != "normal" ]] && XR_ARGS+=(--rotate "\${DISP_ROT}")
        xrandr "\${XR_ARGS[@]}" >/dev/null 2>&1 || xrandr --output "\${DISP_OUT}" --mode "\${DISP_MODE}" >/dev/null 2>&1 || true
    fi
fi

# Set solid black root window background
xsetroot -solid "#000000" >/dev/null 2>&1 || true

# Start lightweight X11 compositor so transparent overlays (Chrome flyout, system toasts) render without black boxes
if command -v picom >/dev/null 2>&1; then
    picom --backend xrender --no-fading-openclose --daemon >/dev/null 2>&1 || true
fi

# Hide mouse cursor after 4 seconds of inactivity (reappears immediately on move)
if command -v unclutter >/dev/null 2>&1; then
    unclutter -idle 4 -root >/dev/null 2>&1 &
fi

# Launch lightweight window manager for fullscreen/webview/xrandr handling
openbox --config-file "${OPENBOX_DIR}/rc.xml" &

# Keep kiosk running — automatically respawns Electron after updates or exits
while true; do
    cd "${APP_DIR}" || sleep 2
    SANDBOX_ARGS=()
    if [[ ! -u "${APP_DIR}/node_modules/electron/dist/chrome-sandbox" ]]; then
        SANDBOX_ARGS+=(--no-sandbox)
    fi
    "${APP_DIR}/node_modules/.bin/electron" "${APP_DIR}" \\
        --enable-gpu-rasterization \\
        --ignore-gpu-blocklist \\
        "\${SANDBOX_ARGS[@]}" >> "/home/${KIOSK_USER}/.config/streaming-device/kiosk.log" 2>&1 || true
    sleep 1
done
EOF
chmod 0755 /usr/local/bin/streaming-kiosk-session

if [[ "${ALONGSIDE_DESKTOP}" == true ]]; then
    # Allow Xorg to start on dedicated TTY without taking over GDM3 / Ubuntu Desktop
    mkdir -p /etc/X11
    cat > /etc/X11/Xwrapper.config <<'EOF'
allowed_users=anybody
needs_root_rights=yes
EOF

    # Helper that picks the first free X11 display (:1..:9) and launches Openbox + Electron on TTY${KIOSK_TTY}
    cat > /usr/local/bin/streaming-kiosk-tty-launch <<EOF
#!/usr/bin/env bash
set -euo pipefail
DISP=""
for n in 1 2 3 4 5 6 7 8 9; do
    if [[ ! -S "/tmp/.X11-unix/X\${n}" ]]; then
        DISP=":\${n}"
        break
    fi
done
DISP="\${DISP:-:8}"
exec /usr/bin/xinit /usr/local/bin/streaming-kiosk-session -- "\${DISP}" "vt${KIOSK_TTY}" -keeptty -nolisten tcp
EOF
    chmod 0755 /usr/local/bin/streaming-kiosk-tty-launch

    # Dedicated systemd service bound to /dev/tty${KIOSK_TTY} (does not steal focus on boot)
    cat > /etc/systemd/system/streaming-kiosk-tty.service <<EOF
[Unit]
Description=StreamingDevice-Host Kiosk on TTY${KIOSK_TTY}
After=systemd-user-sessions.service network.target sound.target bluetooth.service
Conflicts=getty@tty${KIOSK_TTY}.service

[Service]
User=${KIOSK_USER}
PAMName=login
TTYPath=/dev/tty${KIOSK_TTY}
StandardInput=tty
StandardOutput=journal
StandardError=journal
UtmpIdentifier=tty${KIOSK_TTY}
TTYReset=no
TTYVHangup=no
ExecStart=/usr/local/bin/streaming-kiosk-tty-launch
Restart=on-failure
RestartSec=3

[Install]
WantedBy=graphical.target
EOF

    # Convenience commands to jump into or stop TV Mode from Ubuntu Desktop
    cat > /usr/local/bin/streaming-kiosk-start <<EOF
#!/usr/bin/env bash
systemctl start streaming-kiosk-tty.service
chvt ${KIOSK_TTY}
EOF
    chmod 0755 /usr/local/bin/streaming-kiosk-start

    cat > /usr/local/bin/streaming-kiosk-stop <<'EOF'
#!/usr/bin/env bash
chvt 2 2>/dev/null || chvt 1 2>/dev/null || true
systemctl stop streaming-kiosk-tty.service
EOF
    chmod 0755 /usr/local/bin/streaming-kiosk-stop

    # Register an Ubuntu Applications menu entry to launch/switch to TV Mode
    mkdir -p /usr/share/applications
    cat > /usr/share/applications/streaming-kiosk-tty.desktop <<EOF
[Desktop Entry]
Name=Streaming Hub (TTY${KIOSK_TTY})
Comment=Switch to StreamingDevice-Host on TTY${KIOSK_TTY} (Ctrl+Alt+F${KIOSK_TTY})
Exec=pkexec /usr/local/bin/streaming-kiosk-start
Icon=video-display
Terminal=false
Type=Application
Categories=AudioVideo;Video;
EOF

    systemctl daemon-reload
    systemctl enable streaming-kiosk-tty.service >/dev/null 2>&1 || true

    log_ok "Configured dedicated TTY${KIOSK_TTY} kiosk service (Ubuntu Desktop & GDM3 untouched)"

    printf '\n\033[1;32m======================================================================\033[0m\n'
    printf '\033[1;32m  StreamingDevice-Host (Alongside Desktop — TTY%s) Complete!\033[0m\n' "${KIOSK_TTY}"
    printf '\033[1;32m======================================================================\033[0m\n'
    printf '  Kiosk User      : %s\n' "${KIOSK_USER}"
    printf '  App Folder      : %s\n' "${APP_DIR}"
    printf '  Log File        : /home/%s/.config/streaming-device/kiosk.log\n' "${KIOSK_USER}"
    printf '  Switch to Hub   : Ctrl+Alt+F%s  (or run: sudo streaming-kiosk-start)\n' "${KIOSK_TTY}"
    printf '  Back to Desktop : Ctrl+Alt+F2   (or Ctrl+Alt+F1)\n'
    printf '  Stop Hub        : sudo streaming-kiosk-stop\n\n'

    if [[ "${AUTO_REBOOT}" == true ]]; then
        log_step "Rebooting now..."
        reboot
    else
        printf 'Run \033[1;33msudo streaming-kiosk-start\033[0m now to jump straight into TTY%s (or press Ctrl+Alt+F%s after reboot)!\n\n' "${KIOSK_TTY}" "${KIOSK_TTY}"
    fi
else
    # Register XSession entry for LightDM
    mkdir -p /usr/share/xsessions
    cat > /usr/share/xsessions/streaming-kiosk.desktop <<'EOF'
[Desktop Entry]
Name=Streaming Device Kiosk
Comment=Fullscreen Electron Streaming Hub
Exec=/usr/local/bin/streaming-kiosk-session
Type=Application
EOF

    # Pin AccountsService session for the kiosk user (keep hidden from greeter user lists)
    mkdir -p /var/lib/AccountsService/users
    cat > "/var/lib/AccountsService/users/${KIOSK_USER}" <<'EOF'
[User]
Session=streaming-kiosk
XSession=streaming-kiosk
SystemAccount=true
EOF

    # Configure LightDM autologin
    echo "/usr/sbin/lightdm" > /etc/X11/default-display-manager
    mkdir -p /etc/lightdm/lightdm.conf.d
    cat > /etc/lightdm/lightdm.conf.d/50-streaming-kiosk.conf <<EOF
[Seat:*]
autologin-guest=false
autologin-user=${KIOSK_USER}
autologin-user-timeout=0
autologin-session=streaming-kiosk
user-session=streaming-kiosk
xserver-command=X -bs -core
EOF

    systemctl set-default graphical.target
    systemctl enable lightdm.service

    log_ok "Configured LightDM autologin and streaming-kiosk X11 session"

    printf '\n\033[1;32m======================================================================\033[0m\n'
    printf '\033[1;32m  StreamingDevice-Host Kiosk Setup Complete!\033[0m\n'
    printf '\033[1;32m======================================================================\033[0m\n'
    printf '  Kiosk User : %s\n' "${KIOSK_USER}"
    printf '  App Folder : %s\n' "${APP_DIR}"
    printf '  Log File   : /home/%s/.config/streaming-device/kiosk.log\n' "${KIOSK_USER}"
    printf '  Session    : LightDM -> Openbox -> Electron Kiosk (auto-respawn)\n\n'

    if [[ "${AUTO_REBOOT}" == true ]]; then
        log_step "Rebooting into kiosk mode now..."
        reboot
    else
        printf 'Run \033[1;33msudo reboot\033[0m (or \033[1;33msudo systemctl start lightdm\033[0m) to launch the kiosk!\n\n'
    fi
fi
