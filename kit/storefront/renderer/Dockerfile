FROM node:22-bookworm-slim@sha256:43ac6c60b8f89723f746e8a92ce91abd5017e627ce1ddfe4238355d3a30b772c

WORKDIR /app

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node vendor/aisles-core-4eff52cb0d01.tgz ./vendor/aisles-core-4eff52cb0d01.tgz
RUN npm ci --no-audit --no-fund \
	&& npm cache clean --force

COPY --chown=node:node tsconfig.json vite.config.ts ./
COPY --chown=node:node renderer/container-entry.mjs ./renderer-container-entry.mjs
COPY --chown=node:node src/app.html src/app.d.ts ./src/
COPY --chown=node:node src/lib/aisles ./src/lib/aisles
COPY --chown=node:node src/lib/brands ./src/lib/brands
COPY --chown=node:node src/lib/server/runtime-limits.ts ./src/lib/server/runtime-limits.ts
COPY --chown=node:node src/lib/testing ./src/lib/testing
COPY --chown=node:node src/lib/validation ./src/lib/validation
COPY --chown=node:node src/routes/+layout.svelte ./src/routes/+layout.svelte
COPY --chown=node:node static/catalog ./static/catalog
COPY --chown=node:node static/openhour-catalog ./static/openhour-catalog

# SvelteKit's generated aliases and ambient types are required by Vite. Keep a
# read-only seed in the image; the runner copies it into the explicit tmpfs.
RUN npm run prepare \
	&& node renderer-container-entry.mjs --write-core-limits \
	&& cp -a .svelte-kit .svelte-kit-seed \
	&& mkdir -p node_modules/.vite node_modules/.vite-temp \
	&& chown -R node:node .svelte-kit .svelte-kit-seed node_modules/.vite node_modules/.vite-temp

ENV HOME=/tmp \
	XDG_CACHE_HOME=/tmp/cache \
	NO_UPDATE_NOTIFIER=1

USER node

CMD ["sh", "-c", "cp -R /app/.svelte-kit-seed/. /app/.svelte-kit/ && exec npm run validate:rendered -- --testTimeout=300000"]
