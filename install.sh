#!/usr/bin/env bash
# snag server installer — Ubuntu / Debian / Raspberry Pi OS (x86-64 or ARM64).
#
#   curl -fsSL https://raw.githubusercontent.com/z7chy/snag/main/install.sh | sudo bash
#
# Safe to run again: it updates snag and keeps your settings.
# Non-interactive: SNAG_PASSWORD=… SNAG_TUNNEL_TOKEN=… sudo -E bash install.sh
set -euo pipefail

REPO="${SNAG_REPO:-https://github.com/z7chy/snag}"
BRANCH="${SNAG_BRANCH:-main}"
DIR="${SNAG_DIR:-/opt/snag}"
BIN=/usr/local/bin/snag

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '  \033[31m✕ %s\033[0m\n' "$*" >&2; exit 1; }
ask()  { # ask "prompt" default → reads from the terminal even when piped through curl | bash
  local reply=""
  if [ -r /dev/tty ] && [ -z "${SNAG_NONINTERACTIVE:-}" ]; then
    read -r -p "  $1 " reply < /dev/tty || true
  fi
  printf '%s' "${reply:-$2}"
}

bold "snag installer"
[ "$(id -u)" -eq 0 ] || die "run it with sudo:  curl -fsSL …/install.sh | sudo bash"
command -v apt-get >/dev/null || die "this installer supports Ubuntu / Debian / Raspberry Pi OS"
case "$(uname -m)" in x86_64|aarch64|arm64) ;; *) warn "untested CPU type $(uname -m) — continuing";; esac

# ---- 1. Docker + git -------------------------------------------------------
if ! command -v git >/dev/null || ! command -v curl >/dev/null; then
  apt-get update -qq && apt-get install -y -qq git curl ca-certificates >/dev/null
fi
info "git and curl present"
if ! command -v docker >/dev/null; then
  bold "installing Docker (official script)…"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
docker compose version >/dev/null 2>&1 || die "Docker Compose plugin missing — install docker-compose-plugin"
systemctl enable --now docker >/dev/null 2>&1 || true      # start on boot
info "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?') running"

# ---- 2. Get / update snag --------------------------------------------------
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" reset -q --hard "origin/$BRANCH"
  info "updated snag in $DIR"
else
  git clone -q --depth 1 -b "$BRANCH" "$REPO" "$DIR"
  info "downloaded snag to $DIR"
fi
cd "$DIR"

# ---- 3. Settings (only asked the first time) -------------------------------
if [ ! -f .env ]; then
  bold "settings"
  if [ -n "${SNAG_PASSWORD+x}" ]; then pw="$SNAG_PASSWORD"
  else pw=$(ask "password for the site? [Enter = no password]:" ""); fi
  case "$pw" in *"'"*|*'"'*|*'$'*|*' '*) die "please pick a password without quotes, \$ or spaces";; esac
  [ -z "$pw" ] || [ "${#pw}" -ge 6 ] || die "password must be at least 6 characters"
  token="${SNAG_TUNNEL_TOKEN-}"
  if [ -z "${SNAG_TUNNEL_TOKEN+x}" ]; then
    echo "  permanent link? paste a Cloudflare tunnel token (README → Permanent link),"
    token=$(ask "or press Enter for a free temporary link:" "")
  fi
  {
    echo "SNAG_PASSWORD=$pw"
    [ -n "$token" ] && echo "TUNNEL_ARGS=tunnel --no-autoupdate run --token $token"
    echo "# SNAG_COOKIES_FILE=./cookies.txt"
    echo "# SNAG_COOKIES_IN_CONTAINER=/cookies.txt"
  } > .env
  chmod 600 .env
  info "saved settings to $DIR/.env"
else
  info "keeping existing settings ($DIR/.env)"
fi

# ---- 4. The `snag` command -------------------------------------------------
cat > "$BIN" <<HELPER
#!/usr/bin/env bash
# snag — manage the snag server. Run 'snag help'.
set -e
cd "$DIR"
dc() { docker compose "\$@"; }
need_root() { [ "\$(id -u)" -eq 0 ] || exec sudo "\$0" "\$@"; }
link() {
  if grep -q '^TUNNEL_ARGS=' .env; then echo "permanent link: the hostname you set in Cloudflare → Tunnels"; return; fi
  local url=""
  for _ in \$(seq "\${1:-1}"); do
    url=\$(dc logs tunnel 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | grep -v '//api\.' | tail -1 || true)
    [ -n "\$url" ] && break; sleep 2
  done
  if [ -n "\$url" ]; then echo "\$url"; else echo "no link yet — try again in a minute, or check: snag logs tunnel"; return 1; fi
}
case "\${1:-help}" in
  link)     link 5 ;;
  status)   dc ps; echo; curl -fsS localhost:8080/api/health && echo ;;
  logs)     dc logs -f --tail 100 \${2:-} ;;
  update)   need_root "\$@"; git fetch -q origin $BRANCH && git reset -q --hard origin/$BRANCH
            dc up -d --build --remove-orphans && docker image prune -f >/dev/null
            echo "updated (snag + newest yt-dlp)"; link 15 || true ;;
  restart)  need_root "\$@"; dc restart; link 15 || true ;;
  stop)     need_root "\$@"; dc stop ;;
  start)    need_root "\$@"; dc up -d; link 15 || true ;;
  password) need_root "\$@"
            if [ -z "\${2:-}" ]; then p=\$(grep '^SNAG_PASSWORD=' .env | cut -d= -f2-); echo "\${p:-(no password)}"; exit; fi
            [ "\$2" = off ] && set -- password ""
            case "\$2" in *"'"*|*'"'*|*'\$'*|*' '*) echo "no quotes, \\\$ or spaces please"; exit 1;; esac
            sed -i "s|^SNAG_PASSWORD=.*|SNAG_PASSWORD=\$2|" .env && dc up -d snag && if [ -n "\$2" ]; then echo "password changed"; else echo "password removed"; fi ;;
  uninstall) need_root "\$@"
            read -r -p "remove snag completely? [y/N] " a; [ "\$a" = y ] || exit 0
            dc down --rmi local || true; rm -f /etc/cron.d/snag /etc/systemd/system/snag-update.*
            systemctl daemon-reload 2>/dev/null || true; cd /; rm -rf "$DIR" "$BIN"; echo "snag removed" ;;
  *) cat <<'USAGE'
snag link              show the link to share
snag status            is it running?
snag logs [snag|tunnel] live logs (Ctrl+C to quit)
snag password [new|off] show, change or remove it
snag update            get the newest snag + yt-dlp
snag restart | stop | start
snag uninstall
USAGE
  ;;
esac
HELPER
chmod 755 "$BIN"
info "installed the 'snag' command"

# ---- 5. Nightly auto-update (snag + yt-dlp) --------------------------------
if [ -d /run/systemd/system ]; then
  cat > /etc/systemd/system/snag-update.service <<UNIT
[Unit]
Description=Update snag and yt-dlp
After=network-online.target docker.service
[Service]
Type=oneshot
ExecStart=$BIN update
UNIT
  cat > /etc/systemd/system/snag-update.timer <<UNIT
[Unit]
Description=Nightly snag update
[Timer]
OnCalendar=*-*-* 04:20
RandomizedDelaySec=30m
Persistent=true
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload && systemctl enable --now snag-update.timer >/dev/null
  info "nightly auto-update enabled (systemd timer, ~4:20am)"
else
  echo "20 4 * * * root $BIN update >/var/log/snag-update.log 2>&1" > /etc/cron.d/snag
  info "nightly auto-update enabled (cron, 4:20am)"
fi

# ---- 6. Start --------------------------------------------------------------
bold "building and starting (first time takes a few minutes)…"
if [ -n "${SNAG_NO_BUILD:-}" ]; then docker compose up -d --remove-orphans
else docker compose up -d --build --remove-orphans; fi
for _ in $(seq 60); do curl -fsS localhost:8080/api/health >/dev/null 2>&1 && break; sleep 2; done
curl -fsS localhost:8080/api/health >/dev/null 2>&1 && info "snag is running" || warn "snag isn't answering yet — check: snag logs snag"

echo
bold "done!"
url=$("$BIN" link 2>/dev/null || true)
echo "  link:      ${url:-run 'snag link' in a minute}"
pw_now=$(grep '^SNAG_PASSWORD=' .env | cut -d= -f2-)
echo "  password:  ${pw_now:-none — anyone with the link can use it}${pw_now:+   (any username)}"
echo "  on this network: http://localhost:8080 (on the server)"
echo "  manage it: snag help"
