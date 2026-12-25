#!/usr/bin/env bash
# ==============================================================================
# smb-helper.sh
# Privileged SMB / CIFS network share mount helper for StreamingDevice-Host.
# Subcommands:
#   mount <//host/share> </mnt/name> <uid> <gid> <persist:1|0>
#       (Reads optional credentials JSON/lines from stdin: username, password, domain)
#   unmount </mnt/name>
#   remove </mnt/name>
# ==============================================================================

set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

ACTION="${1:-}"
CRED_DIR="/etc/streaming-device-smb"
FSTAB_TAG="# streaming-device-smb"

validate_mount_point() {
    local mp="$1"
    if [[ ! "${mp}" =~ ^/mnt/[a-zA-Z0-9._-]+$ ]]; then
        echo "Mount point must be directly under /mnt/ (e.g. /mnt/media): ${mp}" >&2
        exit 1
    fi
}

validate_share() {
    local sh="$1"
    if [[ ! "${sh}" =~ ^//[^/[:space:]]+/.+$ ]] || [[ "${sh}" == *".."* ]]; then
        echo "Invalid SMB share path (expected //host/share): ${sh}" >&2
        exit 1
    fi
}

cred_file_for() {
    local mp="$1"
    local base
    base="$(basename "${mp}")"
    echo "${CRED_DIR}/${base}.cred"
}

remove_fstab_entry() {
    local mp="$1"
    if [[ -f /etc/fstab ]]; then
        local tmp_fstab
        tmp_fstab="$(mktemp)"
        awk -v mp="${mp}" -v tag="${FSTAB_TAG}" '
            index($0, tag) > 0 && $2 == mp { next }
            { print }
        ' /etc/fstab > "${tmp_fstab}"
        cat "${tmp_fstab}" > /etc/fstab
        rm -f "${tmp_fstab}"
    fi
}

do_mount() {
    local share="${1:-}"
    local mp="${2:-}"
    local uid="${3:-1000}"
    local gid="${4:-1000}"
    local persist="${5:-1}"

    validate_share "${share}"
    validate_mount_point "${mp}"
    [[ "${uid}" =~ ^[0-9]+$ ]] || uid="1000"
    [[ "${gid}" =~ ^[0-9]+$ ]] || gid="1000"

    if ! command -v mount.cifs >/dev/null 2>&1; then
        echo "Installing cifs-utils..."
        apt-get update -qq
        apt-get install -y cifs-utils
    fi

    # Read optional credentials from stdin (line 1: username, line 2: password, line 3: domain)
    local smb_user=""
    local smb_pass=""
    local smb_domain=""
    if [[ ! -t 0 ]]; then
        IFS= read -r smb_user || true
        IFS= read -r smb_pass || true
        IFS= read -r smb_domain || true
    fi

    mkdir -p "${mp}" "${CRED_DIR}"
    chmod 0700 "${CRED_DIR}"

    local cred_path
    cred_path="$(cred_file_for "${mp}")"
    local mount_opts="uid=${uid},gid=${gid},iocharset=utf8,file_mode=0664,dir_mode=0775"

    if [[ -n "${smb_user}" ]]; then
        {
            printf 'username=%s\n' "${smb_user}"
            printf 'password=%s\n' "${smb_pass}"
            if [[ -n "${smb_domain}" ]]; then
                printf 'domain=%s\n' "${smb_domain}"
            fi
        } > "${cred_path}"
        chmod 0600 "${cred_path}"
        chown root:root "${cred_path}"
        mount_opts="credentials=${cred_path},${mount_opts}"
    else
        rm -f "${cred_path}"
        mount_opts="guest,${mount_opts}"
    fi

    # Unmount first if already mounted at this mount point
    if mountpoint -q "${mp}" 2>/dev/null; then
        umount "${mp}" 2>/dev/null || umount -l "${mp}" 2>/dev/null || true
    fi

    # Mount the CIFS share
    mount -t cifs "${share}" "${mp}" -o "${mount_opts}"

    # Persist in /etc/fstab if requested (escape spaces as \040 for fstab)
    remove_fstab_entry "${mp}"
    if [[ "${persist}" == "1" || "${persist}" == "true" ]]; then
        local fstab_share="${share// /\\040}"
        printf '%s %s cifs %s,_netdev,nofail,x-systemd.automount 0 0 %s\n' \
            "${fstab_share}" "${mp}" "${mount_opts}" "${FSTAB_TAG}" >> /etc/fstab
        systemctl daemon-reload >/dev/null 2>&1 || true
    fi

    echo "Mounted ${share} at ${mp}"
}

do_unmount() {
    local mp="${1:-}"
    validate_mount_point "${mp}"
    if mountpoint -q "${mp}" 2>/dev/null; then
        umount "${mp}" 2>/dev/null || umount -l "${mp}"
        echo "Unmounted ${mp}"
    else
        echo "${mp} is not currently mounted"
    fi
}

do_remove() {
    local mp="${1:-}"
    validate_mount_point "${mp}"
    if mountpoint -q "${mp}" 2>/dev/null; then
        umount "${mp}" 2>/dev/null || umount -l "${mp}" || true
    fi
    remove_fstab_entry "${mp}"
    rm -f "$(cred_file_for "${mp}")"
    rmdir "${mp}" 2>/dev/null || true
    systemctl daemon-reload >/dev/null 2>&1 || true
    echo "Removed SMB mount ${mp}"
}

case "${ACTION}" in
    mount)
        shift
        do_mount "$@"
        ;;
    unmount)
        do_unmount "${2:-}"
        ;;
    remove)
        do_remove "${2:-}"
        ;;
    *)
        echo "Usage: $0 {mount <//host/share> </mnt/name> <uid> <gid> <1|0>|unmount </mnt/name>|remove </mnt/name>}" >&2
        exit 1
        ;;
esac
