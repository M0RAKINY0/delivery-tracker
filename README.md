# delivery-tracker

Real-time package delivery tracking service built with TypeScript, Fastify, PostgreSQL (Drizzle ORM + `postgres.js`), Redis (`ioredis`), and Socket.io.

See [architecture.md](./architecture.md) for the design overview and milestones.

## Quick Start

```bash
cp .env.example .env
docker compose up -d postgres redis
npm install
npm run db:migrate
npm run dev
```

## Scripts

- `npm run dev` — start API with hot reload (`tsx watch`)
- `npm run build` — compile TypeScript into `dist/`
- `npm run start` — run compiled server (`node dist/server.js`)
- `npm run lint` — run Biome lint + format checks
- `npm run lint:fix` — auto-fix Biome lint + formatting
- `npm run typecheck` — run `tsc --noEmit`
- `npm test` — run Vitest test suite
- `npm run db:generate` — generate Drizzle migrations
- `npm run db:migrate` — apply pending migrations
- `npm run db:check` — verify Drizzle migration integrity
