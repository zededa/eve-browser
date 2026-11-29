#!/bin/sh
# Runs on the server: (re)start the EVE in a browser page container and its Caddy TLS
# front. Expects, in this directory:
#   evek-browser.tar.gz   the image (docker save | gzip), optional on restarts
#   Caddyfile
#   evek.env              EVEK_PASSWORD_HASH=..., EVEK_SESSION_SECRET=...
#   site.env              EVEK_DOMAIN=www.example.com, EVEK_APEX=example.com
#   app.env               optional non-secret app settings (EVEK_CLUSTERS=...)
#   page/                 the page files (index.html, main.js, icons, version.json);
#                         served from here so page updates need no restart
set -eu
cd "$(dirname "$0")"
if [ -f evek-browser.tar.gz ]; then
  gunzip -c evek-browser.tar.gz | docker load
  rm evek-browser.tar.gz
fi
docker network inspect evek >/dev/null 2>&1 || docker network create evek
docker rm -f app caddy >/dev/null 2>&1 || true
docker run -d --name app --network evek --restart unless-stopped \
  --env-file evek.env $( [ -f app.env ] && echo --env-file app.env ) -e EVEK_TRUST_PROXY=1 \
  $( [ -d page ] && echo "-v $PWD/page:/app/page:ro -e EVEK_PAGE_DIR=/app/page" ) \
  --log-opt max-size=20m --log-opt max-file=3 \
  evek-browser
docker run -d --name caddy --network evek --restart unless-stopped \
  -p 80:80 -p 443:443 --env-file site.env \
  -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" -v caddy_data:/data -v caddy_config:/config \
  --log-opt max-size=20m --log-opt max-file=3 \
  caddy:2.8.4
docker image prune -f >/dev/null
docker ps --format '{{.Names}}\t{{.Status}}'
