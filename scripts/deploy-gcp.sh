#!/usr/bin/env bash
# Host the EVE in a browser page on a small GCP VM behind Caddy (automatic HTTPS).
#
#   scripts/deploy-gcp.sh create     reserve a static IP, open 80/443, create the VM
#   scripts/deploy-gcp.sh password   set the site password (prompted; stored hashed)
#   scripts/deploy-gcp.sh push       update the site (page only, or rebuild + restart when needed)
#                                    [--full] always rebuild + restart   [--force-restart] tabs restart their node
#   scripts/deploy-gcp.sh status     VM, IP and container state
#
# Settings come from the environment, or from a file of KEY=value lines
# named by EVEK_DEPLOY_ENV (keep your instance's file outside this repo):
#   EVEK_DOMAIN   required, the site's host name, e.g. www.example.com
#   EVEK_APEX     optional, a bare domain that redirects to EVEK_DOMAIN
#   GCP_PROJECT   default: gcloud's current project
#   GCP_ZONE      default: us-west1-b      MACHINE   default: e2-small
#   VM / ADDRESS_NAME / FIREWALL_RULE   default: eve-browser / eve-browser-ip / eve-browser-web
#   GCLOUD        default: gcloud on PATH
#   EVEK_CLUSTERS optional, ZEDEDA clusters the page proposes: "host" or "Label=host", comma-separated
#   EVEK_SECRETS  default: deploy/.secrets — where the password hash and build files
#                 go; give each instance its own (e.g. a staging copy of the site)
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "${EVEK_DEPLOY_ENV:-}" ]; then
  [ -f "$EVEK_DEPLOY_ENV" ] || { echo "EVEK_DEPLOY_ENV: no such file: $EVEK_DEPLOY_ENV"; exit 1; }
  set -a; . "$EVEK_DEPLOY_ENV"; set +a
fi
GCLOUD=${GCLOUD:-gcloud}
command -v "$GCLOUD" >/dev/null || { echo "gcloud not found (install the Google Cloud SDK or set GCLOUD)"; exit 1; }
PROJECT=${GCP_PROJECT:-$("$GCLOUD" config get-value project 2>/dev/null)}
ZONE=${GCP_ZONE:-us-west1-b}
REGION=${ZONE%-*}
MACHINE=${MACHINE:-e2-small}
VM=${VM:-eve-browser}
ADDRESS_NAME=${ADDRESS_NAME:-eve-browser-ip}
FIREWALL_RULE=${FIREWALL_RULE:-eve-browser-web}
DOMAIN=${EVEK_DOMAIN:-}
APEX=${EVEK_APEX:-}
SECRETS=${EVEK_SECRETS:-deploy/.secrets}
case "$SECRETS" in deploy/.secrets|deploy/.secrets/*) ;; *) echo "EVEK_SECRETS must be under deploy/.secrets (gitignored)"; exit 1;; esac
g() { "$GCLOUD" --project "$PROJECT" "$@"; }
need_domain() { [ -n "$DOMAIN" ] || { echo "set EVEK_DOMAIN (e.g. www.example.com), or EVEK_DEPLOY_ENV to a settings file"; exit 1; }; }

case "${1:-}" in
create)
  need_domain
  echo "project $PROJECT, zone $ZONE, VM $VM ($MACHINE), address $ADDRESS_NAME, firewall $FIREWALL_RULE"
  g compute addresses describe "$ADDRESS_NAME" --region "$REGION" >/dev/null 2>&1 \
    || g compute addresses create "$ADDRESS_NAME" --region "$REGION"
  g compute firewall-rules describe "$FIREWALL_RULE" >/dev/null 2>&1 \
    || g compute firewall-rules create "$FIREWALL_RULE" --allow tcp:80,tcp:443 --target-tags "$FIREWALL_RULE"
  IP=$(g compute addresses describe "$ADDRESS_NAME" --region "$REGION" --format='value(address)')
  g compute instances describe "$VM" --zone "$ZONE" >/dev/null 2>&1 || g compute instances create "$VM" \
    --zone "$ZONE" --machine-type "$MACHINE" --address "$IP" --tags "$FIREWALL_RULE" \
    --image-family debian-12 --image-project debian-cloud --boot-disk-size 20GB \
    --metadata startup-script='#!/bin/sh
command -v docker >/dev/null || { apt-get update && apt-get install -y docker.io; }
systemctl enable --now docker'
  echo
  echo "VM is up at $IP. At your DNS provider, add:"
  echo "  A  $DOMAIN  -> $IP"
  [ -n "$APEX" ] && echo "  A  $APEX  -> $IP   (redirects to $DOMAIN)"
  echo "Then: scripts/deploy-gcp.sh password && scripts/deploy-gcp.sh push"
  ;;
password)
  mkdir -p "$SECRETS"; chmod 700 "$SECRETS"
  HASH=$(node web/hash-password.mjs)
  umask 077
  printf 'EVEK_PASSWORD_HASH=%s\nEVEK_SESSION_SECRET=%s\n' "$HASH" "$(openssl rand -hex 32)" > "$SECRETS/evek.env"
  echo "saved (hashed) in $SECRETS/evek.env — run 'push' to apply"
  ;;
push)
  # push [--full] [--force-restart]
  #   default: if nothing that needs a restart changed (server code, its
  #   dependencies, disk images, container settings), only the page files
  #   are copied: no restart, running nodes are not touched. Otherwise the
  #   image is rebuilt and the containers restart (running nodes see a short
  #   network blip and reconnect).
  #   Open tabs notice the new version and offer "Reload and restart node";
  #   --force-restart makes them do it themselves after a short countdown.
  need_domain
  FULL=0; MODE=notify
  for a in "${@:2}"; do case "$a" in
    --full) FULL=1 ;; --force-restart) MODE=force ;;
    *) echo "unknown option: $a"; exit 1 ;; esac; done
  [ -f "$SECRETS/evek.env" ] || { echo "set a password first: $0 password"; exit 1; }
  for f in share/pillar.erofs share/debug.erofs share/services.erofs share/newlog/newlogd share/edgeview/edge-view; do
    [ -e "$f" ] || { echo "missing $f (see the Dockerfile header)"; exit 1; }
  done
  umask 077
  printf 'EVEK_DOMAIN=%s\nEVEK_APEX=%s\n' "$DOMAIN" "$APEX" > "$SECRETS/site.env"
  printf 'EVEK_CLUSTERS=%s\n' "${EVEK_CLUSTERS:-}" > "$SECRETS/app.env"   # non-secret app settings
  # the redirect block only when there is a bare domain to redirect
  if [ -n "$APEX" ]; then cp deploy/Caddyfile "$SECRETS/Caddyfile"
  else sed '/^{\$EVEK_APEX} {/,/^}/d' deploy/Caddyfile > "$SECRETS/Caddyfile"; fi
  # the page: web/'s top-level files that the browser loads (the rest of web/ runs on the server)
  PAGE_FILES=$(cd web && ls -p | grep -v / | grep -vE '^(server\.mjs|hash-password\.mjs|package(-lock)?\.json|README\.md)$')
  REV=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- web || echo +dirty)
  printf '{"version":"%s-%s","mode":"%s"}\n' "$REV" "$(date -u +%Y%m%dT%H%M%SZ)" "$MODE" > "$SECRETS/version.json"
  chmod 644 "$SECRETS/version.json"   # the container's server runs as another user
  # what a restart is needed for: everything in the image or the container
  # settings except the page files
  SERVER_HASH=$( { cat Dockerfile web/server.mjs web/hash-password.mjs web/package.json web/package-lock.json \
      deploy/run.sh "$SECRETS/Caddyfile" "$SECRETS/evek.env" "$SECRETS/site.env" "$SECRETS/app.env";
    find share/pillar.erofs share/debug.erofs share/services.erofs share/newlog share/edgeview share/eve-config-zedcloud web-ready \
      -type f -exec shasum -a 256 {} + | sort -k2; } | shasum -a 256 | cut -c1-16)
  push_page() {
    # (macOS tar: leave out Apple metadata the server's tar would warn about)
    COPYFILE_DISABLE=1 tar $(tar --version 2>/dev/null | grep -q bsdtar && echo --no-mac-metadata) \
      -czf - -C web $PAGE_FILES -C "../$SECRETS" version.json \
      | g compute ssh "$VM" --zone "$ZONE" --command 'mkdir -p evek/page && tar -xzf - -C evek/page'
  }
  g compute ssh "$VM" --zone "$ZONE" --command 'mkdir -p evek && chmod 700 evek'
  REMOTE_HASH=$(g compute ssh "$VM" --zone "$ZONE" --command 'cat evek/server.hash 2>/dev/null' 2>/dev/null | tr -d '\r\n' || true)
  if [ "$FULL" = 0 ] && [ "$SERVER_HASH" = "$REMOTE_HASH" ]; then
    push_page
    echo "page updated, nothing restarted: https://$DOMAIN/ (open tabs: $MODE)"
    exit 0
  fi
  echo "server, image or settings changed (or --full): rebuilding and restarting"
  docker buildx build --platform linux/amd64 -t evek-browser --load .
  docker save evek-browser | gzip > "$SECRETS/evek-browser.tar.gz"
  g compute scp --zone "$ZONE" "$SECRETS/evek-browser.tar.gz" "$SECRETS/evek.env" "$SECRETS/site.env" \
    "$SECRETS/app.env" "$SECRETS/Caddyfile" deploy/run.sh "$VM:evek/"
  rm -f "$SECRETS/evek-browser.tar.gz"
  push_page
  g compute ssh "$VM" --zone "$ZONE" --command "until command -v docker >/dev/null; do echo waiting for docker; sleep 5; done; sudo sh evek/run.sh && echo $SERVER_HASH > evek/server.hash"
  echo "deployed: https://$DOMAIN/ (first visit may take a minute while Caddy gets the certificate; open tabs: $MODE)"
  ;;
status)
  g compute instances describe "$VM" --zone "$ZONE" --format='value(status,networkInterfaces[0].accessConfigs[0].natIP)'
  g compute ssh "$VM" --zone "$ZONE" --command 'sudo docker ps --format "{{.Names}}\t{{.Status}}"; sudo docker logs --tail 5 app'
  ;;
*) sed -n '2,18p' "$0"; exit 1 ;;
esac
