# Killchain

Room notes for TryHackMe. Every room keeps its target, difficulty, status and a
Markdown note body — screenshots paste straight into the note. Notes are private
to the signed-in account, and any room can be published to a GitHub repository as
a write-up.

The client is Vite + React 19, the API is Hono on a Cloudflare Worker, and data
lives in D1. Sign-in is `@freebuff/auth`.

## Features

- A room rail with search and difficulty/status filters; the 200 most recently
  updated rooms are listed.
- Markdown note body, capped at 60,000 characters, with a live preview.
- Paste a screenshot to attach it: it is resized in the browser and stored beside
  the room.
- Private by default — every query is scoped to the signed-in user's `sub`.
- **Publish to GitHub** commits the open room as a write-up: Markdown plus the
  screenshots it references, under `rooms/<slug>-<id6>/`.

## Run it locally

```sh
npm install
npm run dev        # Vite + the Worker + a local D1 database
npm run typecheck
npm run build
```

Open the URL Vite prints. With no auth configuration on a loopback origin the
Worker uses one clearly labelled local preview identity. That fallback never
applies on a hosted origin, or when the sign-in config is incomplete.

Tests use Miniflare against a real local D1 database, so they run on Bun:

```sh
bun test
```

## Publish a room to GitHub

The **Publish to GitHub** button asks once for a GitHub token with *Contents:
read and write* on the target repository. The token is stored in D1, keyed by the
signed-in user, is write-only over the API, and is never sent to the browser.
Each publish writes:

- `rooms/<slug>-<id6>/<slug>.md` — title, difficulty, status, target, room link
  and the note body.
- `rooms/<slug>-<id6>/images/<attachment-id>.<ext>` — every screenshot the note
  references, with the body rewritten to relative `./images/…` links.

Re-publishing updates the same paths through the Contents API. Failures are
reported with GitHub's own message.

## Deploy

`wrangler.jsonc` holds local config. `deploy.json` describes the built Worker
bundle and its static assets:

```sh
npm run build
```

The Worker expects `FREEBUFF_CLIENT_ID`, `FREEBUFF_ISSUER` and `APP_ORIGIN`, plus
a D1 database bound as `DB`. No other secret is needed.

## Layout

- `src/client/main.tsx` — the workspace: room rail and note canvas.
- `src/client/markdown.tsx` — the small renderer behind the note preview.
- `src/client/style.css` — colors, typography and layout.
- `src/worker/app.ts` — the private API and authorization.
- `src/worker/auth.ts` — sign-in and the local preview identity.
- `src/worker/db.ts` — the D1 schema (rooms, attachments, github_settings) and row
  mapping. Schema initialization is idempotent; append migrations as the app grows.
- `src/worker/github.ts` — the GitHub publish step.
- `src/shared/types.ts` — API types shared by browser and server.

All queries bind parameters. A room's attachments are only reachable through the
owner's room. Private responses are sent `no-store`.

## License

MIT
