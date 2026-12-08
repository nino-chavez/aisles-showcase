# aisles-console

The Aisles console: where an operator reviews a newly compiled layout table before it reaches shoppers, and later publishes, switches zones off and reads reports. It is a SvelteKit app on Cloudflare Workers (ADR-0010), and it imports its contracts and logic from `aisles-core`, which must sit beside this repo.

## Status

| Screen | State |
|---|---|
| Draft review (ADR-0014) | Built with local fixtures for review; publishing remains disabled |
| Preview & explain (ADR-0015) | Page view built on stored previews at `/stores/<clientId>/preview`; Side by side and Walkthrough not yet |
| Publish, rollback and switches | Not built; the logic exists in aisles-core |
| Reports (ADR-0017) | Built at `/stores/<clientId>/reports`: stored read reports (`public.read_reports`) through membership; cold-reviewed 2026-09-30 (`docs/evidence/screen-reviews/2026-09-30-reports.md`). Delivery, Cost and Trust have no data source yet |
| Sessions and trace (02, operator/JOB-1) | Built at `/stores/<clientId>/sessions`: recent sessions and a per-session trace for operators and principals, through `recent_sessions` and `session_trace` |
| Sign-in and tenancy | Built: emailed sign-in links, memberships with row-level security (04 §10) |

## Development

    npm install
    npm run dev

For local reports, apply the migrations (`npx supabase migration up --local`) and seed generated reports with `npx tsx scripts/seed-local-reports.mts --client <client-id> --user <auth-user-uuid>`; it refuses any non-local database.

`npm run check`, `npm test` and `npm run build` must pass. The rules for agents are in `AGENTS.md`. The remote is private on GitHub.

## Supabase sign-in

The deployed console needs these public Worker variables. They are placeholders in `wrangler.jsonc` so local fixture review continues without a Supabase project.

| Variable | Purpose |
|---|---|
| `PUBLIC_SUPABASE_URL` | Supabase project URL |
| `PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key |

Sign-in and store reads use the caller's session and these public values. The private refusal journal also needs the server-only secret described below. Do not put secret values in `wrangler.jsonc`, browser variables or repository files.

### Refusal audit setup

Authenticated requests refused before Core admission use the private Console journal selected in Kit ADR-0024. Same-store Activity exposes only its safe summary. Foreign-store and withdrawn-access events and session details remain private.

Before activating this feature in a hosted environment:

1. Obtain approval to apply `supabase/migrations/20261010193000_console_refusal_audit.sql` to the intended database. Confirm that browser roles cannot read the raw table or call its writer. Only the protected Activity function grants authenticated reads.
2. Reuse the intended project's server credential in 1Password. Provision it as the encrypted Worker secret binding `REFUSAL_AUDIT_SERVER_SECRET`, for the same project as `PUBLIC_SUPABASE_URL`. A Supabase secret key or legacy service-role key is required; the public publishable key cannot write the journal. Local development reads the same binding name from the process environment. Keep its value out of files and command output.
3. Verify a saved refusal, its response Event ID, safe same-store Activity and a private denied-access event against the hosted database. Decide retention and unauthenticated-request handling before production acceptance.

The server credential is privileged and remains inside the refusal writer. Normal controls, authentication and Activity reads retain the caller's authority. A missing binding or failed audit write leaves a definitive control refusal at `503 refusal_audit_unavailable`, without claiming a saved event. A failed or malformed authority check remains an availability error and creates no denial record. A missing Activity migration returns an unavailable state with no saved rows.

Hosted migration and secret provisioning have not been performed by the local repair. Its synthetic evidence is in the parent verification. Kit ADR-0024 retains the production, browser-clearing and human-acceptance holds.

### Signing in locally

`supabase/config.toml` runs a local stack (Docker) with the tenancy migration applied and sign-in emails caught by its local inbox:

    supabase start
    psql postgresql://postgres:postgres@127.0.0.1:54322/postgres \
      -c "insert into public.clients (id, name) values ('kibble-and-co', 'Kibble & Co.') on conflict do nothing;"

Put the local URL and publishable key from `supabase status` in a gitignored `.env.local`, run `npm run dev -- --port 5188`, and ask for a link at `/login` with any `.test` address. Open the link from the local inbox at `http://127.0.0.1:54324`, then give that user a membership:

    insert into public.memberships (user_id, client_id, role)
    select id, 'kibble-and-co', 'operator' from auth.users where email = '<the address>';

Local development reads the live bucket, key-value store and edge through your own Cloudflare login (`"remote": true` in `wrangler.jsonc`), so `/stores/kibble-and-co/preview` shows the stored tables. In-app browsers that block fully sandboxed frames show an empty page frame; Chrome shows it.

## Draft review fixtures

After starting the development server, open one of these local states:

| State | URL | What it shows |
|---|---|---|
| Changed | `http://localhost:5173/drafts/review?state=changed` | Draft 2 compared with draft 1, including the change list |
| First draft | `http://localhost:5173/drafts/review?state=first` | A draft with no live version to compare |
| Failure | `http://localhost:5173/drafts/review?state=failure` | A named compile failure with the raw detail closed |
| Dense | `http://localhost:5173/drafts/review?state=dense` | An eight-page synthetic client for density review |

`state` is a development harness only. The production source will read the newest draft and live version from the draft store.
