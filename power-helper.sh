#!/usr/bin/env bash
# ==============================================================================
# power-helper.sh
# Privileged system power & Wake-from-USB helper for StreamingDevice-Host.
# Subcommands:
#   apply-power-key <suspend|hibernate|poweroff>
#   set-usb-wake <enabled|disabled>
# ==============================================================================

set -euo pipefail

ACTION="${1:-}"

apply_power_key() {
    local mode="${1:-poweroff}"
    case "${mode}" in
        suspend|hibernate|poweroff) ;;
        *)
            echo "Invalid power key mode: ${mode}" >&2
            exit 1
            ;;
    esac

    mkdir -p /etc/systemd/logind.conf.d
    cat > /etc/systemd/logind.conf.d/99-streaming-kiosk.conf <<EOF
[Login]
HandlePowerKey=${mode}
HandleSuspendKey=suspend
HandleHibernateKey=hibernate
EOF
    # Reload logind configuration without terminating active X11/kiosk sessions
    systemctl kill -s HUP systemd-logind >/dev/null 2>&1 || true
    echo "Configured system power key action: ${mode}"
}

set_usb_wake() {
    local state="${1:-enabled}"
    case "${state}" in
        enabled|disabled) ;;
        *)
            echo "Invalid USB wake state: ${state}" >&2
            exit 1
            ;;
    esac

    local udev_file="/etc/udev/rules.d/99-streaming-kiosk-usb-wake.rules"
    if [[ "${state}" == "enabled" ]]; then
        cat > "${udev_file}" <<'EOF'
# Automatically enable USB wakeup for remotes, receivers, keyboards, and USB host controllers
ACTION=="add", SUBSYSTEM=="usb", TEST=="power/wakeup", ATTR{power/wakeup}="enabled"
ACTION=="add", SUBSYSTEM=="pci", ATTR{class}=="0x0c03*", TEST=="power/wakeup", ATTR{power/wakeup}="enabled"
EOF
    else
        rm -f "${udev_file}"
    fi
    udevadm control --reload-rules >/dev/null 2>&1 || true

    # Apply immediately to all currently attached USB devices
    local count=0
    for f in /sys/bus/usb/devices/*/power/wakeup; do
        [[ -w "${f}" ]] || continue
        echo "${state}" > "${f}" 2>/dev/null && count=$((count + 1)) || true
    done

    # Apply to PCI USB host controllers (class 0x0c03xx: UHCI/OHCI/EHCI/xHCI)
    for dev in /sys/bus/pci/devices/*; do
        [[ -f "${dev}/class" && -w "${dev}/power/wakeup" ]] || continue
        local cls
        cls="$(cat "${dev}/class" 2>/dev/null || true)"
        if [[ "${cls}" == 0x0c03* ]]; then
            echo "${state}" > "${dev}/power/wakeup" 2>/dev/null || true
        fi
    done

    # Toggle ACPI wakeup entries for USB controllers (XHC, EHC, USB*) if present
    if [[ -w /proc/acpi/wakeup ]]; then
        local desired_acpi="*enabled"
        [[ "${state}" == "disabled" ]] && desired_acpi="*disabled"
        while read -r dev _s status _rest; do
            case "${dev}" in
                XHC*|EHC*|USB*|UHC*|OHC*)
                    if [[ "${status}" != "${desired_acpi}" ]]; then
                        echo "${dev}" > /proc/acpi/wakeup 2>/dev/null || true
                    fi
                    ;;
            esac
        done < /proc/acpi/wakeup
    fi

    echo "USB wakeup ${state} (${count} USB device endpoints updated)."
}

case "${ACTION}" in
    apply-power-key)
        apply_power_key "${2:-poweroff}"
        ;;
    set-usb-wake)
        set_usb_wake "${2:-enabled}"
        ;;
    *)
        echo "Usage: $0 {apply-power-key <suspend|hibernate|poweroff>|set-usb-wake <enabled|disabled>}" >&2
        exit 1
        ;;
esac
