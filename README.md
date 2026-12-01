# FantasyPlay API

Express.js + TypeScript API backed by PostgreSQL through Prisma.

## Get started

1. Copy `.env.example` to `.env` and set `DATABASE_URL` for your PostgreSQL database.
2. Install dependencies with `npm install`.
3. Generate Prisma Client: `npm run prisma:generate`.
4. Create the initial database migration: `npm run prisma:migrate -- --name init`.
5. Start development: `npm run dev`.

`GET /health` checks the API and its database connection.

## Selected-match cricket module

The HTTP API reads PostgreSQL and Redis. The separate worker owns CricAPI discovery and match operations and the paid-request ledger. No provider credential is needed to start the API, run tests, or browse Swagger.

Run `npm run prisma:generate`, `npx prisma migrate deploy`, and `npm run build` after installation. Run `npm test` to exercise mocked responses against an isolated PostgreSQL schema. The public read paths under `/api/v1` are `GET /matches`, `GET /matches/:id`, `GET /matches/:id/players`, and `GET /matches/:id/scorecard`. A selected match becomes visible once imported. An unavailable squad or scorecard has a null value. Snapshots include their UTC update time and freshness. Redis expiry or outage uses PostgreSQL. During a Redis outage public cricket reads use a bounded per-process IP limit.

### Operator setup

1. In the dashboard, open **Import cricket data**, choose All matches or Current matches and fetch a page. For an entire series, choose Entire series and fetch its schedule. Select matches or the entire series. Only imported matches appear on public pages. Existing CRICKET_MATCH_IDS selections continue to work.
2. Configure the backend-only `CRICK_API_KEY`, the account's UTC reset minute and endpoint costs. Set `CRICKET_DAILY_BUDGET` to the maximum daily units once approved. Default budget is zero. A super admin can set a total allowance for the current provider day from Import cricket data. A positive environment cap bounds this allowance; it expires at the configured reset. The worker conservatively charges timeouts and ambiguous crash outcomes. Each HTTP attempt, including retries and each list page, requires its own reservation.
3. Start the worker separately with `npm run cricket -- run`. The default scheduling and refresh interval is 300 seconds. Override an endpoint using `CRICKET_INTERVAL_<UPPERCASE_ENDPOINT>` in seconds and `CRICKET_COST_<UPPERCASE_ENDPOINT>` in units. Explicitly queued work is checked every CRICKET_QUEUE_SECONDS (default 5); scheduled refreshes use the worker interval. Configure reconciliation delay and cache TTL separately in `.env.example`.
4. Inspect `npm run cricket -- usage` for the day's dispatched attempts, reserved costs, provider-reported hits, limit and credits. The worker pauses paid dispatch when Redis is unavailable. Displayed cached data may lag a successful sync by the configured cache TTL.

### Sync controls

Use `POST /api/v1/admin/cricket/sync` to enqueue one job. A list request takes an endpoint and offset. A match request takes an endpoint and selected UUID. Points additionally require a nonnegative integer ruleset. `GET /api/v1/admin/cricket/usage` returns budget and attempt counts. Both routes require a cricket operator bearer token or the application's injected admin permission checker. To use the standalone operator, configure `CRICKET_OPERATOR_TOKEN_SHA256` with the SHA-256 hex digest of a dedicated random token, and use the original token in the Authorization header. The CLI uses the local operator's database access.

The worker imports missing selected IDs through match_info. It fetches supported squads and scorecards, and reconciles a completed scorecard until two matching final snapshots have been received at least one reconciliation interval apart. A correction restarts that interval. matches and currentMatches support operator-requested pages. Only allowlisted records are saved. match_points runs only for explicitly queued jobs. Read the saved result with `npm run cricket -- points <match-id> <ruleset>`. Provider points are separate from FantasyPlay scoring.

For a local server on port 3007:

```bash
curl http://localhost:3007/api/v1/matches
curl http://localhost:3007/api/v1/matches/$MATCH_ID/scorecard
curl -H "Authorization: Bearer $OPERATOR_TOKEN" http://localhost:3007/api/v1/admin/cricket/usage
```

Swagger UI is available at `/api-docs/` and the generated contract at `/api-docs.json`.

## Dashboard administrator accounts

Open the dashboard's `/register` page for initial setup. Enter your name, email, a password of at least 12 characters and the backend's `ADMIN_BOOTSTRAP_TOKEN`. The first registration creates a super admin and consumes bootstrap access. Sign in at `/login`. From the account menu, a super admin can register further administrators and choose their role. Keep the bootstrap token backend-only and remove it after setup.

The API uses `/api/v1/admin/auth/register`, `login`, `refresh`, `me` and `logout`. Register accepts a bootstrap or super-admin bearer token. Access tokens last 15 minutes. Refresh tokens rotate and expire after 30 days. Five failed password attempts lock the account for 15 minutes. Generate independent high-entropy backend values for `ADMIN_JWT_SECRET` and `ADMIN_BOOTSTRAP_TOKEN`. See Swagger for request bodies and response schemas. Vite proxies local dashboard requests to port 3007. For deployment, serve the API at the same origin or set the dashboard build variable `VITE_API_BASE_URL` and configure backend CORS.

A saved CricAPI series_info JSON file can populate the admin catalog without a paid request. Import commits fixture summaries immediately. Optional squad, scorecard and ruleset-specific fantasy points jobs run under the shared budget. Ongoing polling is opt-in for dashboard-imported matches. Provider points can be read by ruleset on the match scorecard page.
