# 0019 — Verdict feedback stays in the cluster

Status: accepted, 2026-11-20.

## Context

Beta testers need a way to tell us whether a verdict was right. Orbital is self-hosted and promises
that no cluster data leaves the cluster except to the model provider the operator chose (ADR 0008).
A verdict holds names, logs and events from the cluster, so feedback that carries it is cluster data.

## Decision

- **Rate in the control room.** Every verdict detail has "Was this verdict right?" with three
  ratings (`useful`, `not-useful`, `wrong`) and an optional note of at most 2000 characters.
- **Stored by the orchestrator.** The server forwards a rating to the orchestrator's localhost
  listener (`/internal/feedback`), which appends it to `/data/feedback.jsonl` (mode 0600, at most
  5000 entries, oldest dropped). The server keeps `/data` read-only, as before. The newest rating per
  verdict wins.
- **Never sent anywhere.** There is no phone-home. `GET /api/feedback/export` downloads one JSON file
  with every rating and a short summary of each rated verdict; the tester reads it and sends it to us
  by hand.
- **A rating is a mutation.** `POST /api/feedback` goes through the same guard as Scan, so it needs
  the control-room login (`server.readAuth`). The one-command install turns that login on.

## Rejected alternatives

- **Send ratings to a hosted endpoint.** Simplest for us, but it breaks the in-cluster data promise
  and needs an egress rule in every install.
- **Append ratings to the evidence log.** The log records what Orbital concluded; mixing in human
  opinions would change its meaning and its hash chain for a beta-only feature.
- **A form outside the product (survey link).** Testers would have to copy verdict details by hand,
  and we would lose the link between the rating and the verdict.

## Consequences

- Feedback survives pod restarts with the existing `/data` volume and is lost with it.
- An install without `server.readAuth` can read but not save ratings; the UI says why.
