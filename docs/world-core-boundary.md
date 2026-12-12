# World Core boundary

## Intended ownership

World Core is an independent local Node process. It owns GUS policy/chat,
provider credentials, worker launch/session supervision, and the Hive mutations
needed by those workers. Electron and the browser UI are clients. They can
close, reload, or be replaced without terminating Core-owned sessions. There
must be one writer for a given Hive profile; a client never becomes a second
writer to the same Hive or GUS state.

The first Gateway is loopback-only and authenticated. Queries and commands use
versioned HTTP contracts; live updates use sequenced, typed events over SSE.
Each Core process has a new `coreId`. A client applies only the next event in
sequence; duplicates are ignored, while gaps, stale cursors, or a changed
`coreId` require a fresh state snapshot. Provider output remains advisory:
worker creation still requires explicit user approval and server-side
revalidation of workspace, role, and provider.

The browser UI can reuse the current React, Pixi, and world projection layers.
Electron remains a temporary client until the web client has parity; neither
client owns Core lifecycle. This migration does not imply that Electron is
currently removed or that Electron caused the existing rendering limits.

## Credential and data boundary

The Linux Core stores the provider key in Secret Service via `secret-tool`;
the bearer token, runtime descriptor, and local Core state files have private
permissions. The Gateway never returns provider bytes. The authenticated
one-time migration endpoint accepts a key only over the local bearer-protected
channel, stores it in Secret Service, reads it back, then retains only provider
metadata. Electron has not yet been wired to invoke that endpoint, so the
existing Electron-side secret has not been migrated or deleted.

Core's profile root and workspace are fixed when its process starts and are
checked by its process manager before reuse. The same profile must not be
mutated by the still-running Electron HiveManager. Until Electron's Hive
ownership is handed off or serialized, launching Core against that profile
beside the old owner is unsafe.

## Implemented in this vertical

- A versioned, typed protocol, bounded sequenced event journal, and
  authenticated HTTP/SSE Gateway bound to loopback only.
- A standalone daemon composition that restores GUS state, publishes snapshots
  and stream deltas, accepts authenticated chat/proposal/configuration
  commands, and can close without stopping its persisted helper state.
- A Linux Secret Service adapter and explicit credential migration endpoint.
- A Core-owned worker supervisor which revalidates provider, role, and
  workspace before provisioning/spawning a PTY, emits bounded output, and
  archives the worker on exit.
- A detached process manager that launches the emitted Node daemon, waits for
  authenticated readiness, and reuses only a live process matching the active
  workspace/profile/world identity.
- An authenticated main-process Gateway client for snapshots, GUS commands, and
  validated SSE snapshots/events; it refuses non-loopback endpoints and event
  sequence gaps so a UI bridge can resnapshot instead of applying partial
  state.
- A build-time real-process smoke test: it starts the emitted daemon with
  regular Node (without an Electron window), verifies loopback health and an
  authenticated snapshot, then terminates it.
- A private per-profile writer lease. Electron takes it before Hive bootstrap;
  World Core takes the same lease before constructing/initializing its Hive
  writer. A competing live owner is rejected before Hive initialization, clean
  shutdown releases only the matching token, and a valid lease from a dead PID
  can be recovered under an atomic reaper guard. Malformed ownership metadata
  fails closed.

## Not yet integrated / demonstrated

The Electron main process still directly composes GUS, Hive, and worker launch;
it does not yet start/connect to this Core. The lease prevents concurrent
profile writers but is not a substitute for moving Electron's active Hive IPCs
to Core. The current UI does not consume the
Gateway, the one-time key migration has not been exercised against the
existing Electron credential store, and no user worker has yet been launched
by Core in a real Harness session. Do not run the daemon against an actively
Electron-owned Hive profile until single-writer handoff is implemented.

The entry can use `ELECTRON_RUN_AS_NODE=1` when launched by the desktop app so
native `node-pty` matches Electron's ABI. The `world-core:run` convenience
script runs under regular Node and is suitable for daemon/Gateway checks; native
worker launch from that mode may require a separately installed Node-ABI build
of `node-pty`.

Next safe milestone: route all Electron Hive mutations and lifecycle operations
through Core (not only worker launch), then make Electron main a Gateway
client, migrate the existing credential only after Core confirms read-back,
and add the real Harness witness that closes/reloads both UI renderers while
Core and one worker remain alive. Until that witness passes, process
independence is demonstrated for the standalone daemon smoke, not for the
integrated desktop application or real worker sessions.
