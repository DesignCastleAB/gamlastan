# server

Presence server for Gamla Stan: who is where, facing which way, doing what, and what they said.

## Run

    pnpm --filter server dev        # tsx watch, restarts on save
    pnpm --filter server start      # plain tsx
    pnpm --filter server test       # node:test, unit + one real-socket integration test
    pnpm --filter server typecheck

Listens on :4100. `GET /health` answers `{ ok, players, uptime }` with CORS `*`.

## Env

- `PORT` — listen port (default 4100). Do not use 3100, 3200 or 4000 locally.
- `ORIGINS` — comma list of allowed `Origin` headers; unset means any origin may connect.

## Protocol

Types, limits and the `encode`/`decode` helpers live in `packages/protocol` (`@gamlastan/protocol`).
A socket must send `join` within 5 s, then `state` (at most 30/s, moves faster than 12 m/s are
clamped), `chat` (1/s, 5/10 s) and `ping`. The server answers `welcome`, then broadcasts `joined`,
`left`, `chat` at once and a `snapshot` of every player 15 times a second. Rooms are a `Map`; there is
one, `gamla-stan`, with a cap of 50. Silent sockets are pinged every 10 s and dropped after 30 s.

## Bots

    pnpm --filter server bots -- --n 20 --url ws://localhost:4100

Twenty fake players wander Stortorget at walking speed, pause now and then, and chat once a minute.
