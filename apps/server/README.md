# server

Presence server for Gamla Stan: who is where, facing which way, doing what, and what they said.

## Run

    pnpm --filter server dev        # tsx watch, restarts on save
    pnpm --filter server start      # plain tsx
    pnpm --filter server test       # node:test, unit + one real-socket integration test
    pnpm --filter server typecheck

Listens on :4100. `GET /health` answers `{ ok, players, uptime }` with CORS `*`.

Accounts live in one SQLite file, opened with Node's built-in `node:sqlite` (no native
dependency; Node 22 prints an ExperimentalWarning that the scripts above silence). The file is
`DATA_DIR/gamlastan.sqlite`, WAL mode, migrated on start (`src/db.ts`).

## Env

| Variable         | Default                              | What it does                                                                                                                     |
| ---------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`           | `4100`                               | Listen port. Do not use 3100, 3200 or 4000 locally.                                                                              |
| `ORIGINS`        | unset: any                           | Comma list of allowed `Origin` headers, for socket upgrades and the `/auth` CORS header. Unset answers `*` — development only. |
| `DATA_DIR`       | `apps/server/data/` (`/data` in Docker) | Where `gamlastan.sqlite` lives. Gitignored.                                                                                      |
| `MAIL_TRANSPORT` | `log`, or `resend` when a key is set   | `log` prints magic links to the server log and (outside `NODE_ENV=production`, or always when set to `log`) returns them as `devLink` so the landing page can show them; `resend` posts real mail. |
| `RESEND_API_KEY` | —                                    | Required for `MAIL_TRANSPORT=resend` (https://resend.com).                                                                       |
| `MAIL_FROM`      | `Gamla Stan <no-reply@gamlastan.local>` | The sender for Resend; use a verified domain.                                                                                    |
| `CLIENT_ORIGIN`  | `http://localhost:3200`              | Where magic links point: `${CLIENT_ORIGIN}/?token=…`.                                                                            |

## Accounts

Guests play as before: a name and a look. An account keeps a name: no guest can wear a
registered name (they are numbered, "Anna 2"), and signing in names the player after the account
whatever the client sends in `join`.

- `POST /auth/magic` `{ email, name, look }` — validates, refuses a name owned by another account
  (409 `name-taken`), makes a one-shot link (15 min, the newest replaces the older for an address)
  and mails it. 3 per address and 20 per IP an hour (429 `rate`).
- `POST /auth/verify` `{ token }` — creates the account on first use (the name numbered if it was
  taken meanwhile), burns the link, returns `{ token, user }`: a 90-day session.
- `GET /auth/me` — `Authorization: Bearer <token>` → `{ user }` or 401.
- `POST /auth/signout` — drops the session.
- `POST /auth/profile` `{ look }` — remembers the look (the join does this too).

Bodies are JSON, capped at 4 KB; e-mails are masked in the log (`a***@b.se`) and tokens never
reach it — only their sha256 is stored. The client sends the session token in `join`
(`{ t: "join", name, look, token }`); `welcome` answers with the name the room uses and
`account: true`.

## Protocol

Types, limits and the `encode`/`decode` helpers live in `packages/protocol` (`@gamlastan/protocol`).
A socket must send `join` (optionally with a session `token`) within 5 s, then `state` (at most 30/s, moves faster than 12 m/s are
clamped), `chat` (1/s, 5/10 s) and `ping`. The server answers `welcome`, then broadcasts `joined`,
`left`, `chat` at once and a `snapshot` of every player 15 times a second. Rooms are a `Map`; there is
one, `gamla-stan`, with a cap of 50. Silent sockets are pinged every 10 s and dropped after 30 s.

## Bots

    pnpm --filter server bots -- --n 20 --url ws://localhost:4100

Twenty fake players wander Stortorget at walking speed, pause now and then, and chat once a minute.
