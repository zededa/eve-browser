# The EVE in a browser page + relay as one container (hosted mode on by default).
# Large artifacts must exist in the build context first:
#   web-ready/            kernel bundle, alpine.erofs, data-disk template (in git)
#   share/pillar.erofs    scripts/build-pillar-erofs.sh regenerates it
#   share/newlog/, share/edgeview/   scripts/extract-eve-services.sh
#   share/debug.erofs   scripts/build-debug-erofs.sh (sshd, collect-info)
#   share/services.erofs scripts/build-services-erofs.sh (after extract-eve-services.sh)
# Only the zedcloud seed goes in: the Adam/orchestrator seeds carry lab
# onboarding keys and cannot work on a hosted site anyway.
FROM node:22-alpine
WORKDIR /app
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci --omit=dev
COPY web/ web/
COPY web-ready/ web-ready/
COPY share/pillar.erofs share/pillar.erofs
COPY share/debug.erofs share/debug.erofs
COPY share/services.erofs share/services.erofs
COPY share/newlog/ share/newlog/
COPY share/edgeview/ share/edgeview/
COPY share/eve-config-zedcloud/ share/eve-config-zedcloud/
ENV EVEK_HOSTED=1 EVEK_BIND=0.0.0.0 EVEK_PORT=8090 EVEK_PROFILES=zedcloud
EXPOSE 8090
# Numeric uid (node = 1000 in node:22-alpine): Kubernetes runAsNonRoot cannot verify a user name.
USER 1000
CMD ["node", "web/server.mjs"]
