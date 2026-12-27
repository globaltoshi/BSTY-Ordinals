#!/usr/bin/env bash
# BSTY Ordinals one-command installer for Ubuntu 22.04 / 24.04.
#
#   curl -fsSLO https://raw.githubusercontent.com/globaltoshi/BSTY-Ordinals/main/scripts/install-ubuntu.sh
#   sudo bash install-ubuntu.sh ordinals.example.com      # with a domain (HTTPS via Caddy)
#   sudo bash install-ubuntu.sh ordinals.example.com ord-api.example.com
#                                                         # plus the read-only API for wallets
#   sudo bash install-ubuntu.sh ordinals.example.com ord-api.example.com scan.example.com
#                                                         # plus BSTY Scan, the block explorer
#   sudo bash install-ubuntu.sh                           # without a domain (http://SERVER-IP)
#
# What it does: updates the system, opens the firewall (SSH, 80, 443, 8226), installs
# Docker, downloads the latest BSTY Ordinals release to /opt/bsty-ordinals, creates
# .env with strong random passwords, starts the node, indexer and website, and (with a
# domain) sets up HTTPS with Caddy. Safe to run again: it keeps your existing .env.
#
# Automatic updates: the installer also sets up a daily check (a systemd timer). When a new
# BSTY Ordinals release comes out, the server installs it with the same settings. To turn
# that off: sudo AUTO_UPDATE=0 bash install-ubuntu.sh   (on again: AUTO_UPDATE=1)
# With it on, website changes also go live by themselves: a second timer checks for a new
# website build every 5 minutes and restarts only the website.
set -euo pipefail

DOMAIN="${1:-}"
API_DOMAIN="${2:-}"
EXPLORER_DOMAIN="${3:-${EXPLORER_DOMAIN:-}}"
REPO="globaltoshi/BSTY-Ordinals"
DIR="/opt/bsty-ordinals"
SECRETS="/root/bsty-ordinals-admin.txt"

say() { printf '\n\033[1;31m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run with sudo: sudo bash $0 ${DOMAIN}"
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || die "This installer is for Ubuntu (found ${PRETTY_NAME:-unknown})."
if [ -n "$API_DOMAIN" ] && ! [[ "$API_DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
  die "\"$API_DOMAIN\" doesn't look like a domain name, e.g. ord-api.example.com"
fi
if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
  die "\"$DOMAIN\" doesn't look like a domain name, e.g. ordinals.example.com"
fi
if [ -n "$EXPLORER_DOMAIN" ] && ! [[ "$EXPLORER_DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
  die "\"$EXPLORER_DOMAIN\" doesn't look like a domain name, e.g. scan.example.com"
fi
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
disk_gb=$(df -BG --output=avail / | tail -1 | tr -dc 0-9)
[ "$mem_mb" -ge 3500 ] || echo "Warning: ${mem_mb} MB RAM; 4 GB or more is recommended."
[ "$disk_gb" -ge 25 ] || die "Only ${disk_gb} GB free on /; at least 25 GB is needed."

say "Updating the system"
export DEBIAN_FRONTEND=noninteractive
# A Caddy repository added with an unreadable key stops apt entirely; set it aside.
if [ -f /etc/apt/sources.list.d/caddy-stable.list ] && ! apt-get update -q >/dev/null 2>&1; then
  echo "Removing a broken Caddy package source (Ubuntu's own Caddy package is used instead)."
  rm -f /etc/apt/sources.list.d/caddy-stable.list /usr/share/keyrings/caddy-stable-archive-keyring.gpg
fi
apt-get update -q
apt-get -yq upgrade
apt-get -yq install ca-certificates curl jq openssl ufw

say "Opening the firewall: SSH, 80, 443 and 8226 (BSTY peers)"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 8226/tcp >/dev/null
ufw --force enable >/dev/null
ufw status | sed -n '1,12p'

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get -yq install docker-ce docker-ce-cli containerd.io docker-compose-plugin
  systemctl enable --now docker
fi
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then usermod -aG docker "$SUDO_USER" || true; fi

# Pause the website autodeploy while this runs; it starts again on exit, even after an error.
systemctl stop bsty-ordinals-site.timer bsty-ordinals-site.service >/dev/null 2>&1 || true
trap 'if systemctl is-enabled --quiet bsty-ordinals-site.timer 2>/dev/null; then systemctl start bsty-ordinals-site.timer || true; fi' EXIT

say "Downloading the latest BSTY Ordinals release"
TAG=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" | jq -r .tag_name)
[ -n "$TAG" ] && [ "$TAG" != null ] || die "Couldn't find the latest release of ${REPO}."
echo "Release: $TAG"
tmp=$(mktemp -d)
curl -fsSL -o "$tmp/deploy.tgz" "https://github.com/${REPO}/releases/download/${TAG}/bsty-ordinals-deploy-${TAG}.tar.gz"
curl -fsSL -o "$tmp/SHA256SUMS.txt" "https://github.com/${REPO}/releases/download/${TAG}/SHA256SUMS.txt"
want=$(awk -v f="bsty-ordinals-deploy-${TAG}.tar.gz" '$2==f {print $1}' "$tmp/SHA256SUMS.txt")
echo "${want}  $tmp/deploy.tgz" | sha256sum -c - >/dev/null || die "The download didn't match its published checksum."
tar -xzf "$tmp/deploy.tgz" -C "$tmp"
mkdir -p "$DIR"
# Replace the program files, keep .env.
rsync_like() { cp -a "$tmp/bsty-ordinals-deploy-${TAG}/." "$DIR/"; }
[ -f "$DIR/.env" ] && cp "$DIR/.env" "$tmp/env.keep"
rsync_like
[ -f "$tmp/env.keep" ] && cp "$tmp/env.keep" "$DIR/.env"
PREV_TAG=$(cat "$DIR/VERSION" 2>/dev/null || true)
echo "$TAG" > "$DIR/VERSION"
rm -rf "$tmp"
cd "$DIR"

# Updates run without arguments keep the domain from the first install.
if [ -z "$DOMAIN" ] && [ -f .env ]; then
  DOMAIN="$(sed -n 's#^SITE_URL=https://##p' .env | tail -1)"
  [ -n "$DOMAIN" ] && echo "Domain: $DOMAIN (from your settings)"
fi

set_env() { # key value
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
}
if [ ! -f .env ] || ! grep -q '^ADMIN_PASSWORD=.\+' .env; then
  say "Creating settings with new random passwords"
  [ -f .env ] || cp .env.example .env
  ADMIN_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-28)
  set_env RPC_PASSWORD "$(openssl rand -hex 24)"
  set_env ADMIN_PASSWORD "$ADMIN_PASSWORD"
  umask 077
  printf 'BSTY Ordinals admin\nURL: %s/admin\nPassword: %s\n' \
    "$( [ -n "$DOMAIN" ] && echo "https://$DOMAIN" || echo "http://$(curl -fsS https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')")" \
    "$ADMIN_PASSWORD" > "$SECRETS"
fi
chmod 600 .env
# A new release starts with its own website image; later website builds replace it again.
[ "$PREV_TAG" = "$TAG" ] || set_env SITE_IMAGE ""
# The wallet API domain is remembered, so later updates keep it without the argument.
if [ -n "$API_DOMAIN" ]; then set_env API_DOMAIN "$API_DOMAIN"; else API_DOMAIN="$(sed -n 's/^API_DOMAIN=//p' .env | tail -1)"; fi
if [ -n "$EXPLORER_DOMAIN" ]; then set_env EXPLORER_URL "https://$EXPLORER_DOMAIN"; else EXPLORER_DOMAIN="$(sed -n 's#^EXPLORER_URL=https://##p' .env | tail -1)"; fi
if [ -n "$EXPLORER_DOMAIN" ] && [ -z "$DOMAIN" ]; then die "The explorer domain needs the website domain too: sudo bash install-ubuntu.sh ordinals.example.com ord-api.example.com $EXPLORER_DOMAIN"; fi
if [ -n "$DOMAIN" ]; then
  set_env SITE_HTTP_PORT "127.0.0.1:8000"
  set_env EXPLORER_HTTP_PORT "127.0.0.1:8001"
  set_env SITE_URL "https://$DOMAIN"
  set_env TRUST_PROXY "1"
else
  set_env SITE_HTTP_PORT "80"
fi

# ---- automatic updates (daily check for a new release)
AUTO_UPDATE="${AUTO_UPDATE:-$(sed -n 's/^AUTO_UPDATE=//p' .env | tail -1)}"
AUTO_UPDATE="${AUTO_UPDATE:-1}"
set_env AUTO_UPDATE "$AUTO_UPDATE"
if [ "$AUTO_UPDATE" = 1 ]; then
  # Written to a new file and moved into place, because the old copy may be running this installer.
  cat > /usr/local/sbin/bsty-ordinals-update.new <<UPD
#!/usr/bin/env bash
# Installs a new BSTY Ordinals release when one comes out, with the same settings.
# Run by bsty-ordinals-update.timer. Logs: journalctl -u bsty-ordinals-update
set -euo pipefail
REPO="${REPO}"
DIR="${DIR}"
exec 9>/run/bsty-ordinals-update.lock
flock -w 900 9 || exit 0
cur=\$(cat "\$DIR/VERSION" 2>/dev/null || true)
latest=\$(curl -fsSL --retry 3 "https://api.github.com/repos/\$REPO/releases/latest" | jq -r .tag_name || true)
if [ -z "\$latest" ] || [ "\$latest" = null ]; then echo "Couldn't check for a new release; will try again tomorrow."; exit 0; fi
if [ "\$cur" = "\$latest" ]; then echo "BSTY Ordinals \$cur is up to date."; exit 0; fi
echo "Updating BSTY Ordinals \${cur:-?} to \$latest"
tmp=\$(mktemp -d); trap 'rm -rf "\$tmp"' EXIT
curl -fsSL --retry 3 -o "\$tmp/install-ubuntu.sh" "https://raw.githubusercontent.com/\$REPO/\$latest/scripts/install-ubuntu.sh"
domain=\$(sed -n 's#^SITE_URL=https://##p' "\$DIR/.env" | tail -1)
bash "\$tmp/install-ubuntu.sh" \$domain
UPD
  chmod 755 /usr/local/sbin/bsty-ordinals-update.new
  mv /usr/local/sbin/bsty-ordinals-update.new /usr/local/sbin/bsty-ordinals-update
  cat > /etc/systemd/system/bsty-ordinals-update.service <<'UNIT'
[Unit]
Description=Install a new BSTY Ordinals release if there is one
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/bsty-ordinals-update
TimeoutStartSec=3h
UNIT
  cat > /etc/systemd/system/bsty-ordinals-update.timer <<'UNIT'
[Unit]
Description=Daily check for a new BSTY Ordinals release

[Timer]
OnCalendar=*-*-* 09:00:00 UTC
RandomizedDelaySec=2h
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  # Website autodeploy: a new website build goes live within about 5 minutes.
  install -m 755 "$DIR/autodeploy/bsty-ordinals-site-deploy" /usr/local/sbin/bsty-ordinals-site-deploy
  install -m 644 "$DIR/autodeploy/bsty-ordinals-site.service" "$DIR/autodeploy/bsty-ordinals-site.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now bsty-ordinals-update.timer >/dev/null
  systemctl enable bsty-ordinals-site.timer >/dev/null # started when this script exits
else
  systemctl disable --now bsty-ordinals-update.timer >/dev/null 2>&1 || true
  systemctl disable --now bsty-ordinals-site.timer >/dev/null 2>&1 || true
fi

say "Downloading the BSTY Ordinals images"
if ! docker compose pull; then
  echo "The ready-made images couldn't be downloaded (are the GitHub packages public?)."
  echo "Building them on this server from the $TAG source instead. This takes 20-40 minutes"
  echo "and needs about 4 GB of free memory."
  apt-get -yq install git
  rm -rf "$DIR/src"
  git clone --quiet --depth 1 --branch "$TAG" "https://github.com/${REPO}" "$DIR/src"
  owner=$(echo "${REPO%%/*}" | tr '[:upper:]' '[:lower:]')
  docker build -t "ghcr.io/${owner}/bsty-node:${TAG}" -f "$DIR/src/docker/node/Dockerfile" "$DIR/src"
  docker build -t "ghcr.io/${owner}/bsty-ordinals-site:${TAG}" -f "$DIR/src/site/Dockerfile" "$DIR/src"
  docker build -t "ghcr.io/${owner}/bsty-explorer:${TAG}" -f "$DIR/src/explorer/Dockerfile" "$DIR/src"
  docker build -t "ghcr.io/${owner}/bsty-ordinals:${TAG}" -f "$DIR/src/Dockerfile" "$DIR/src"
fi

say "Starting the node, indexer and website"
docker compose up -d --no-build

if [ -n "$DOMAIN" ]; then
  say "Setting up HTTPS for $DOMAIN with Caddy"
  if ! command -v caddy >/dev/null; then
    # Ubuntu ships Caddy itself; use the Caddy project's repository only if it doesn't.
    if ! apt-get -yq install caddy; then
      apt-get -yq install gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      chmod 644 /usr/share/keyrings/caddy-stable-archive-keyring.gpg
      curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
      chmod 644 /etc/apt/sources.list.d/caddy-stable.list
      apt-get update -q
      apt-get -yq install caddy
    fi
  fi
  [ -f /etc/caddy/Caddyfile ] && cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%Y%m%d-%H%M%S)"
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    encode gzip
    reverse_proxy 127.0.0.1:8000
}
EOF
  if [ -n "$API_DOMAIN" ]; then
    # Read-only indexer API for wallets: JSON requests only; the explorer pages stay private.
    cat >> /etc/caddy/Caddyfile <<EOF

$API_DOMAIN {
    encode gzip
    @json header Accept application/json
    handle @json {
        reverse_proxy 127.0.0.1:8080
    }
    respond 404
}
EOF
  fi
  if [ -n "$EXPLORER_DOMAIN" ]; then
    cat >> /etc/caddy/Caddyfile <<EOF

$EXPLORER_DOMAIN {
    reverse_proxy 127.0.0.1:8001
}
EOF
  fi
  systemctl reload caddy || systemctl restart caddy
  server_ip=$(curl -fsS https://api.ipify.org 2>/dev/null || true)
  for d in "$DOMAIN" $EXPLORER_DOMAIN; do
    dns_ip=$(getent ahostsv4 "$d" | awk '{print $1; exit}' || true)
    if [ -n "$server_ip" ] && [ "$dns_ip" != "$server_ip" ]; then
      echo "Note: $d points to '${dns_ip:-nothing}', but this server is $server_ip."
      echo "Add an A record for $d -> $server_ip. HTTPS starts working once it resolves."
    fi
  done
fi

say "Waiting for the website to answer"
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$( [ -n "$DOMAIN" ] && echo 8000 || echo 80)/healthz" >/dev/null 2>&1; then break; fi
  sleep 5
done

cat <<EOF

────────────────────────────────────────────────────────────────────
 BSTY Ordinals $TAG is starting.

 Website:   $( [ -n "$DOMAIN" ] && echo "https://$DOMAIN" || echo "http://<this server's IP>" )
 Explorer:  $( [ -n "$EXPLORER_DOMAIN" ] && echo "https://$EXPLORER_DOMAIN" || echo "on this server only (to publish it: sudo EXPLORER_DOMAIN=scan.<your domain> bash install-ubuntu.sh)" )
 Admin:     same address + /admin
 Password:  sudo cat $SECRETS   (save it in your password manager)

 The first start takes 45-60 minutes: the node loads the blockchain
 snapshot, the indexer works through the chain, then the site builds
 its catalog. Pages show partial data until then. Watch progress:

   cd $DIR && sudo docker compose logs -f

 Status:    cd $DIR && sudo docker compose ps
 Wallet API: $( [ -n "$API_DOMAIN" ] && echo "https://$API_DOMAIN (JSON only)" || echo "off (to add it: sudo bash install-ubuntu.sh $DOMAIN ord-api.<your domain>)" )
 Updates:   $( [ "$AUTO_UPDATE" = 1 ] && echo "automatic: releases daily, website changes every 5 minutes (off: sudo AUTO_UPDATE=0 bash install-ubuntu.sh)" || echo "off (on: sudo AUTO_UPDATE=1 bash install-ubuntu.sh)" )
            Update now: sudo bash install-ubuntu.sh   (keeps your settings)
────────────────────────────────────────────────────────────────────
EOF
