#!/bin/sh
set -eu
[ "$(id -u)" = 0 ] || { echo '请使用 sudo 或 root 权限运行。' >&2; exit 1; }
[ ! -e /var/lib/lovestgw/admin/migration.json ] || {
    echo '请先在新版安装包目录运行 sudo sh install.sh --recover --yes 完成迁移恢复。' >&2
    exit 1
}

# Stop timers before workers, including running instances of either template.
for prefix in lovestgw paopaogw; do
    for kind in timer service; do
        loaded=$(systemctl list-units --all --plain --no-legend --no-pager "$prefix*.$kind")
        printf '%s\n' "$loaded" | while read -r unit load rest; do
            [ "$load" != not-found ] || continue
            case "$unit" in
                "$prefix.$kind"|"$prefix"-*."$kind")
                    systemctl stop "$unit" || ! systemctl is-active --quiet "$unit" || exit 1
                    systemctl disable "$unit" 2>/dev/null || true ;;
            esac
        done
        for path in /etc/systemd/system/"$prefix.$kind" /etc/systemd/system/"$prefix"-*."$kind"; do
            [ -f "$path" ] || [ -L "$path" ] || continue
            systemctl disable "${path##*/}" 2>/dev/null || true
            rm -f -- "$path"
        done
        for link in /etc/systemd/system/*.wants/"$prefix.$kind" /etc/systemd/system/*.wants/"$prefix"-*."$kind"; do
            [ ! -L "$link" ] || rm -f -- "$link"
        done
    done
done
systemctl daemon-reload
rm -rf /usr/local/lib/lovestgw /run/lovestgw /run/paopaogw
rm -f /usr/local/bin/lovestgw-admin /usr/local/bin/ppgw-admin
echo '服务和程序已移除；/etc/lovestgw 配置及 /var/lib/lovestgw 数据已保留。'
