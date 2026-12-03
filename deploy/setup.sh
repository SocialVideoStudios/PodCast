#!/usr/bin/env bash
# Podcast Studio — one-command setup / update for a fresh Ubuntu Droplet.
#
# First install:
#   curl -fsSL https://raw.githubusercontent.com/SocialVideoStudios/PodCast/main/deploy/setup.sh | sudo bash -s -- studio.yourdomain.com
# Update to the latest code later (same command, or):
#   sudo bash /opt/podcast-studio/deploy/setup.sh
set -euo pipefail

APP_DIR=/opt/podcast-studio
REPO=https://github.com/SocialVideoStudios/PodCast.git

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run this as root (put 'sudo' in front)."

say "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates dnsutils >/dev/null

if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable --now docker >/dev/null 2>&1 || true

# Small Droplets need swap so builds and video conversion don't run out of memory.
if [ "$(swapon --show | wc -l)" -eq 0 ]; then
  say "Adding 2 GB of swap"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "Getting the latest code"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"
mkdir -p data

if [ ! -f .env ]; then
  DOMAIN="${1:-}"
  if [ -z "$DOMAIN" ]; then
    read -r -p "Your studio address (e.g. studio.yourdomain.com): " DOMAIN < /dev/tty
  fi
  [ -n "$DOMAIN" ] || die "A domain is required."
  while true; do
    read -r -s -p "Choose a host password (at least 8 characters): " P1 < /dev/tty; echo
    read -r -s -p "Type it again: " P2 < /dev/tty; echo
    [ "$P1" = "$P2" ] || { echo "Passwords didn't match, try again."; continue; }
    [ "${#P1}" -ge 8 ] || { echo "Too short, try again."; continue; }
    break
  done
  umask 077
  printf 'DOMAIN=%s\nHOST_PASSWORD=%s\n' "$DOMAIN" "$P1" > .env
  umask 022
else
  DOMAIN=$(grep '^DOMAIN=' .env | cut -d= -f2-)
  echo "Using existing settings for $DOMAIN (to change the password, edit $APP_DIR/.env and run this again)."
fi

say "Checking that $DOMAIN points to this server"
MY_IP=$(curl -fsS4 https://api.ipify.org || curl -fsS4 https://ifconfig.me || true)
DNS_IP=$(dig +short A "$DOMAIN" | tail -n1)
if [ -n "$MY_IP" ] && [ "$DNS_IP" != "$MY_IP" ]; then
  echo "Warning: $DOMAIN points to '${DNS_IP:-nothing}', but this server is $MY_IP."
  echo "HTTPS will start working automatically a few minutes after the DNS record is correct."
else
  echo "DNS looks good ($MY_IP)."
fi

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
fi

say "Building and starting the studio (first time takes a few minutes)"
docker compose up -d --build
docker image prune -f >/dev/null 2>&1 || true

say "Done!"
echo "Open https://$DOMAIN and sign in with your host password."
echo "Recordings are stored in $APP_DIR/data on this Droplet."
echo "To update later:  sudo bash $APP_DIR/deploy/setup.sh"
