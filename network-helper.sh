#!/usr/bin/env bash
# ==============================================================================
# network-helper.sh
# Privileged WAN lockdown firewall helper for StreamingDevice-Host.
# When a router/hotspot plugin is active, drops all unsolicited inbound traffic
# on WAN (and optional VPN) interfaces so the device is inaccessible from WAN
# while keeping LAN/hotspot and loopback traffic fully accessible.
#
# Subcommands:
#   lock-wan <iface> [extra_iface...]
#   unlock-wan
#   status
# ==============================================================================

set -euo pipefail

ACTION="${1:-}"
CHAIN="SD_WAN_LOCKDOWN"

is_valid_iface() {
    local ifc="${1:-}"
    [[ -n "${ifc}" && "${ifc}" != "lo" && "${ifc}" =~ ^[a-zA-Z0-9._:-]+$ ]]
}

remove_jumps_for_cmd() {
    local cmd="$1"
    command -v "${cmd}" >/dev/null 2>&1 || return 0
    # Remove any INPUT rules jumping to our dedicated chain (handles duplicates cleanly)
    local rules
    rules="$("${cmd}" -S INPUT 2>/dev/null | grep -E " -j ${CHAIN}(\s|$)" || true)"
    if [[ -n "${rules}" ]]; then
        while IFS= read -r rule; do
            [[ -z "${rule}" ]] && continue
            local del_rule="${rule/-A INPUT/-D INPUT}"
            # shellcheck disable=SC2086
            "${cmd}" ${del_rule} >/dev/null 2>&1 || true
        done <<< "${rules}"
    fi
}

cleanup_chain_for_cmd() {
    local cmd="$1"
    command -v "${cmd}" >/dev/null 2>&1 || return 0
    remove_jumps_for_cmd "${cmd}"
    "${cmd}" -F "${CHAIN}" >/dev/null 2>&1 || true
    "${cmd}" -X "${CHAIN}" >/dev/null 2>&1 || true
}

apply_ipv4_lock() {
    local ifaces=("$@")
    command -v iptables >/dev/null 2>&1 || return 0

    iptables -N "${CHAIN}" >/dev/null 2>&1 || true
    iptables -F "${CHAIN}"

    # Allow return traffic for outbound connections initiated by this device
    iptables -A "${CHAIN}" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    # Allow DHCPv4 lease renewals from the upstream WAN router
    iptables -A "${CHAIN}" -p udp --sport 67 --dport 68 -j ACCEPT
    # Stealth-drop all other unsolicited inbound WAN traffic (TCP, UDP, ICMP ping, scans)
    iptables -A "${CHAIN}" -j DROP

    remove_jumps_for_cmd iptables
    local ifc
    for ifc in "${ifaces[@]}"; do
        iptables -I INPUT 1 -i "${ifc}" -j "${CHAIN}"
    done
}

apply_ipv6_lock() {
    local ifaces=("$@")
    command -v ip6tables >/dev/null 2>&1 || return 0

    ip6tables -N "${CHAIN}" >/dev/null 2>&1 || true
    ip6tables -F "${CHAIN}"

    # Allow return traffic for outbound connections initiated by this device
    ip6tables -A "${CHAIN}" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    # Allow IPv6 Neighbor Discovery / Router Advertisements and DHCPv6 client replies
    ip6tables -A "${CHAIN}" -p icmpv6 --icmpv6-type 133 -j ACCEPT
    ip6tables -A "${CHAIN}" -p icmpv6 --icmpv6-type 134 -j ACCEPT
    ip6tables -A "${CHAIN}" -p icmpv6 --icmpv6-type 135 -j ACCEPT
    ip6tables -A "${CHAIN}" -p icmpv6 --icmpv6-type 136 -j ACCEPT
    ip6tables -A "${CHAIN}" -p udp --sport 547 --dport 546 -j ACCEPT
    # Stealth-drop all other unsolicited inbound IPv6 traffic (including ICMPv6 echo/ping)
    ip6tables -A "${CHAIN}" -j DROP

    remove_jumps_for_cmd ip6tables
    local ifc
    for ifc in "${ifaces[@]}"; do
        ip6tables -I INPUT 1 -i "${ifc}" -j "${CHAIN}"
    done
}

lock_wan() {
    shift || true
    local valid_ifaces=()
    local arg
    for arg in "$@"; do
        if is_valid_iface "${arg}"; then
            local seen=0
            local existing
            for existing in "${valid_ifaces[@]+"${valid_ifaces[@]}"}"; do
                if [[ "${existing}" == "${arg}" ]]; then
                    seen=1
                    break
                fi
            done
            if [[ "${seen}" -eq 0 ]]; then
                valid_ifaces+=("${arg}")
            fi
        fi
    done

    if [[ "${#valid_ifaces[@]}" -eq 0 ]]; then
        echo "No valid WAN interfaces supplied to lock-wan." >&2
        exit 1
    fi

    apply_ipv4_lock "${valid_ifaces[@]}"
    apply_ipv6_lock "${valid_ifaces[@]}"
    local IFS=,
    echo "locked:${valid_ifaces[*]}"
}

unlock_wan() {
    cleanup_chain_for_cmd iptables
    cleanup_chain_for_cmd ip6tables
    echo "unlocked"
}

show_status() {
    if ! command -v iptables >/dev/null 2>&1; then
        echo "unlocked"
        return 0
    fi
    local ifaces
    ifaces="$(iptables -S INPUT 2>/dev/null | awk -v c="${CHAIN}" '$0 ~ ("-j " c "$") { for (i=1; i<=NF; i++) if ($i == "-i") print $(i+1) }' | paste -sd, - || true)"
    if [[ -n "${ifaces}" ]]; then
        echo "locked:${ifaces}"
    else
        echo "unlocked"
    fi
}

case "${ACTION}" in
    lock-wan)
        lock_wan "$@"
        ;;
    unlock-wan)
        unlock_wan
        ;;
    status)
        show_status
        ;;
    *)
        echo "Usage: $0 {lock-wan <iface> [extra_iface...]|unlock-wan|status}" >&2
        exit 1
        ;;
esac
