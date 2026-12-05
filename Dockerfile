# ------------------------------------------------------------
# Build Stage
# ------------------------------------------------------------
FROM node:22-alpine3.23 AS builder

WORKDIR /app

# Package-Dateien zuerst kopieren (Docker Cache)
COPY package*.json ./
COPY backend/package*.json ./backend/
COPY frontend/package*.json ./frontend/
COPY shared/package*.json ./shared/

# Abhängigkeiten installieren
RUN npm ci

# Rest des Projekts kopieren
COPY . .

# Shared (falls vorhanden)
RUN npm run build --workspace shared --if-present

# Frontend bauen
RUN npm run build --workspace frontend

# DevDependencies entfernen
RUN npm prune --omit=dev


# ------------------------------------------------------------
# Runtime Stage
# ------------------------------------------------------------
FROM node:22-alpine3.23

WORKDIR /app

ARG APP_VERSION=dev
ARG APP_BUILD=0
ARG BUILD_DATE=unknown
ARG VCS_REF=unknown
# dev = Entwicklungs-Image (:dev), release = Release-Image (:latest, :vX.Y.Z)
ARG APP_CHANNEL=release

ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    APP_BUILD=${APP_BUILD} \
    BUILD_DATE=${BUILD_DATE} \
    VCS_REF=${VCS_REF} \
    APP_CHANNEL=${APP_CHANNEL}

# Dateien übernehmen
COPY --from=builder /app .

# PostgreSQL-Werkzeuge für `fahrtenbuch backup/restore`. Mehrere
# Hauptversionen, damit pg_dump zur Serverversion passt (16 = Compose-Standard,
# 17/18 für eigene neuere Datenbankserver). Das Basis-Image ist auf Alpine 3.23
# festgesetzt: ab Alpine 3.25 gibt es postgresql16-client nicht mehr.
RUN apk add --no-cache postgresql16-client \
    && (apk add --no-cache postgresql17-client postgresql18-client || true) \
    && chmod +x /app/backend/src/cli/fahrtenbuch.js \
    && ln -s /app/backend/src/cli/fahrtenbuch.js /usr/local/bin/fahrtenbuch

# Upload-Verzeichnis
RUN mkdir -p /data/uploads /data/backups /data/osm-tile-cache \
    && chown -R node:node /data

# Nicht als root laufen
USER node

EXPOSE 3000

CMD ["npm", "run", "start", "--workspace", "backend"]