# Phase A API

For an offline copy or an API client import, open [openapi.json](./openapi.json). Regenerate it from the registered Express routes with `npm run docs:export`. The documentation endpoints can be browsed without database, Redis or SMS credentials. Executing operations in Swagger uses the normal API and its dependencies.

Start PostgreSQL and Redis, configure the variables listed in `.env.example`, install the locked dependencies with `npm ci`, and generate the client with `npm run prisma:generate`. Review the migration before deploying it to the intended database with `npx prisma migrate deploy`. Start Express with `npm run dev`.

Open [Swagger UI](http://localhost:3000/api-docs/) or download [the OpenAPI document](http://localhost:3000/api-docs.json). Use the Authentication, Users and Health tags. For authenticated calls, paste the access token into Swagger's **Authorize** dialog.

| Method | Path under /api/v1 | Result |
| --- | --- | --- |
| POST | /auth/send-otp, /auth/resend-otp | Deliver a six-digit code through the configured MSG91 SMS flow |
| POST | /auth/verify-otp | Exchange a code for a session |
| POST | /auth/refresh | Rotate a single-use refresh token |
| POST | /auth/logout, /auth/logout-all | Revoke one or all sessions |
| GET | /auth/me, /users/profile | Read the signed-in user's profile |
| PATCH | /users/profile | Update display name |
| POST, GET | /users/avatar | Upload a multipart image or retrieve your WebP avatar |
| GET | /users/stats, /users/match-history | Participation totals and paginated history |
| GET, PATCH | /users/settings | Read or update notification preferences |
| DELETE | /users/account | Request deletion and revoke access |

Root endpoints `GET /health` and `GET /ready` check process liveness and PostgreSQL/Redis readiness respectively. Participation is empty until subsequent phases introduce matches and entries. Deletion requests retain the record pending the product owner's retention policy.

## PowerShell example

Use an authorized test phone with its international prefix and a configured MSG91 template. The template must accept the code as VAR1. The mock SMS sender is injected by tests only.

```powershell
$api = 'http://localhost:3000/api/v1'
$phone = Read-Host 'Test phone with country code'
@{ phone = $phone } | ConvertTo-Json -Compress | curl.exe -s -H 'Content-Type: application/json' --data-binary '@-' "$api/auth/send-otp"
$code = Read-Host 'Code from SMS'
$login = @{ phone = $phone; code = $code } | ConvertTo-Json -Compress | curl.exe -s -H 'Content-Type: application/json' --data-binary '@-' "$api/auth/verify-otp" | ConvertFrom-Json
curl.exe -s -H "Authorization: Bearer $($login.data.accessToken)" "$api/users/profile"
```

## Schema and tests

`20261119000100_phase_a_identity` preserves existing email-based User rows and adds phone-based identity, avatar bytes, settings, sessions, hashed refresh tokens, expiring keyed OTP digests and account status history.

Run `npm run build` and `npm test`. Integration tests create a uniquely named temporary PostgreSQL schema, deploy the migrations, check for schema drift, exercise the API, and remove that test schema. Set `TEST_DATABASE_URL` to a database permitting schema creation. The fallback accepts only a local `DATABASE_URL`. Redis and SMS are injected in these tests.

Runtime variables: DATABASE_URL, REDIS_URL, JWT_SECRET, MSG91_AUTH_KEY, MSG91_TEMPLATE_ID. Optional: PORT, NODE_ENV, CORS_ORIGIN. Configure a random JWT secret of at least 32 bytes. Requests to versioned routes require an available Redis rate limiter. Configure trusted proxy handling for your actual deployment topology before relying on distinct client IPs behind a proxy.
