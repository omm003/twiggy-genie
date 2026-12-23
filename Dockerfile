FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
# Without DATABASE_URL the embedded Postgres lives in /tmp (ephemeral). Use Neon/Supabase in production.
ENV NODE_ENV=production PORT=3000 PGLITE_DIR=/tmp/pglite
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json tsconfig.json ./
COPY server ./server
COPY twiggy_genie_v1 ./twiggy_genie_v1
EXPOSE 3000
USER node
CMD ["node", "--import", "tsx", "server/src/index.ts"]
