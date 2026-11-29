# Zeropunch, self-hosted: the Worker code of src/ on Node, with a SQLite file instead of D1.
# No dependencies to install: the server uses only what Node ships (node:http, node:sqlite).
FROM node:26-alpine

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080

WORKDIR /app
COPY package.json LICENSE ./
COPY migrations ./migrations
COPY public ./public
COPY src ./src
COPY server ./server
# The restore of a pulled backup runs inside the image too (README «Backup»).
COPY scripts/backup-restore.mjs ./scripts/backup-restore.mjs

# The database lives in /data (a volume), owned by the unprivileged user the server runs as (uid 1000).
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node", "server/healthcheck.js"]

CMD ["node", "server/main.js"]
