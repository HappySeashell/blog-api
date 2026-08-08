# Blog API

The shared backend for HappySeashell's blog. It currently serves the
Artitalk-compatible Momentide API and the Nikki wardrobe search/editor API.
It runs as a Vercel Node.js function against standard PostgreSQL; Supabase is
the current host, not part of the public API contract.

## Boundaries

- `momentide_*` stores talks and comments.
- `nikki_*` stores wardrobe entries, taxonomy and administrator audit history.
- `blog_admins` and `blog_sessions` provide shared administrator authentication.
- Existing `wl_*` Waline tables are never modified by this project's migrations.
- Browser clients never receive PostgreSQL credentials or server secrets.

All schema/data migrations are offline scripts run by the owner. No web setup
endpoint exists.

## Local development

1. Copy `.env.example` to the ignored `.env.local` and fill in the PostgreSQL
   Session Pooler values.
2. Run `pnpm check:db` to verify connectivity without printing credentials.
3. Review the generated Nikki payload and report in
   `D:\\Blog\\migration\\nikki\\artifacts`.
4. Run `pnpm migrate:nikki` to apply the idempotent migration and its checks.
5. Run `pnpm dev:local`; the API listens on `http://127.0.0.1:3000`.

`ALLOWED_ORIGINS` is an exact comma-separated allowlist. New installations use
`BLOG_IP_HASH_SECRET`; `MOMENTIDE_IP_HASH_SECRET` remains a temporary fallback
for an existing local configuration.

## Nikki endpoints

Public reads:

- `GET /api/nikki/items`
- `GET /api/nikki/items/random`
- `GET /api/nikki/items/:id`
- `GET /api/nikki/facets`

Administrator routes under `/api/admin/nikki/items` require the shared session
token as `Authorization: Bearer <token>` (the legacy `X-LC-Session` header is
also accepted for Momentide compatibility). Deletes are soft deletes and all
changes create audit revisions.

## License

MIT © HappySeashell.
