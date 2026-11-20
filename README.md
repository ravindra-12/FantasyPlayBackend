# FantasyPlay API

Express.js + TypeScript API backed by PostgreSQL through Prisma.

## Get started

1. Copy `.env.example` to `.env` and set `DATABASE_URL` for your PostgreSQL database.
2. Install dependencies with `npm install`.
3. Generate Prisma Client: `npm run prisma:generate`.
4. Create the initial database migration: `npm run prisma:migrate -- --name init`.
5. Start development: `npm run dev`.

`GET /health` checks the API and its database connection.
