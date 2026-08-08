# momentide-server

An independently implemented, Artitalk-compatible backend for Momentide. It
runs as a Vercel Node.js function and uses standard PostgreSQL. Supabase is the
first hosted PostgreSQL provider, but it is not part of the public API.

This repository does **not** contain code from `HCLonely/ArtitalkServer`. It
implements the observable HTTP contract required by the MIT-licensed Artitalk
frontend.

## Security model

- Public clients can read published talks and approved comments.
- Talk writes and all mutations require a seven-day administrator session.
- Anonymous comments require Turnstile, an idempotency key and keyed-IP rate
  limiting. Raw IP addresses and raw email addresses are never stored.
- Setup requires `X-Momentide-Setup` and is permanently disabled after it is
  completed.
- Browser clients never receive PostgreSQL credentials or server secrets.

## Local setup

1. Copy `.env.example` to `.env.local` and replace every placeholder.
2. Run `pnpm install` and `pnpm dev` with Node.js 24.
3. Call `POST /api/setup/init`, `/api/setup/migrate`, `/api/setup/admin`, then
   `/api/setup/complete`, supplying `X-Momentide-Setup` on every request.
4. Keep the production setup token even after locking; the database lock is the
   authoritative, irreversible gate.

The migration payload is `{ "talks": [...], "comments": [...] }` and accepts
both LeanCloud JSON records and `{ objectId, createdAt, updatedAt, attributes }`
records. It is idempotent on the original `objectId`.

## Environment variables

See `.env.example`. Use the Supabase **Session Pooler** values for `PG_*` when
running on an IPv4 serverless platform. `ALLOWED_ORIGINS` is a comma-separated
exact allowlist, not a wildcard.

## License

MIT © HappySeashell.
