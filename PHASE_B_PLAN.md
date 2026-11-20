# Phase B approval request

**Status:** Proposed. Approval authorizes implementation of the admin API below. The Phase A reference is available at [Swagger UI](http://localhost:3000/api-docs/) and in [openapi.json](./openapi.json).

## Proposed routes

All paths below start with `/api/v1/admin`. Each module under `src/admin/` owns its routes, controllers, input validation and services.

| Module | Operations | Access and behavior |
| --- | --- | --- |
| auth | POST /auth/login, POST /auth/refresh | Verify hashed credentials with rate limits and temporary lockout. Rotate single-use admin refresh tokens and detect reuse. |
| auth | GET /auth/me, POST /auth/logout | Return admin identity and current permissions. Revoke the active session on logout. |
| roles | GET /roles, GET /permissions, POST /roles | Permission-gated reads. Only a super admin can create a role and assign known permissions. |
| accounts | POST /users, PATCH /users/:id | Super admins create or update **admin accounts** and roles. Protect the last active super admin and audit changes. |
| users | GET /users, GET /users/:id | Search and paginate **end users**, with permission-gated access to individual profiles. |
| users | PATCH /users/:id/status | Require user.block and a reason. Change status, revoke sessions when blocking, and record status history and audit in one transaction. |
| users | GET /users/:id/teams, GET /users/:id/contests | Paginated end-user participation. Team and contest records depend on Phases D and E. |
| dashboard | GET /dashboard, GET /dashboard/users, GET /dashboard/matches, GET /dashboard/contests | Permission-gated totals and UTC date filters. User metrics come from PostgreSQL. Match, contest and sync metrics depend on later phases. |

## Implementation order

1. Add a reviewed Prisma migration for admin accounts, sessions, refresh tokens, roles, permissions, role assignments and audit records. Preserve Phase A users and status history.
2. Provide an operator-run command to provision the first super admin. Read the initial credential securely. Keep admin token signing and audience separate from end-user authentication.
3. Implement authentication, permission checks and account management. Enforce permissions on every protected route and redact credential material from logs and responses.
4. Implement end-user management and dashboards. For unavailable data sources, propose an explicit availability field. A dashboard should distinguish missing data from a measured zero.
5. Publish the implemented routes in Swagger with request and response examples. Deliver a migration summary, environment variable names and test results.

## Acceptance and approval

- The TypeScript build, existing Phase A tests and OpenAPI validation pass.
- PostgreSQL integration tests cover admin login, lockout, token rotation, reuse, logout and rejection of end-user tokens on admin routes.
- Permission tests cover restricted reads, super-admin operations, escalation attempts and last-super-admin protection.
- Blocking revokes active user sessions and writes an attributable audit record. Dashboard filters and pagination have boundary tests.
- Review the guide's shared `/users` naming before implementation: GET addresses end users, while POST and account-level PATCH address admin accounts. Confirm that naming, operator-only bootstrap, and the availability convention when approving Phase B.
