# Mangao's Water Refilling Station API

Express API using PostgreSQL, bcrypt password hashes, JWT sessions in HTTP-only cookies, and bearer-token support for API clients.

## Setup

Requires Node.js 20+. PostgreSQL 14+ is optional; without a reachable database the API uses a persistent local JSON store at `backend/.data/mwrs-store.json`.

1. From this directory, install dependencies with `npm install`.
2. Copy `.env.example` to `.env` when using PostgreSQL; set `DATABASE_URL` and a cryptographically random `JWT_SECRET` of at least 32 characters. Both have development fallbacks, so these variables are optional for local use.
3. To use PostgreSQL, create an empty database and set `DATABASE_URL`; startup applies all pending migrations, including the persisted station open/closed setting, before accepting requests. You can also apply migrations manually with `npm run migrate`. If the database is absent or unreachable, startup selects the JSON store automatically.
4. Create the first administrator using `BOOTSTRAP_ADMIN_NAME`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PHONE`, and `BOOTSTRAP_ADMIN_PASSWORD` environment variables, then run `npm run admin:create`. The password must be at least 12 characters. The command refuses to create a second initial admin.
5. Configure SMTP variables in `.env` for Gmail ownership verification and password resets. In development without SMTP, OTPs are printed to the API process log. In production, SMTP must be configured.
6. Run `npm run dev`; the frontend is served from `http://localhost:3000` in non-production mode, and the API is under `/api`.

For deployment, use HTTPS and set `NODE_ENV=production`. The API serves the frontend files from the repository root on the same origin; a separate frontend may set `window.MWRS_API_BASE` before `auth.js` to its full API URL. Session cookies use `SameSite=Lax` and are marked `Secure` only when the request uses HTTPS (including HTTPS reverse proxies). Development CORS allows `localhost:5500` and `127.0.0.1:5500`; production origins should be configured with `CLIENT_ORIGINS`.

## API

Every response uses `{ "success": boolean, "message": string, "data": object | array | null, "errors": array | null }`. Send `credentials: "include"` for cookie sessions. Clients that cannot use cookies may pass `{ "transport": "bearer" }` to login/register and send `Authorization: Bearer <token>`.

Authentication and profile:

- `POST /api/auth/register` creates an unverified Gmail customer; `POST /api/auth/register/verify-code` verifies the six-digit OTP and starts the session; `POST /api/auth/register/resend-code` resends it.
- `POST /api/auth/login`, `/api/auth/logout`
- `POST /api/auth/forgot-password/send-code`, `/verify-code`, `/reset`
- `GET|PUT /api/profile`, `POST /api/profile/photo` (multipart field `photo`, JPEG/PNG/WebP, max 5 MB, saved under `backend/uploads`)
- `GET /api/ratings/summary` is public; `GET /api/notifications`, `PATCH /api/notifications/:id/read`, and `PATCH /api/notifications/read-all` require authentication.

Customer:

- `GET|POST /api/customer/orders`, `POST /api/customer/orders/:id/rate`
- `POST /api/orders/:id/report-damage` reports damage against the signed-in customer's own order; washer, rider, and admin roles may also report, with riders restricted to assigned deliveries.
- `GET|POST /api/customer/addresses`, `PUT /api/customer/addresses/:id`

Washer:

- `GET /api/washer/queue`, `GET /api/washer/tank`, `POST /api/washer/queue/:id/complete`
- `POST /api/washer/tank/refill`, `POST /api/washer/walkin-order`

Rider:

- `GET /api/rider/deliveries`, `PATCH /api/rider/deliveries/:id/status`

Admin:

- `GET /api/admin/overview`, `GET /api/admin/orders`, `POST /api/admin/pos/sale`
- `GET /api/admin/damage-reports`, `PATCH /api/admin/damage-reports/:id/status` lists reports and marks them Resolved or Written Off; optional `deductStock: true` deducts affected quantity when writing off.
- `GET /api/admin/ratings` lists submitted reviews; `PUT /api/admin/tank/threshold` configures the low-water percentage.
- `PATCH /api/admin/orders/:id/assign-rider`, `PATCH /api/admin/orders/:id/status`
- `GET|PUT /api/admin/inventory`, `GET /api/admin/borrowed-containers`, `PATCH /api/admin/borrowed-containers/:id/return`
- `GET|POST /api/admin/expenses`, `GET /api/admin/payroll`, `PUT /api/admin/payroll/config`
- `GET|POST /api/admin/users`, `PATCH /api/admin/users/:id/toggle-status`
- `POST /api/admin/lab-tests`

The database stores tank-level changes, POS sales, inventory changes, container borrowing, reviews, damage reports, verification codes, and notifications transactionally. Damage reports are attached to their order and recorded in report history; each submission notifies administrators. New home-delivery orders are assigned to the least-loaded active rider; an administrator can reassign them. Customer, washer, rider, and admin order views refresh against the API while open. The browser's role value in LocalStorage is only a display/navigation hint; every protected API operation independently checks the signed-in user and role in the active store.

Online, Admin POS, and Washer walk-in orders save a `container_mode` of `own` or `borrow`. Borrowed Washer walk-in containers are linked to the customer and Suki borrow log, deducted from container stock when ordered, and marked so stock is not deducted twice when refilling is completed. The admin overview reports paid or completed online and walk-in sales for today and the current Monday–Sunday week, including order and quantity counts.

In JSON fallback mode, user accounts, products, addresses, orders, damage reports, borrowed containers, tank state/logs, and supporting records are written to `backend/.data/mwrs-store.json`. Treat this file as local development data, back it up if needed, and do not use the built-in JWT key for deployment.