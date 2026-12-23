#!/bin/sh
# Установка и обновление на Linux с systemd: sudo ./install.sh
# Служба работает от отдельного пользователя, данные лежат в /var/lib/corp-wiki.
set -eu
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo: sudo ./install.sh"; exit 1; }
[ -f corp-wiki ] || { echo "Рядом со скриптом нет файла corp-wiki"; exit 1; }
command -v systemctl >/dev/null || { echo "Нужен systemd. Без него запустите ./corp-wiki вручную или используйте Docker"; exit 1; }

id corp-wiki >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/corp-wiki --shell /usr/sbin/nologin corp-wiki
install -d -m 700 -o corp-wiki -g corp-wiki /var/lib/corp-wiki
if systemctl is-active --quiet corp-wiki; then
  echo "Обновление: делаю резервную копию"
  runuser -u corp-wiki -- /usr/local/bin/corp-wiki backup -data /var/lib/corp-wiki
  systemctl stop corp-wiki
fi
install -m 755 corp-wiki /usr/local/bin/corp-wiki
[ -f /etc/corp-wiki.env ] || cat > /etc/corp-wiki.env <<'CONF'
# Параметры сервера. После правки: systemctl restart corp-wiki
WIKI_DATA=/var/lib/corp-wiki
WIKI_HTTP=:80
WIKI_HTTPS=:443
# Дополнительные имена сервера через запятую, например wiki.zavod.local
#WIKI_HOSTS=
CONF
cat > /etc/systemd/system/corp-wiki.service <<'UNIT'
[Unit]
Description=Корпоративная вики
After=network-online.target
Wants=network-online.target

[Service]
User=corp-wiki
EnvironmentFile=/etc/corp-wiki.env
ExecStart=/usr/local/bin/corp-wiki run
Restart=always
RestartSec=3
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/corp-wiki
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
port=$(. /etc/corp-wiki.env; if [ "${WIKI_TLS:-auto}" = off ] || [ "${WIKI_TLS:-auto}" = proxy ]; then echo "${WIKI_HTTP##*:}"; else echo "${WIKI_HTTPS##*:}"; fi)
busy=$(ss -Hltnp "sport = :$port" 2>/dev/null | grep -v '"corp-wiki"' || true)
if [ -n "$busy" ]; then
  echo "Порт $port уже занят другой программой:"
  echo "$busy"
  echo "Остановите её или укажите другой порт в /etc/corp-wiki.env (например, WIKI_HTTPS=:8443), затем запустите установку снова."
  exit 1
fi
systemctl daemon-reload
systemctl enable --quiet corp-wiki
systemctl restart corp-wiki
(set -a; . /etc/corp-wiki.env; /usr/local/bin/corp-wiki wait) || { journalctl -u corp-wiki -n 20 --no-pager; exit 1; }
echo
echo "Готово. Откройте в браузере:"
suffix=:$port; [ "$port" != 443 ] || suffix=
for ip in $(hostname -I); do case $ip in *:*) ;; *) echo "  https://$ip$suffix" ;; esac; done
[ ! -f /var/lib/corp-wiki/setup-code.txt ] || echo "Код установки: $(cat /var/lib/corp-wiki/setup-code.txt)"
