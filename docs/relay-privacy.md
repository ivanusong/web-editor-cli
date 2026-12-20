# Relay privacy

What a `wedit relay` instance — including the official free trial at `https://relay.wedit.app` — can see, and what it does with it.

## What the relay can see

The relay terminates the tunnel. Everything that passes through it is readable by its operator:

- Document content (loads, saves, live updates) and any user attachments.
- HTTP headers, including the link's access key and any authentication headers.
- Request paths, query strings, and WebSocket messages.

The relay also serves the editor's static assets (`/<id>/assets/...`), so the operator controls the code that runs in your browser. There is currently no end-to-end encryption between the CLI and the browser; a relay is a trusted party, not a blind pipe.

## What the relay software does

Auditable in [`src/relay.rs`](../src/relay.rs):

- All state is in-memory. Content is never written to disk.
- The relay emits no logs.
- Each tunnel expires after `--ttl` (1 hour on the official instance). Restarting the relay invalidates every link.

Connection metadata (IP addresses, timestamps) may still appear in the reverse proxy deployed in front of the relay; that is a deployment concern, not part of the relay software.

## The official instance

`relay.wedit.app` is operated by the project maintainer as a free trial: no account, no content logging, no persistence, 1-hour links. The code is open source, but a running instance cannot prove its configuration — trusting the official relay means trusting its operator.

## For private files

- Self-host: `wedit relay --listen 127.0.0.1:4201 --token "$TOKEN"` behind your own HTTPS domain.
- Or skip relays entirely: localhost, SSH forwarding, or Tailscale.

The CLI prints a one-line notice whenever a share lands on the official relay, and `--json` includes it as `relay_notice` in the `ready` event.