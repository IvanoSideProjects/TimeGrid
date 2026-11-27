# syntax=docker/dockerfile:1
#
# Three targets from one file:   app  = the API (Node, SQLite)      web = nginx + the static frontend
#                                test = runs the backend test suite (docker build --target test .)
#
# LONGEVITY: every base image is pinned to an exact version. Upgrading Node is a deliberate act:
# change NODE_VERSION, then `docker build --target test .` must pass before anything is deployed
# (node:sqlite is still flagged experimental in Node 22/24; the test suite is the safety net).
ARG NODE_VERSION=22.23.4
ARG NGINX_VERSION=1.30.7

############################ test ############################
FROM node:${NODE_VERSION}-alpine AS test
WORKDIR /app
COPY backend/package.json ./
COPY backend/server.js ./
COPY backend/src ./src
COPY backend/db ./db
COPY backend/tests ./tests
RUN npm test

############################ app #############################
FROM node:${NODE_VERSION}-alpine AS app
# su-exec: the entrypoint fixes ownership of the bind-mounted data folder, then drops root.
RUN apk add --no-cache su-exec tini
WORKDIR /app
COPY backend/package.json ./
COPY backend/server.js ./
COPY backend/src ./src
COPY backend/db ./db
COPY docker/app-entrypoint.sh /usr/local/bin/app-entrypoint.sh
RUN chmod +x /usr/local/bin/app-entrypoint.sh && mkdir -p /app/data /backups && chown -R node:node /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 PORT=3000 \
    DB_PATH=/app/data/timegrid.db \
    NODE_OPTIONS="--max-old-space-size=64 --disable-warning=ExperimentalWarning"
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/app-entrypoint.sh"]
CMD ["node", "server.js"]

############################ web #############################
FROM nginx:${NGINX_VERSION}-alpine AS web
RUN apk add --no-cache openssl
COPY frontend/index.html /usr/share/nginx/html/index.html
COPY frontend/css /usr/share/nginx/html/css
COPY frontend/js /usr/share/nginx/html/js
COPY frontend/vendor /usr/share/nginx/html/vendor
COPY nginx/templates /etc/nginx/templates
COPY nginx/security-headers.conf /etc/nginx/security-headers.conf
COPY nginx/scripts/tls-select.sh /usr/local/bin/tls-select.sh
COPY nginx/scripts/15-tls.sh /docker-entrypoint.d/15-tls.sh
RUN chmod +x /usr/local/bin/tls-select.sh /docker-entrypoint.d/15-tls.sh
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/healthz || exit 1
