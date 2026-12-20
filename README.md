# Magic Ledger

Personal Disney tracker: every park, ride, restaurant, show, hotel and cruise ship,
with check-offs, 1–5 star ratings, "must do again" flags, visit dates and notes.

- **Frontend**: static files in `public/` (no build step). Catalog is `public/catalog.json`.
- **Backend**: Cloudflare Worker (`src/worker.js`) + D1 database (`magic-ledger`) for persistence.
- **Access**: every request (pages and API) must carry a valid Cloudflare Access JWT whose
  email equals `ALLOWED_EMAIL` (see `wrangler.jsonc`). With Access not configured the Worker
  returns 403 to everyone (fails closed).

## Local development
Create `.dev.vars` with `DEV_BYPASS=1` (see `.dev.vars.example`), then:

    npx wrangler d1 migrations apply magic-ledger --local
    npx wrangler dev

## Regenerating the catalog
Edit `scripts/extras.py`, then `python3 -I scripts/build_catalog.py`. Existing item ids never change,
so check marks are preserved.
