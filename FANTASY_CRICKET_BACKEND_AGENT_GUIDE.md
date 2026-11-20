# Fantasy Cricket — Backend API Implementation Specification

**Version:** 1.0 | **Target:** existing Node.js + TypeScript + Express + PostgreSQL + Prisma project | **Audience:** coding agent

## 0. Mandatory agent instructions

You are working in an EXISTING repository. Inspect `package.json`, Prisma schema, existing migrations, `src/`, auth, routing, validation, Swagger, environment sample, and tests first. **Do not reinstall, reinitialize, overwrite, or regenerate the project structure blindly.** Preserve established conventions and reuse dependencies. Produce a brief gap analysis and implement in the phase order below. Work in small reviewable changes; after each module run typecheck, tests, migration checks, and verify Swagger. Do not claim a feature complete without tests. Never log secrets, OTPs, refresh tokens, or provider keys. Do not run destructive Prisma reset or drop existing data. Never commit `.env`.

**Business scope:** free-entry fantasy cricket with noncash, nontransferable, nonredeemable virtual rewards. No payment gateway, wallet, deposit, cash prizes, withdrawals, paid contests, cash bonuses, or cash-equivalent rewards. Direct APK distribution does not override applicable laws. Provider contracts, data licensing, tournament coverage and refresh limits must be checked before production.

## 1. Technical constraints and conventions

- Node.js + TypeScript + Express.js, PostgreSQL + Prisma ORM (installed); Redis + BullMQ, Socket.IO, Swagger/OpenAPI, Zod or existing validation library, JWT access + rotating refresh tokens, MSG91 OTP, Firebase FCM.
- All REST routes under `/api/v1`; Swagger UI `/api-docs`, OpenAPI JSON `/api-docs.json`; health endpoints `/health` and `/ready` (adjust to existing conventions).
- Modules: route → validation → controller → service → repository/Prisma; background workers separate from HTTP handlers. Use dependency injection for external providers, clock, notifications and queues to make tests deterministic.
- JSON response: `{ "success": true, "message": "...", "data": {}, "meta": {} }`; error: `{ "success": false, "message": "...", "error": { "code": "VALIDATION_ERROR", "details": [] }, "requestId": "..." }`.
- Standard HTTP codes: 200 read/update, 201 create, 202 accepted async, 204 delete, 400 invalid, 401 unauthenticated, 403 forbidden, 404 missing, 409 conflict, 422 rule violation, 429 rate limit, 500 internal, 503 provider unavailable. Centralize mapping and request IDs.
- List queries: `page`, `limit` (bounded), `search`, `sort`, `status`, dates; return pagination metadata. UTC ISO-8601 in API; timestamps timezone-aware in DB. Decimal/numeric for fantasy points and credits; never floating-point money (not applicable to this MVP).
- Security: authenticated ownership checks; admin RBAC; per-user/IP rate limits; Zod validation; parameterized Prisma queries; safe file upload validation; security headers/CORS; audit sensitive admin changes; no secrets in API responses.
- All write operations that can be retried (join, finalize, rewards, sync) must be idempotent and transactional; enforce DB uniqueness and concurrency protection. Index `matchId`, `userId`, `contestId`, provider IDs, statuses and timestamps as appropriate.

## 2. External provider boundary — do NOT recreate cricket data manually

Cricket provider supplies tournament/series, schedules, match status, real cricket teams, player profiles, squads, playing XI when published, live scorecard, player batting/bowling/fielding stats, and final scorecard. Ball-by-ball is optional depending on contracted coverage. Candidate providers in original spec: Sportmonks, Roanuz, CricketData.org/CricAPI. **No provider selected yet. Do not invent real provider endpoints or response schemas.** Implement a provider-agnostic adapter with fixture/mock provider first; replace adapter after plan and schema verification.

Adapter contract (illustrative TypeScript): `listSeries()`, `listMatches(range)`, `getMatch(id)`, `getTeams(ids)`, `getSquad(matchId)`, `getPlayingXI(matchId)`, `getScorecard(matchId)`, `getPlayerStats(matchId)`; support provider capabilities and missing fields. Normalize stable provider IDs to local IDs, match status, overs, innings, score, player roles, events and corrections. Use upsert by `(provider, externalId)`; maintain provenance, raw payload reference/hash, lastSyncAt, lastSuccessfulSyncAt, stale flag, retry status and error logs. Never expose provider credentials to mobile clients. Cache frequently read live endpoints. Apply provider rate limits and exponential backoff. Never fabricate a playing XI or missing statistics.

**Custom backend** owns fantasy player credits, match eligibility, fantasy teams, team rules, contests, entries, fantasy scoring, leaderboards, results, rewards, notifications, admin and support. A provider scorecard is not a fantasy points/leaderboard service.

## 3. Full REST API inventory — implement in phases

All paths below include `/api/v1`. `Public` = anonymous; `User` = JWT; `Admin` = admin JWT with RBAC. For every endpoint document method/path/tag/summary/description/parameters/request body/responses/security and sample payloads in Swagger annotations next to the route or controller.

### Phase A — foundation, authentication, profile

| Method | Path | Access | Implementation / acceptance |
|---|---|---|---|
| GET | `/health` (root) | Public | process alive; no secrets |
| GET | `/ready` (root) | Public | DB/Redis readiness, sanitized |
| POST | `/auth/send-otp` | Public | phone normalization, rate limit, MSG91 send; generic response |
| POST | `/auth/resend-otp` | Public | cooldown, max attempts, abuse protection |
| POST | `/auth/verify-otp` | Public | verify with provider or secure server-side challenge; upsert user; issue tokens |
| POST | `/auth/refresh` | Public with refresh token | rotate/revoke session, reuse detection |
| POST | `/auth/logout` | User | revoke current refresh session |
| POST | `/auth/logout-all` | User | revoke all sessions (addition) |
| GET | `/auth/me` | User | sanitized current user |
| GET | `/users/profile` | User | user profile |
| PATCH | `/users/profile` | User | allowlisted profile fields |
| POST | `/users/avatar` | User | multipart image; validate size/type; storage adapter |
| GET | `/users/stats` | User | participation stats |
| GET | `/users/match-history` | User | paginated match history |
| GET | `/users/settings` | User | preferences (addition) |
| PATCH | `/users/settings` | User | notification settings (addition) |
| DELETE | `/users/account` | User | request deletion; safe retention policy |

Tables: `users`, `otp_verifications`, `refresh_tokens`, `user_sessions`, `user_settings`, `user_status_history`. Never store OTP plaintext; expire challenges; avoid user enumeration. Return `accessToken`, `refreshToken`, `expiresIn`, sanitized user only on verified login.

### Phase B — admin authentication, roles, dashboard and users

| Method | Path | Access | Implementation |
|---|---|---|---|
| POST | `/admin/auth/login` | Public | secure admin credentials, lockout/rate limit |
| POST | `/admin/auth/logout` | Admin | revoke session |
| POST | `/admin/auth/refresh` | Admin refresh | rotate admin refresh (addition) |
| GET | `/admin/auth/me` | Admin | admin identity/permissions (addition) |
| GET | `/admin/roles` | Admin RBAC | role list |
| POST | `/admin/roles` | Super admin | create role |
| GET | `/admin/permissions` | Admin RBAC | permission list |
| POST | `/admin/users` | Super admin | create admin account; distinct from end users |
| PATCH | `/admin/users/:id` | Super admin | update admin and roles |
| GET | `/admin/dashboard` | Admin | totals, live matches, failed syncs |
| GET | `/admin/dashboard/users` | Admin | time-filtered user metrics |
| GET | `/admin/dashboard/matches` | Admin | match metrics |
| GET | `/admin/dashboard/contests` | Admin | contest metrics |
| GET | `/admin/users` | Admin RBAC | end-user search/list |
| GET | `/admin/users/:id` | Admin RBAC | end-user details |
| PATCH | `/admin/users/:id/status` | Admin RBAC | block/unblock with reason and audit |
| GET | `/admin/users/:id/contests` | Admin RBAC | entries |
| GET | `/admin/users/:id/teams` | Admin RBAC | fantasy teams |

Tables: `admin_users`, `roles`, `permissions`, `role_permissions`, `admin_user_roles`, `audit_logs`, `users`, `user_status_history`. Define granular permissions (`match.read`, `match.write`, `contest.write`, `result.finalize`, `user.block`, etc.). No privilege escalation; separate admin and user tokens.

### Phase C — series, real cricket teams, players, match management

| Method | Path | Access | Implementation |
|---|---|---|---|
| GET | `/admin/series` | Admin | list series |
| POST | `/admin/series` | Admin match.write | manual series |
| GET | `/admin/series/:id` | Admin | series details |
| PATCH | `/admin/series/:id` | Admin match.write | update series |
| POST | `/admin/series/import` | Admin match.write | import from provider |
| GET | `/cricket-teams` | Public | real cricket teams |
| GET | `/cricket-teams/:id` | Public | real team details |
| POST | `/admin/cricket-teams` | Admin | create real team |
| PATCH | `/admin/cricket-teams/:id` | Admin | edit real team |
| POST | `/admin/cricket-teams/import` | Admin | provider import |
| GET | `/players` | Public | paginated player directory, filters |
| GET | `/players/:id` | Public | player details |
| POST | `/admin/players` | Admin | create player |
| PATCH | `/admin/players/:id` | Admin | update player |
| POST | `/admin/players/import` | Admin | import player profiles |
| PATCH | `/admin/match-players/:id` | Admin | credits, selectable, playing XI status |
| GET | `/matches` | Public | paginated match list/status filters |
| GET | `/matches/upcoming` | Public | upcoming matches |
| GET | `/matches/live` | Public | live matches |
| GET | `/matches/completed` | Public | completed matches |
| GET | `/matches/:id` | Public | details, countdown, lockAt |
| GET | `/matches/:id/players` | Public | match squad, credits, roles, playingXI status |
| GET | `/matches/:id/scorecard` | Public | cached scorecard, timestamp/stale indicator |
| POST | `/admin/matches` | Admin | create match |
| PATCH | `/admin/matches/:id` | Admin | update draft/upcoming match |
| POST | `/admin/matches/import` | Admin | import match |
| POST | `/admin/matches/:id/publish` | Admin | publish validated match |
| POST | `/admin/matches/:id/sync` | Admin | enqueue provider sync |
| POST | `/admin/matches/:id/cancel` | Admin | cancel and safely close contests |
| POST | `/admin/cricket/sync-series` | Admin | enqueue series sync |
| POST | `/admin/cricket/sync-matches` | Admin | enqueue matches sync |
| POST | `/admin/cricket/sync-players` | Admin | enqueue player sync |
| POST | `/admin/cricket/matches/:id/sync-score` | Admin | enqueue score sync |
| GET | `/admin/cricket/sync-logs` | Admin | paginated failures and history |

Tables: `series`, `cricket_teams`, `players`, `matches`, `match_players`, `match_status_history`, `cricket_api_providers`, `cricket_sync_logs`. Real players have role `WK|BAT|AR|BOWL`; credits are **per match**, not necessarily globally fixed. Match statuses `UPCOMING|LIVE|COMPLETED|CANCELLED|POSTPONED`. Use a state machine and immutable provider references. If fixture feed unavailable, use seeded fake fixtures clearly marked test-only.

### Phase D — fantasy team creation (100% custom)

| Method | Path | Access | Implementation |
|---|---|---|---|
| GET | `/matches/:id/team-rules` | Public | published versioned rules |
| POST | `/fantasy-teams` | User | create 11-player team |
| GET | `/fantasy-teams` | User | my teams filtered by match |
| GET | `/fantasy-teams/:id` | User owner | team with selected players |
| PATCH | `/fantasy-teams/:id` | User owner | edit before lock only |
| DELETE | `/fantasy-teams/:id` | User owner | delete if not locked/entered as policy |
| GET | `/fantasy-teams/:id/points` | User owner | points + captain multipliers |
| PUT | `/admin/matches/:id/team-rules` | Admin | set future team rules (addition) |

**Sample create body:**
```json
{
  "matchId": "match_uuid",
  "name": "Team 1",
  "playerIds": ["p1","p2","p3","p4","p5","p6","p7","p8","p9","p10","p11"],
  "captainId": "p1",
  "viceCaptainId": "p2"
}
```

Validation, performed server-side in one transaction: exactly 11 unique eligible players from match squad; one captain and distinct vice-captain both in selected 11; total credits ≤100; max 7 from one real team; WK 1–4, BAT 3–6, AR 1–4, BOWL 3–6; limits are configurable per match/rule version; no writes at or after `lockAt`; no unauthorized edits; configurable max fantasy teams/user/match. If entered contest, edits must respect contest lock and snapshot rules. Persist immutable selection snapshot at lock, including role and credit. Use `422 TEAM_RULE_VIOLATION` with structured errors.

Tables: `fantasy_teams`, `fantasy_team_players`, `fantasy_team_rules`. No third-party fantasy team API.

### Phase E — free contests (100% custom)

| Method | Path | Access | Implementation |
|---|---|---|---|
| GET | `/matches/:id/contests` | Public | available contests with slots |
| GET | `/contests/:id` | Public | details, free entry, rules, status |
| POST | `/contests/:id/join` | User | join with `fantasyTeamId` |
| GET | `/contests/:id/entries` | User | paginated entries, privacy controls |
| GET | `/contests/:id/leaderboard` | User | live ranks |
| GET | `/users/me/contests` | User | joined contests |
| POST | `/admin/contests` | Admin contest.write | create free contest |
| GET | `/admin/contests` | Admin | list all contests |
| PATCH | `/admin/contests/:id` | Admin | edit only safe fields/states |
| POST | `/admin/contests/:id/publish` | Admin | validate and publish |
| POST | `/admin/contests/:id/cancel` | Admin | cancel, no monetary refunds |
| GET | `/admin/contests/:id/entries` | Admin | participant audit (addition) |

Contest statuses: `DRAFT|OPEN|FULL|LOCKED|LIVE|COMPLETED|CANCELLED`. Join requires contest OPEN/not full/not closed; eligible team belongs to caller and same match; respect max entries per user; prevent duplicate team entry; enforce capacity atomically using transaction/conditional update and uniqueness constraint; idempotency key for retries. Persist participant snapshot at lock. Never accept `entryFee`, `prizePool`, `wallet`, `cashReward` inputs. Tables `contests`, `contest_entries`, `contest_rules`.

### Phase F — live cricket feed, scoring and corrections

| Method | Path | Access | Implementation |
|---|---|---|---|
| GET | `/matches/:id/live` | Public | normalized current score, innings, overs, lastUpdatedAt, stale |
| GET | `/matches/:id/scorecard` | Public | batting/bowling scorecard |
| GET | `/matches/:id/player-stats` | Public | normalized individual stats |
| GET | `/matches/:id/fantasy-points` | Public | player fantasy points list |
| GET | `/matches/:id/players/:playerId/points` | Public | detailed points breakdown |
| GET | `/fantasy-teams/:id/points` | User owner | team points with C/VC multiplier |
| GET | `/admin/scoring-rules` | Admin | current/future scoring rules |
| PUT | `/admin/scoring-rules/:id` | Admin scoring.write | update only future version |
| POST | `/admin/matches/:id/recalculate` | Admin scoring.write | idempotent recalc job |

Example rules: run +1, four bonus +1, six bonus +2, wicket +25, catch +8, maiden +12, captain ×2, vice-captain ×1.5. These are **examples**, not final rules. Implement configurable versioned scoring per format/match; add strike-rate, economy, milestones, dismissal and fielding only after rules are approved. Never mutate locked match scoring rules in place. Recompute from latest canonical player stats or deterministic event ledger, not by repeatedly adding delta to totals; support corrections, duplicate/out-of-order events, provider event IDs and version/hash checks. Save per-player breakdown, aggregate team points, enqueue leaderboard update. Decimal precision; consistent rounding.

Tables: `match_live_scores`, `match_events`, `player_match_stats`, `scoring_rules`, `scoring_rule_versions`, `player_fantasy_points`, `fantasy_team_points_history`.

### Phase G — leaderboard, results, virtual rewards

| Method | Path | Access | Implementation |
|---|---|---|---|
| GET | `/contests/:id/leaderboard` | User | paginated ranked entries, updatedAt |
| GET | `/contests/:id/my-rank` | User | rank for caller's entries |
| GET | `/contests/:id/results` | User | final results after finalized |
| GET | `/admin/contests/:id/leaderboard` | Admin | audit leaderboard |
| POST | `/admin/matches/:id/finalize` | Admin result.finalize | verify scorecard then finalize match |
| POST | `/admin/contests/:id/finalize` | Admin result.finalize | freeze leaderboard, issue virtual rewards |
| GET | `/admin/contests/:id/results` | Admin | final results |
| POST | `/admin/reward-rules` | Admin | create virtual reward rule |
| GET | `/users/me/rewards` | User | virtual badges/XP |
| GET | `/users/me/achievements` | User | achievements |

Ranks: stable deterministic sort by points descending, then published tie policy (explicitly decide equal ranks vs tie-break); snapshot leaderboard versions; Redis for speed, PostgreSQL as source of truth. Finalization requires completed match + reconciled final scorecard + no pending scoring job; transactional idempotent finalization and reward uniqueness `(contestId, entryId, rewardRuleId)`. Rewards are badges/XP/trophies only; cannot convert to cash. Tables: `leaderboard_entries`, `leaderboard_snapshots`, `contest_results`, `reward_rules`, `user_rewards`.

### Phase H — notifications, support, settings, reports

| Method | Path | Access | Implementation |
|---|---|---|---|
| GET | `/notifications` | User | paginated inbox |
| PATCH | `/notifications/:id/read` | User owner | mark read |
| POST | `/devices/fcm-token` | User | register/update device |
| DELETE | `/devices/fcm-token` | User | remove device |
| POST | `/admin/notifications` | Admin | queue announcement |
| POST | `/support/tickets` | User | create support ticket |
| GET | `/support/tickets` | User | own tickets |
| GET | `/support/tickets/:id` | User owner | ticket/thread |
| GET | `/admin/support/tickets` | Admin | list/filter tickets |
| POST | `/admin/support/tickets/:id/reply` | Admin | reply |
| PATCH | `/admin/support/tickets/:id` | Admin | change status |
| GET | `/faqs` | Public | published FAQs |
| GET | `/admin/reports/sync-health` | Admin | failures/staleness (addition) |
| GET | `/admin/reports/participation` | Admin | aggregate participation (addition) |

Use FCM server credentials only on backend, handle invalid tokens, opt-out, retries and notification dedup. Notification triggers: match start, playing XI, joined contest, result and reward. Support privacy and audit. Tables `notifications`, `device_tokens`, `notification_templates`, `support_tickets`, `support_messages`, `faqs`.

## 4. Background jobs and Socket.IO contract

Workers (BullMQ): `sync-series`, `sync-upcoming-matches`, `sync-match-squads`, `sync-playing-xi`, `lock-fantasy-teams`, `sync-live-scores`, `calculate-fantasy-points`, `update-leaderboards`, `reconcile-final-score`, `finalize-contests`, `distribute-virtual-rewards`, `send-notifications`. Set polling intervals **based on provider plan and match state**, not arbitrary hardcoded rapid polling. Jobs: deterministic IDs, retry/backoff, dead-letter/failed-job monitoring, distributed lock, graceful shutdown, safe resume. Never process duplicate score event twice. Enqueue rather than run long syncs in HTTP request; return 202 + job reference.

Socket rooms: `match:{matchId}`, `contest:{contestId}`, `user:{userId}`. Authenticate socket for protected rooms, validate ownership/membership, rate limit subscriptions. Events: `match:score-updated`, `match:status-changed`, `player:points-updated`, `contest:leaderboard-updated`, `contest:finalized`, `notification:new`. Event payloads include `id`, `version`, `occurredAt`, `matchId`/`contestId`, `lastUpdatedAt`, `data`; mobile reconnect must GET latest REST snapshot, not trust missed events. Never broadcast private phone numbers or tokens.

## 5. Swagger/OpenAPI annotation requirements

Every endpoint must include tags, summary, description, path/query params, `requestBody` (if applicable), `security` (BearerAuth for protected), response schemas for success and common errors, and examples. Use existing `swagger-jsdoc`/`swagger-ui-express` if present; otherwise integrate without restructuring. Define reusable components `ApiSuccess`, `ApiError`, `PaginationMeta`, `User`, `Match`, `MatchPlayer`, `FantasyTeam`, `Contest`, `ContestEntry`, `Scorecard`, `PlayerPoints`, `LeaderboardEntry`, `Notification`, `SupportTicket`, plus `bearerAuth` scheme. Avoid Swagger annotations that claim unimplemented endpoints.

**Annotation example — apply equivalent to all routes:**

```ts
/**
 * @openapi
 * /api/v1/fantasy-teams:
 *   post:
 *     tags: [Fantasy Teams]
 *     summary: Create a fantasy team
 *     description: Validates match eligibility, credits, role limits, captain and vice-captain, and lock time.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [matchId, playerIds, captainId, viceCaptainId]
 *             properties:
 *               matchId: { type: string }
 *               name: { type: string, example: Team 1 }
 *               playerIds:
 *                 type: array
 *                 minItems: 11
 *                 maxItems: 11
 *                 uniqueItems: true
 *                 items: { type: string }
 *               captainId: { type: string }
 *               viceCaptainId: { type: string }
 *     responses:
 *       '201':
 *         description: Fantasy team created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/FantasyTeamResponse'
 *       '401': { description: Unauthorized }
 *       '409': { description: Match locked or conflicting state }
 *       '422': { description: Team selection rule violation }
 */
```

The example is illustrative; align actual ID types and response component names to existing Prisma schema. Generate/validate OpenAPI JSON at build/test time, verify `$ref` resolution, and serve Swagger UI with working bearer authorization.

## 6. Critical domain edge cases and test plan

1. User OTP expired/wrong/resend abuse; blocked user cannot authenticate; refresh reuse revoked.
2. Unknown player, player from different match, repeated player, over-credit team, invalid WK/BAT/AR/BOWL distribution, invalid captain/VC, edit at lock boundary.
3. Two simultaneous joins for final contest slot: exactly one succeeds. Duplicate join request does not double-insert. Different user cannot edit another's team.
4. Match cancelled/postponed after contest publication; preserve audit, suspend entries and apply published noncash policy.
5. Provider temporarily offline: return last-known cached score with `stale: true`, timestamp, not fake live data.
6. Duplicate, delayed or corrected scorecard/event: final points are deterministic, no double count. A captain/VC multiplier applied exactly once.
7. Equal points: deterministic published tie policy; leaderboard rank stable across recomputation.
8. Finalize twice or worker retry: exactly one finalized result/reward assignment. Prevent finalization with pending score reconciliation.
9. Missing playing XI until toss: show `UNKNOWN` rather than invent status.
10. Socket reconnection, unauthorized room subscriptions, FCM expired tokens, DB/Redis outage, provider 429 and API timeout.

Tests: unit tests for validators, team selection and scoring engine; integration tests with test DB and mocked provider; concurrency tests for contest joins; worker idempotency tests; Swagger contract checks; end-to-end happy path: OTP → match → 11-player team → free contest → simulated live stats → scoring → leaderboard → finalize → virtual reward. Keep all test fixtures fake/synthetic.

## 7. Prisma migration approach

First inspect existing `prisma/schema.prisma` and migrations. Do not recreate already-present tables or change names silently. Compare against source spec's proposed table groups: authentication (6), cricket (9), fantasy teams (3), contests (4), scoring/leaderboards (6), rewards (2), notifications (3), admin (6), integrations (2), support (3): **44 proposed tables**. Implement only tables needed per phase; relationships, constraints and indices must be modeled. If schema differs, present migration plan before applying. For local dev use existing migration script; for production use reviewed `prisma migrate deploy`, never `migrate dev` on production. `prisma generate` updates client types; it does not create tables.

## 8. Recommended folder/module organization (adapt to existing structure)

```text
src/
  modules/
    auth/ users/ admin/ series/ cricket-teams/ players/ matches/
    cricket-provider/ fantasy-teams/ contests/ scoring/ live-scores/
    leaderboards/ results/ rewards/ notifications/ support/ reports/
  integrations/ cricket/ msg91/ firebase/ storage/
  jobs/ queues/ workers/ schedulers/
  sockets/
  middleware/ errors/ validators/ utils/
  config/ docs/
prisma/
  schema.prisma
  migrations/
tests/
```

Each module: route, controller, service, validation, repository (where useful), Swagger annotation, tests. Do not add unnecessary abstraction when existing architecture differs.

## 9. Delivery order and acceptance gates

- **A:** Inspect existing project; standardize errors/validation/Swagger; auth + profile working with mock OTP then MSG91. Verify API auth.
- **B:** Admin login/RBAC, user management, dashboard; permission tests.
- **C:** Provider interface + fake fixture adapter; series, teams, players, match import/publish, squad and credits; sync job tests.
- **D:** Team selection rules + fantasy CRUD; all validation tests pass.
- **E:** Free contest CRUD/join/entry limits; concurrency tests pass.
- **F:** Provider live sync + canonical stats + versioned fantasy scoring + correction tests.
- **G:** Redis leaderboard + Socket.IO + finalization + noncash rewards; idempotency tests.
- **H:** FCM, notifications, support, reporting, integration/end-to-end tests, deployment readiness.

**At the end of EACH phase, report:** implemented routes (method/path), created/changed files, migration name, env variables required (names only), Swagger tags and URL, tests run/results, sample cURL for key flows, remaining blockers, and next phase. Do not skip to the next phase if current acceptance tests fail.

## 10. First message to coding agent (copy/paste)

> Read this specification and inspect the existing repository before editing anything. My backend is already installed and configured: Node.js, TypeScript, Express, PostgreSQL, Prisma. Start with Phase A only. Reuse existing structure and package scripts. Add missing auth/user APIs with robust validation, JWT sessions, OTP provider abstraction, centralized error handling, and complete Swagger/OpenAPI annotations for every implemented endpoint. Use mock OTP in local tests and keep MSG91 integration behind environment configuration. Write unit/integration tests. Do not reset my database or overwrite existing code. After Phase A, give me the endpoint list, file changes, migration summary, Swagger URL, test results and any environment variables I need. Wait for approval before Phase B.

## 11. Decisions requiring product owner confirmation before later phases

- Exact cricket data provider, subscription tier, coverage, license, refresh limits and event identifiers.
- OTP service account/credentials and whether local fake OTP is allowed only in development.
- Match cutoff policy, max fantasy teams per user, whether entered teams can be edited pre-lock.
- Scoring rules for strike rate, economy, milestones, run-outs, ducks, no-ball/wide, super overs, abandoned matches; tie policy.
- Contest capacity/entry limits, virtual reward rules, data retention, account deletion, and notification cadence.

**Never invent these business decisions. Use configurable placeholders and document blockers.**
