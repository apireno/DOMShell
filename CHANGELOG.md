# Changelog

Notable changes to DOMShell — the Chrome extension and the `@apireno/domshell` MCP server.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The two artifacts version independently.

## MCP server `2.0.12` — 2026-11-30

Server-only patch fixing `domshell-proxy`, the stdio bridge used by clients that launch DOMShell as a command (Claude Desktop, CLI-Anything's browser harness). The proxy never exited after its client closed stdin, which made clients that wait for the child process to exit hang. No change to the HTTP server, tools or wire format; no Chrome Web Store action.

### Fixed — MCP server (`2.0.12`)

- **`domshell-proxy` now exits when its client closes stdin.** The SDK's `StdioServerTransport` listens only for stdin `data` and `error`, never `end`, and once a session is initialized the proxy's HTTP client keeps a long-lived `GET /mcp` stream open, which keeps Node running. So after the client disconnected, the proxy stayed alive indefinitely. Clients that wait for the child to exit, such as the Python MCP SDK's `stdio_client`, hung on the teardown of every call. CLI-Anything's browser harness spawns a proxy per call, so in non-daemon mode its first call never returned. The proxy now watches stdin `end`/`close`, gives requests still in flight up to 30 s to be answered, closes the HTTP transport and exits. It does not terminate the server-side session (no `DELETE /mcp`), so lane lifetime is unchanged.
- **Mutual recursion when the proxy's transports close.** Each transport's `close()` fired the other's, so closing either side recursed until the stack overflowed. This was latent until now, because nothing ever closed the transports.

### Notes — MCP server (`2.0.12`)

- **Verified** against a live 2.0.11 server: the proxy exits within about a second of stdin closing, with in-flight calls still answered, and a client that keeps stdin open is not cut off. CLI-Anything's browser harness (HKUDS/CLI-Anything `main`) completes its wrapper calls in about 2 s with this proxy; with the 2.0.10 and 2.0.11 proxies its first call hangs.
- **Fully backward-compatible.** Clients that keep the proxy running for the whole session (Claude Desktop, CLI-Anything daemon mode) see no difference. `npx @apireno/domshell` users pick up the fix on their next run; container users don't need to rebuild, since the proxy runs on the client side.

## MCP server `2.0.11` — 2026-11-16 (security)

Server-only dependency patch. Upgrades `@modelcontextprotocol/sdk` past the upstream advisory [GHSA-f897-62hf-6gxq](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-f897-62hf-6gxq) (HTTP server transports did not limit JSON-RPC batch length), reported to us by **Boundary / OraXLabs** from a source-only review of the 2.0.10 container build. Also refreshes the lockfile's other transitive dependencies to their patched releases. **No DOMShell source changes** besides the version constant; no Chrome Web Store action.

### Security — MCP server (`2.0.11`)

- **`@modelcontextprotocol/sdk` `1.26.0` → `1.32.2`; minimum supported version raised from `^1.26.0` to `^1.32.0`.** In 2.0.10 the Streamable HTTP path (`POST /mcp`) passed an existing session's request body to `StreamableHTTPServerTransport.handleRequest` with no JSON-RPC batch-count limit, so a client holding a valid token and session id could submit an arbitrarily long batch (bounded only by `express.json()`'s 100 KB body limit) and tie up the server. SDK `1.30.1`+ rejects batches over 100 messages with `400`. Verified against both builds: a 150-message batch on an authenticated session is fully processed by 2.0.10 (`200`) and rejected by 2.0.11 (`400 — Batch must not exceed 100 messages`).

  The floor is `1.32.0` rather than the advisory's `1.30.1` because SDK releases up to `1.31.x` carry further advisories, notably [GHSA-46jr-4wx8-v453](https://github.com/advisories/GHSA-46jr-4wx8-v453) (a single in-limit HTTP request can exhaust memory during validation), the same availability class on the same endpoint. The others fixed by `1.32.0` ([GHSA-22jm-h49p-29qw](https://github.com/advisories/GHSA-22jm-h49p-29qw), [GHSA-rvq5-wwqv-78pq](https://github.com/advisories/GHSA-rvq5-wwqv-78pq), [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h), [GHSA-6prh-2h8m-c8cw](https://github.com/advisories/GHSA-6prh-2h8m-c8cw)) cover SDK features DOMShell does not use (experimental tasks, SDK bearer auth, OAuth client, client transports).

- **Lockfile refresh of transitive dependencies, all within existing semver ranges.** Two are reachable in DOMShell's runtime:
  - `body-parser` `1.20.4` → `1.20.9` ([GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828), DoS via trailing bytes after a compressed body). Reachable **before authentication**, because `express.json()` runs ahead of the `/mcp` token check.
  - `ws` `8.19.0` → `8.23.0` ([GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p), memory exhaustion from tiny fragments) on the extension WebSocket bridge, which validates the token only after the connection opens.

  Also updated, though not reachable from DOMShell's code paths: `express` `4.22.3` (with `qs` `6.16.2`, `proxy-addr` `2.0.8`, `path-to-regexp` `0.1.13`), plus the SDK's own `hono`, `@hono/node-server`, `express-rate-limit`, `ip-address`, `ajv` and `fast-uri`.

### Notes — MCP server (`2.0.11`)

- **Who was exposed:** only the Streamable HTTP listener, i.e. the optional container / ToolHive path (the Dockerfile's `npm ci` pins the committed lock) and any native install that resolved an SDK older than the fix. Every batch path sits behind DOMShell's bearer token, so exploitation required a token holder, who can already drive the browser. The stdio transport is outside the advisory. Container users should rebuild (`docker compose build && docker compose up -d`).
- **`npx @apireno/domshell` installs** resolve dependencies fresh at install time (the published package ships no lock), so they were already picking up the fixed SDK; 2.0.11 makes that the guaranteed minimum.
- **Fully backward-compatible.** No tool, parameter or wire-format change. CLI-Anything, kgspin drives and Claude Desktop work unchanged. The SDK's new 4 MiB body cap never triggers before DOMShell's own 100 KB limit.
- **Known remaining audit item:** `zod` 3.x ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)) is fixed only in zod 4, a major migration deferred to a later release. DOMShell's tool schemas contain no size-constrained arrays or records, the condition the advisory requires.
- Credit: Boundary / OraXLabs, source-review report against the pinned 2.0.10 checkout.

## MCP server `2.0.10` — 2026-08-14

Server-only patch, the MCP half of the window-targeting feature whose kernel support shipped in extension **1.3.5** (now live in the Chrome Web Store). Adds an optional `window_id` parameter to `domshell_execute` and documents the best practice. Forward-compat-safe: older extensions silently ignore the field.

### Added — MCP server (`2.0.10`)

- **`window_id` parameter on `domshell_execute`** (optional, numeric; only meaningful with `group_id="new"`). Pins the new lane's working tab to a specific Chrome window. Plumbs straight to the `msg.windowId` field the extension has honored since 1.3.5 (validated kernel-side: only `type:"normal"` windows can host a lane group; a bad/non-normal id returns a clear error). Threaded through `sendCommand` → the WS `EXECUTE` message, and consumed on the first line of a multi-line execute (same lifecycle as `initial_url`/`group_name`). Logged in the `EXECUTE received:` audit line.
- **`MCP_INSTRUCTIONS` best-practice section "CHOOSING THE WINDOW FOR A NEW LANE"** — enumerate windows from shared mode (`windows` / `ls --json ~/windows`, which now report each window's `type`), pick a `"normal"` one, pass its id as `window_id`; if there are no normal windows, surface a HITL error rather than minting blindly. Also flags the enumeration gotcha: when already attached to a lane, `windows` lists only that lane's tabs, so enumerate before minting.

### Notes — MCP server (`2.0.10`)

- **Fully backward-compatible.** `window_id` is additive and optional — every existing caller (CLI-Anything, kgspin drives, Claude Desktop) works unchanged. Extensions older than 1.3.5 silently ignore it (the tab lands in the current window, as before). No Chrome Web Store action — the kernel side already shipped in 1.3.5.
- **Why it exists:** without a window hint, a lane's tab is created in Chrome's *current* window, and if that's a non-normal window (popup/devtools/app), `chrome.tabs.group()` fails. `window_id` makes placement deterministic and also lets a drive put its lane in a dedicated window away from the operator's real tabs.

## Chrome extension `1.3.5` — 2026-07-27

Non-breaking, backward-compatible extension release adding **deliberate window placement for lane creation**. Motivated by the theorized (not-yet-observed) mint failure where a lane's working tab lands in a non-normal window (popup/devtools/app), making `chrome.tabs.group()` fail with "Grouping is only supported for normal browser windows." Rather than have the kernel guess a window, this gives the *caller* explicit control: enumerate windows, pick a normal one, pin the lane to it. Also a genuinely useful capability beyond the failure — a drive can place its lane in a dedicated window away from the operator's real tabs.

Shipped **extension-first, ahead of the matching MCP `window_id` parameter** (deliberate — the forward-compat lesson from the `initial_url`/`group_name` cycle: don't publish a server parameter before the kernel honors it). The kernel here honors an optional `windowId` on the WS `EXECUTE` message and an in-shell `group new --window <id>` today; the MCP `window_id` parameter + best-practice instructions ship only after this extension is CWS-approved.

### Added — Chrome extension (`1.3.5`)

- **Window listings now report each window's `type`** (`normal` | `popup` | `app` | `devtools`). The `windows` / `ls ~/windows` prose view tags each window `[normal]` or `[<type> — cannot host a lane group]`; `ls --json ~/windows` adds a `type` field per window. Without this, a caller had no way to tell which window is safe to create a lane in.
- **`group new --window <id>`** — pins the lane's working tab to a specific window. The kernel **validates the target is a normal window** and fails loud otherwise (`window <id> is a '<type>' window; a lane group can only be created in a normal window`), so a bad id is a legible error at mint time rather than an opaque group failure. Pairs with `--url` / group name in any order. Two correctness details found in testing and fixed: (1) `chrome.tabs.group()` without an explicit `createProperties.windowId` defaults the new group to the *current* window and **moves the tab there** — so the working tab was created in the target window and then yanked back to the focused one, silently defeating `--window`; the group is now pinned to the tab's own window. (2) `chrome.tabs.create` is now wrapped so a rejection (e.g. a window that can't accept a normal tab) surfaces as a legible error instead of leaving the command hung.
- **`createAgentLane` + the WS `EXECUTE` handler honor an optional numeric `windowId`** (forward-compat): when the MCP server's future `window_id` parameter starts sending `msg.windowId`, it plumbs straight through to `group new --window`. Callers that omit it get the current behavior verbatim (tab created in Chrome's current window) — **no regression**.

### Fixed — Chrome extension (`1.3.5`)

- **Side-panel welcome banner showed a stale hardcoded version** (`DOMShell v1.3.1`) on every release since 1.3.1 — the banner string was copy-pasted and never bumped, so it drifted from the real manifest version through 1.3.2/1.3.3/1.3.4. It now reads `chrome.runtime.getManifest().version` — the single source of truth (the manifest version is exactly what ships to the Chrome Web Store), so it can never go stale again. Also fixes a pre-existing off-by-one where the version line was one column short of the rest of the ASCII box; the line is now padded to the box interior for any version-string length.
- **Side-panel terminal: a pasted command with a trailing newline never ran.** The input handler only submitted on a lone `\r` keypress; a paste arrives as one chunk, and copying a line usually brings a trailing newline (`\n`/`\r\n`) — which the control-char filter didn't strip, so it landed in the line buffer and the command silently never executed (the user saw the cursor drop to a new line with nothing run). The handler now normalizes CR/LF/CRLF and treats each embedded newline in a paste as an Enter (submitting that line, keeping any remainder on the current line), so pasted commands — single or multi-line — run as expected. Typed input is unchanged. Note this only affected humans using the side-panel terminal; MCP agents send commands as JSON over the WS bridge, never through this input.

### Notes — Chrome extension (`1.3.5`)

- **Fully backward-compatible.** Every existing caller (CLI-Anything, kgspin drives, Claude Desktop) is unaffected — the new flag/field are additive and optional. `group_id:"new"` with no window hint behaves exactly as 1.3.4.
- **The matching MCP work is intentionally deferred** to a post-approval release: an optional `window_id` parameter on `domshell_execute` plus `MCP_INSTRUCTIONS` best-practice (before minting: `windows` → pick a `type:"normal"` window → pass `window_id`; if there are no normal windows, surface a HITL "open a normal window" error).
- Bundle candidates for this same CWS submission (deferred kernel items): [#47](https://github.com/apireno/DOMShell/issues/47), [#48](https://github.com/apireno/DOMShell/issues/48), [#49](https://github.com/apireno/DOMShell/issues/49), [#51](https://github.com/apireno/DOMShell/issues/51) — worth folding in so the review cycle carries more than one change.

## MCP server `2.0.9` — 2026-07-26 (diagnostics)

Server-only patch responding to the kgspin QA-UX incident report `domshell-incident-lane-mint-null-20260726.md` — `group_id:"new"` mints returning `laneId=null` while reads stayed healthy, with **no cause surfaced to the caller** and a **3-day audit-log gap** over the incident window. This patch makes the *next* failure diagnosable; it does not itself change mint behavior. No Chrome Web Store submission (extension 1.3.4 unchanged); no integrator wire changes.

### Fixed — MCP server (`2.0.9`)

- **The mint-fail gate now forwards the extension's actual reason** ([`mcp-server/index.ts`](https://github.com/apireno/DOMShell/blob/main/mcp-server/index.ts)). Since extension 1.3.4, `createAgentLane` surfaces the real Chrome error (e.g. `group new: failed to create group: Grouping is only supported for normal browser windows`) into the RESULT payload — but the 2.0.7-era response-validation gate discarded that string and returned only a generic `got laneId=null`. The actionable cause was thrown away one layer *above* the fix that produced it. The gate now includes `Extension reason: <...>` in the caller-facing error and records the full reason in the `MINT-FAIL:` audit line. (kgspin defect assertion (a).)
- **Audit log path is now resolved to an absolute path at startup** ([`mcp-server/index.ts:75`](https://github.com/apireno/DOMShell/blob/main/mcp-server/index.ts#L75)). Previously a bare relative `audit.log`, so a process restarted into a different cwd could silently write to a different file than operators inspect at `/app/audit.log` — the mechanism behind the 3-day coverage hole. Resolving once against the startup cwd pins the destination.
- **Audit write failures are now surfaced to stderr** (once on failure, once on recovery) instead of being swallowed silently. A silent stop in audit logging becomes a visible `WARNING: audit log write failed …` line in the container stdout, so the log going dark can't hide during the next incident. (kgspin defect assertion (c.3).)
- **Error-ish results are no longer truncated to 80 chars in the audit log.** The flat 80-char `RESULT:` cap ate mint-failure reasons down to `Groupi...`, losing the exact Chrome grouping error. Results that look like errors (ANSI-red, `Error:`-prefixed, or containing `failed to create group`) now get a 1000-char cap; normal results keep the compact 80-char summary. (kgspin defect assertion (a), audit-side.)

### Hardening — MCP server (`2.0.9`)

These close the design gaps that let a stale native server squat undetected for days alongside the intended container (kgspin 2026-07 RCA — the "two servers on one machine" collision, root-caused to native-server-spawn instructions in integrator standup scripts + a host-scoped singleton guard + an identity-blind proxy).

- **Interface-agnostic singleton guard** ([`mcp-server/index.ts`](https://github.com/apireno/DOMShell/blob/main/mcp-server/index.ts)). The existing `EADDRINUSE` exit only catches a *same-host-scope* collision, so a native server on `127.0.0.1:9876` and a container on `0.0.0.0:9876` (bound inside its own netns, mapped by Docker as IPv6 `*:9876`) coexisted silently — the extension attached to one, the other became an invisible squatter that proxies relayed to. On startup the server now probes **both** `127.0.0.1` and `::1` on its WS port with a deliberately-invalid token; a DOMShell bridge answers by completing the upgrade then closing with code `4001`, so any existing bridge is detected across the IPv4/IPv6 + host-mapping boundary. If one is found the server **refuses to start** with an explicit message (`--allow-duplicate` overrides for a deliberate multi-bridge rig). The guard is asymmetric by nature: a native server *can* see a running container (host port-mapping is reachable from the host netns) — the common "container running, then an agent spawns a native" failure mode — but a container cannot see a host-native from inside its netns.
- **Proxy logs the server identity it reached.** `domshell-proxy` previously relayed blindly to whatever squatted its `--port`. It now does a one-shot `initialize` on startup and logs `relaying to DOMShell v<version> at <origin>` to stderr, so a version/endpoint mismatch is visible instead of silent. Best-effort; a probe failure never blocks the relay.
- **`initialize` serverInfo now reports the real version.** It was a stale hardcoded `"1.0.0"`, useless for identifying which DOMShell instance a client reached; it now reports `MCP_SERVER_VERSION`, which is what makes the proxy identity log (and any client-side version assertion) meaningful.

### Notes — MCP server (`2.0.9`)

- **Diagnostic patch, not a behavior fix.** The underlying grouping failure (extension-side `chrome.tabs.group()` rejecting because the lane's working tab lands in a non-normal window, and/or a stale service-worker state after a bridge-process recreation) is **not** addressed here. This patch ensures the next reproduction captures the real Chrome error string — which the audit gap was previously eating — so the correct extension fix can be confirmed before spending a CWS cycle.
- **No integrator impact.** `domshell_execute` wire schema unchanged. The mint-fail message still starts with `Error:` (HKUDS/CLI-Anything's `_is_error` detects it identically — it gates on the error/not-error verdict, never on the message body). CLI-Anything doesn't call `domshell_about`. Kgspin drives run `--allow-write`. Nothing downstream changes.
- **Immediate operator recovery** for the live `laneId=null` state remains a **Chrome extension reload** (`chrome://extensions` → reload, or side-panel reconnect) — no tool call can force it remotely. The frozen `extension_connected_at` is a symptom of the extension never re-handshaking after its single post-restart reconnect, not a dead socket (reads round-trip fine, which a half-open socket could not do).

## MCP server `2.0.8` — 2026-07-08 (security)

Server-only patch closing a read/write tier boundary bypass reported privately on 2026-07-08 by **Ugur Ozer, AI Risk Management** (`info@airiskmanagement.ca` · <https://airiskmanagement.ca>) under finding id `DOMSHELL-EVAL-READ-TIER-BYPASS-001`. Coordinated advisory: [GHSA-vg83-hcp4-5qcc](https://github.com/apireno/DOMShell/security/advisories/GHSA-vg83-hcp4-5qcc) (CVE assignment pending — GitHub processes CVEs asynchronously; advisory page updates when assigned).

### Security — MCP server (`2.0.8`)

- **`domshell_eval` moved from read tier to write tier** ([`mcp-server/index.ts:113`](https://github.com/apireno/DOMShell/blob/main/mcp-server/index.ts#L113)). Prior versions treated `eval` as read-only in `WRITE_COMMANDS`, allowing it without `--allow-write`. However, `eval` and `js` both dispatch to the same handler ([`src/background/index.ts:1849-1854`](https://github.com/apireno/DOMShell/blob/main/src/background/index.ts#L1849-L1854)) → `handleJs` → `cdp.evaluateJs` → CDP `Runtime.evaluate` with `expression: code, returnByValue: true, awaitPromise: true` and **no `throwOnSideEffect` gate** ([`src/background/cdp_client.ts:660-667`](https://github.com/apireno/DOMShell/blob/main/src/background/cdp_client.ts#L660-L667)). Any JavaScript expression could therefore mutate DOM/window/global state through `domshell_eval` without `--allow-write` — an authorization boundary bypass (CWE-863 class), aggravated by the fact that the tool description explicitly promised "(read-only) ... always available in read-only mode." No new capability was exposed (the same write access was available via `domshell_js` with `--allow-write`), but the tier misclassification meant MCP hosts, tier flags, and audit logs misrepresented the capability being granted.

  The fix moves `eval` into `WRITE_COMMANDS` alongside `js`. The extension code path is unchanged — the tier gate lives entirely in the MCP server, so no Chrome Web Store submission is required. Every downstream check (`isCommandAllowed`, `getCommandTier`, tier annotations, deny messages, audit lines) picks up the new classification automatically.

- **`domshell_eval` MCP annotation changed from `ANNO_READ` to `ANNO_WRITE`** ([`mcp-server/index.ts:887`](https://github.com/apireno/DOMShell/blob/main/mcp-server/index.ts#L887)). MCP hosts (Claude Desktop, Cursor, etc.) render context-aware approval UI based on this annotation. The prior `readOnlyHint: true` misrepresented the capability to hosts and users alike.

- **Documentation aligned with actual capability.** The tool description, `MCP_INSTRUCTIONS`, and the WHEN-TO-USE / IMPORTANT-TIPS sections all previously advertised `eval` as read-only. Every occurrence updated to reflect the true tier and to point read-only DOM inspection needs at `domshell_cat` / `domshell_text` / `domshell_find` instead.

### Notes — MCP server (`2.0.8`)

- **CLI-Anything (HKUDS/CLI-Anything) is unaffected.** Grepped `domshell_backend.py` for `eval` / `js` command usage — zero hits. Their harness uses `ls`, `cd`, `grep`, `click`, `type`, `focus`, `open`, `back`, `forward`, `close`, `refresh` and has never invoked JavaScript-tier commands.
- **Chrome extension is unaffected.** The tier gate lives entirely in the MCP server; the extension processes commands as raw strings and doesn't check tiers. Extension 1.3.4 (2026-07-01 CHANGELOG entry below) remains the latest CWS build.
- **Kgspin QA-UX drives run `--allow-write` for action gates**, so no observed impact. Any drive that previously relied on read-tier `eval` for JS extraction without `--allow-write` will now receive `Error: 'eval' requires --allow-write` — which is the correct behavior; that call was previously being permitted in violation of the documented tier contract.
- **Direct Claude Desktop / Cursor sessions using granular mode** (`--granular`) that called `domshell_eval` without `--allow-write` will get denied. Same story — the fix aligns behavior with the documented contract.
- **SECURITY.md added** (this release) with the disclosure ladder — GitHub Private Vulnerability Reporting first, then npm-published maintainer email. GitHub PVR enabled on the repo so future reporters have a first-class channel instead of guessing at contact addresses.
- Credit: Ugur Ozer (AI Risk Management, `info@airiskmanagement.ca`) — source-review-first responsible disclosure, correct disclosure ladder despite the missing SECURITY.md at time of report.

## Chrome extension `1.3.4` — 2026-07-01

Small hardening patch, paired with MCP server 2.0.7's response-validation gate. Companion release: extension surfaces the actual `chrome.tabs` failure reason on a failed lane mint so that when the server-side gate fires (`MINT-FAIL: laneId=null`), the drive gets an actionable string instead of just "no lane id."

### Changed — Chrome extension (`1.3.4`)

- **`createAgentLane` now returns the ANSI-stripped error string from `groupNew`** on failure ([`src/background/index.ts:198`](https://github.com/apireno/DOMShell/blob/main/src/background/index.ts#L198)). Previously the return value was discarded (`await groupNew(args);` at old line 208), so when `chrome.tabs.create` returned a tab without an id, or `chrome.tabs.group` threw a `Tabs cannot be edited right now` / `Grouping is not editable` / similar, the error message was thrown away and `sessionGroupId` just stayed null. The WS `RESULT` then carried `laneId: null` with no diagnostic — the MCP server's 2.0.7 gate could only report "no lane id" without knowing why. Now `createAgentLane`'s return type is `Promise<string | null>`: null on success, the error string on failure.
- **EXECUTE handler at `src/background/index.ts:605` surfaces the mint error via the WS `RESULT`** when `msg.groupId === "new"` and `createAgentLane` returns a non-null string. Reply format: `Error: lane mint failed at extension — <actual chrome.tabs error>`. The MCP server's `MINT-FAIL:` audit line and the drive-facing error both carry the upstream reason.

### Notes — Chrome extension (`1.3.4`)

- **Paired with MCP server 2.0.7's response-validation gate.** The two changes work together: server-side, 2.0.7 refuses to forward the extension's payload when `laneId=null` on a `group_id="new"` call. Extension-side, 1.3.4 makes that null case carry a specific reason. Neither is useful in isolation — both together turn a silent-shared-fallback hazard into a fail-closed error with a diagnostic.
- **Triggering context**: the kgspin QA-UX bug report `docs/handovers/DOMSHELL-BUG-lane-isolation-intermittent-20260630.md`. Root cause turned out to be environmental (stale orphan proxy processes + concurrent DOMShell consumer creating WS-holder contention), not a DOMShell code bug — post-cleanup and 1.3.4-bridged, mints landed cleanly against the same drive shape that had been failing. 1.3.4 stands as defense-in-depth: if the same contention pattern recurs anywhere, the specific Chrome API failure is now visible in the reply text, not hidden.
- Zero wire-schema changes. HKUDS/CLI-Anything, kgspin drives, Claude Desktop, Cursor callers all continue to work with their current `domshell_execute` calls. The change is only visible when a mint actually fails.

## MCP server `2.0.7` — 2026-06-30

Server-only patch. Three protections in response to the kgspin QA-UX bug report `docs/handovers/DOMSHELL-BUG-lane-isolation-intermittent-20260630.md` — intermittent `group_id:"new"` calls landing on the operator's real browser tabs (Gmail / banking) instead of a fresh isolated lane. All three fixes ship server-side so no Chrome Web Store re-review is needed and no integrator has to change wire calls. Extension 1.3.3 unchanged.

### Added — MCP server (`2.0.7`)

- **New `domshell_about` MCP tool.** Read tool. Returns JSON with `mcp_server_version`, `extension_bridged`, `extension_version` (from the HELLO handshake, live — not from a log line that may be stale), `extension_grouping`, `extension_connected_at`, and the bind ports. Drives can call this at startup to pin-verify who they're actually talking to, and again on any surprising failure to disambiguate stale-log / wrong-extension issues from real bugs. Directly answers ask #3 in the kgspin memo.
- **Response-validation gate on `group_id:"new"` calls.** When a drive requests `group_id="new"` and the extension's `RESULT` doesn't carry a numeric lane id, the server now refuses to return the extension's payload. Instead it surfaces:

  > `Error: lane mint failed — group_id="new" was requested but the extension returned no numeric lane id (got laneId=...). The command was NOT run in a fresh isolated lane. Refusing to return the extension's payload because it may reflect the operator's real browser state (active tab), not an isolated tab group.`

  This is the DOMShell #53 hazard: a failed extension-side mint would silently degrade to `swapToSession(mcpSid)` in the kernel, which cursors on the last known session tab — for a stale MCP session that can mean the operator's active Gmail/banking tab. The gate fail-closes: an actionable error goes back to the drive, no operator-real-browser payload is exposed. Answers ask #1 in the kgspin memo. Well-behaved drives (existing `group_id="new"` calls that succeed extension-side) are unaffected — the gate only fires on failure.

### Changed — MCP server (`2.0.7`)

- **Every `domshell_execute` call now audit-logs the received `group_id` / `initial_url` / `group_name` values verbatim** (plus a truncated command preview) to the audit log. This is the diagnostic that pins down wire-truth in intermittent bugs: the server-side `[DEPRECATION] group_id omitted` reply footer fires only when `group_id === undefined` at the tool handler, so if a drive claims to pass `"new"` and the deprecation fires, the audit line proves whether the field reached the server or was dropped client-side. Turns "sometimes it doesn't work" reports into a reproducible wire trace.
- **HELLO handshake state now cached** for `domshell_about` and audit-logged as a distinct `HELLO: extension v… grouping=…` line (in addition to the existing stdout log). Cleared on WS close/error so `domshell_about` always reports live state, never a stale value from a previous holder.

### Notes — MCP server (`2.0.7`)

- **No Chrome Web Store submission.** All three protections live in the MCP server. Extension 1.3.3 shipped 2026-06-20 remains the latest CWS build.
- **No integrator wire changes.** `domshell_execute` schema is unchanged. `domshell_about` is a new tool but no drive is required to call it — it's a diagnostic surface, not part of any existing flow. HKUDS/CLI-Anything, kgspin QA-UX drives, and Claude Desktop / Cursor callers all continue to work with their current MCP tool calls.
- **Root-cause investigation still open.** The response-validation gate catches the operator-Gmail-exposure hazard regardless of root cause. The audit log lets us determine whether the kgspin bug is (a) the drive intermittently dropping `group_id` before it reaches the wire, (b) multiple concurrent MCP sessions each starting with no lane state, or (c) an extension-side race in `createAgentLane`. Reply to kgspin with the diagnostic path in a separate handover.
- The `v1.3.1 red herring` in the kgspin report — a stale line from `~/Library/Application Support/toolhive/logs/domshell-mcp-server.log` dated 2026-06-18/19 — is exactly what `domshell_about` prevents future integrators from hitting: it reads live handshake state, not the log file. If a real `v1.3.1` extension is currently bridged, `extension_version` says so; if the log line is stale, it says `1.3.3`.

## Chrome extension `1.3.3` — 2026-06-20

Hotfix for a #52-implementation race in `1.3.2` discovered after the `1.3.2` CWS submission was already pending review. **`1.3.3` is functionally identical to `1.3.2` plus one fix** — same #52 + #53 scope, same QA-UX integrator motivation, same forward-compat story. Bumped to `1.3.3` rather than re-submitting `1.3.2` because the Chrome Web Store doesn't allow modifying a pending-review submission.

### Fixed — Chrome extension (`1.3.3`)

- **`groupNew` with `--url` (or MCP `initial_url`) now attaches CDP before returning**, so the agent's first command after lane creation runs against a fully-prepared tab instead of failing with `Error: Tab context lost. Navigate to a tab with 'cd tabs/<id>'`. Mirrors `enterTab`'s attach-before-commit pattern at line 2857. The 1.3.2 implementation set `state.path = ["tabs", <id>]` but never called `cdpSwitchToTab`, so `ensureInsideTab()` threw on `nodeMap.size === 0` for any command issued in the same MCP call as a successful `initial_url` lane creation. Caught by the QA-UX integrator running the canonical `domshell_execute({command:"ls", group_id:"new", group_name:"...", initial_url:"..."})` shape against the unpacked 1.3.2 build.

### Notes — Chrome extension (`1.3.3`)

- If `1.3.2` ships to existing users before `1.3.3` is approved (typical CWS review wait is 3-7 days per submission), the race manifests as `Tab context lost` on the FIRST command in any drive that uses `initial_url`. Workaround for the gap window: after the lane-creation reply lands, issue `cd tabs/<the-tab-id-from-state.path>` before any read. The QA-UX integrator's drive already has async-state retry logic that handles this naturally. Direct Claude Desktop / Cursor sessions using `initial_url` will see the error and need to retry.
- `1.3.3` includes all `1.3.2` changes verbatim: `#53` (no eager SESSION_START lane) and `#52` (`--url` + `groupName` plumb-through). The only delta is the `cdpSwitchToTab` call in `groupNew`'s `--url` path.

## Chrome extension `1.3.2` — 2026-06-20

Two paired kernel fixes that fulfill commitments made by the MCP server's forward-compat parameter ships across 2.0.4–2.0.6, and answer the QA-UX integrator memo about orphan `agent` Chrome tab groups. No new permissions; Chrome Web Store re-review is code-only.

### Changed — Chrome extension (`1.3.2`)

- **The connection-default lane is no longer auto-created on every MCP `SESSION_START`** ([#53](https://github.com/apireno/DOMShell/issues/53)). Previously every MCP connection eagerly minted a Chrome tab group titled `🐚 agent` containing one `about:blank` placeholder, which accumulated as orphan groups across connection cycles and was unattributable to its client. Now isolation happens ONLY when the agent explicitly requests it via `group_id="new"`. **Semantic shift:** `group_id="shared"` and omitted-`group_id` now mean true shared mode (operates on the user's actual browser tabs) instead of "the connection's default isolated lane." This shift was telegraphed by MCP server 2.0.2's deprecation cycle and explicitly called out in 2.0.6's `[DEPRECATION]` reply text. Integrators that always pass explicit `group_id` (e.g. HKUDS/CLI-Anything's harness) are unaffected; integrators using `"shared"` or omitted should migrate to `group_id="new"` for any drive that needs isolation.

### Added — Chrome extension (`1.3.2`)

- **`groupNew` now honors `--url <url>` for the working tab + `groupName` for the title** ([#52](https://github.com/apireno/DOMShell/issues/52)). Paired with MCP server 2.0.4's `initial_url` parameter and 2.0.5's `group_name` parameter — both have been forward-compat-silently-ignored by 1.3.1 since their releases. As of 1.3.2 they actually do what their published descriptions promise:
  - `domshell_execute({command: "...", group_id: "new", initial_url: "https://example.com/article", group_name: "qa-ux-shopkit-sprint12"})` creates a Chrome tab group titled `🐚 qa-ux-shopkit-sprint12` with the article URL loaded directly — no `about:blank` placeholder, no extra `open <url>` round-trip, cursor automatically inside the loaded tab.
  - The in-shell `group new --url <url> <name>` syntax also works for terminal users (e.g. `group new --url https://example.com sprint12`).
- `groupNew` + `createAgentLane` signature changes are additive — callers that don't pass the new params keep the existing behavior verbatim.

### Notes — Chrome extension (`1.3.2`)

- This release closes the forward-compat debt that accumulated across MCP server 2.0.4 / 2.0.5 / 2.0.6. Eager-adopter integrators that have been passing `initial_url` / `group_name` against the published schema now get the optimized behavior automatically.
- **HKUDS/CLI-Anything** is unaffected by either #53 or #52. Their `_call_execute` always sets an explicit `group_id` (`"new"` or captured numeric id) and never uses `"shared"` or omitted. No coordinated release required.
- The QA-UX integrator memo's asks 1 (name from `clientInfo.name`), 2 (reap on disconnect), 3 (auto-close never-navigated), 4 (lane metadata + `group gc`), 5 (lazy creation) are all subsumed by this release: there's no connection-default lane to name, reap, idle-close, list, or lazy-create. Their inline `group close <id>` cleanup remains the right pattern for the explicit lanes they do mint.
- Four kernel-side issues queued for a future bundled extension release ([#47](https://github.com/apireno/DOMShell/issues/47), [#48](https://github.com/apireno/DOMShell/issues/48), [#49](https://github.com/apireno/DOMShell/issues/49), [#51](https://github.com/apireno/DOMShell/issues/51)) are deliberately deferred. Each has a viable workaround and none reflect a felt user pain. They ship when one of them becomes a real friction point, not on a speculative-bundle schedule.

## MCP server `2.0.6` — 2026-06-19

Server-only patch. Documentation + deprecation-message tightening that telegraphs an upcoming semantic shift in DOMShell extension `1.3.2` / DOMShell `3.0.0`. **No behavioral change in 2.0.6** — same wire format, same lane mechanics, same auth model as 2.0.5. The messaging update is forward-compat advance notice so integrators have time to audit before the kernel-side change ships.

### Changed — MCP server (`2.0.6`)

- **`[DEPRECATION] group_id omitted` reply message now warns about the upcoming `"shared"` semantic shift**, not just the upcoming hard-error on omitted. Old text only said "future major release will require an explicit group_id"; new text additionally says:

  > In DOMShell 3.0.0 / extension 1.3.2 (1) omitting `group_id` will be a hard error, and (2) the `"shared"` / omitted-`group_id` semantic will shift to mean "no isolation — operates on the user's actual browser, not a private tab group."

  This is the integrator-facing version of an architecture decision documented as [DOMShell #53](https://github.com/apireno/DOMShell/issues/53): the per-connection isolated lane that's currently created eagerly on every MCP `initialize` (titled `🐚 agent`, with an `about:blank` placeholder) will be removed. Going forward, isolation will happen ONLY when the agent explicitly asks for it via `group_id="new"`. The connection-default lane stops existing.

- **`MCP_INSTRUCTIONS` LANES section rewritten** to recommend `group_id="new"` as the default pattern for any drive that interacts with the page, and to spell out the upcoming `"shared"` semantic clearly. New explicit guidance:

  > If you only ever interact with the page, the rule is: pass `group_id="new"` on the first call, capture the returned `[lane: <id>]` marker, pass that id on every later call. Don't use `"shared"` unless you have a specific reason to operate on the user's real browser.

### Notes — MCP server (`2.0.6`)

- **No code change is required for any current integrator** in 2.0.6. The behavior change lands when extension `1.3.2` ships ([DOMShell #53](https://github.com/apireno/DOMShell/issues/53)). CLI-Anything (HKUDS/CLI-Anything PR #308) is unaffected by either release — their `_call_execute` always sets an explicit `group_id` (`"new"` or a captured numeric id) and never uses `"shared"` or omitted. Their existing test suite stays green.
- Integrators who DO use `group_id="shared"` for isolation today should migrate to `group_id="new"` before extension `1.3.2`. Today's behavior of `"shared"` (per-connection isolated lane) and tomorrow's behavior (no isolation, user's real browser) differ materially for write-tier commands.
- The motivating evidence is documented in the [QA-UX integrator memo at docs/handovers/MEMO-connection-default-lane-naming-and-lifecycle-20260619.md](docs/handovers/MEMO-connection-default-lane-naming-and-lifecycle-20260619.md) — orphan `agent` tab groups accumulating across connection cycles, unattributable to which client created them, and never reaped. The fix collapses every ask in the memo (naming, reaping, idle-close, metadata, lazy creation) into a single change: stop the eager lane creation. Nothing to reap if it never gets created.

## MCP server `2.0.5` — 2026-06-18

Server-only patch. Two unrelated improvements that both reduce friction without requiring a Chrome Web Store cycle: method-aware auth on `/mcp` (so MCP introspection clients work without a bearer token) and a new `group_name` parameter on `domshell_execute` (so integrators can name lanes for garbage-collection sweeps). No Chrome extension changes; no integrator coordination required.

### Changed — MCP server (`2.0.5`)

- **`mcpAuthMiddleware` now inspects the JSON-RPC method.** Read-only protocol methods bypass the bearer-token check; invocation methods continue to require it. The bypass set is:

  | Method | Why it's safe to expose unauthenticated |
  |---|---|
  | `initialize` | Returns protocol version + capabilities — same info already publicly declared in the MCP registry entry |
  | `tools/list` | Returns tool definitions — same info already in the registry |
  | `ping` | Liveness check, returns no data |
  | `notifications/initialized` | One-way client → server, no return value |
  | `notifications/cancelled` | One-way client → server, no return value |

  Everything else — including `tools/call` (the only method that actually invokes a tool and can touch the browser) — keeps the existing bearer-token requirement. The audit log + write/sensitive tier flags + token remain the security boundary for any action.

  **Motivation:** without this change, `thv tui` rendered the workload's Tools tab as `Error: initialize MCP client: transport error: server returned 4xx for initialize POST` because thv's introspection probe doesn't carry the bearer token. MCP Inspector hit the same wall. Codegram (and similar auth-less MCP servers) work in those clients out of the box; DOMShell's deliberate auth posture for action endpoints shouldn't have to take introspection down with it.

  **Threat model delta:** an attacker who can already reach the loopback port can now see the tool list (which is already published in the MCP registry) in addition to "a server is here." No new information disclosure beyond what the public registry already provides. No execution surface change — `tools/call` is unchanged.

### Added — MCP server (`2.0.5`)

- **New `group_name` parameter on `domshell_execute`** — optional, only meaningful when `group_id="new"`. Pairs with 2.0.4's `initial_url`. When set, server forwards `groupName` as a new field on the WS `EXECUTE` message; the future DOMShell extension 1.3.2 will use it to title the lane's Chrome tab group as `🐚 <group_name>` instead of the hard-coded `🐚 agent`. Extension 1.3.1 silently ignores the new field (kernel bridge handler only reads `msg.type / msg.command / msg.groupId / msg.allowedDomains` — verified at `src/background/index.ts:579+`), so the worst-case current behavior is the existing generic title. Recommended convention: `<task-type>-<scope>-<run-id-or-sprint>`, e.g. `qa-ux-shopkit-sprint12` or `research-articles-2026-06-18`. Tracked kernel-side as [DOMShell #52](https://github.com/apireno/DOMShell/issues/52) (paired with `--url` work).

  Example:

  ```json
  {
    "command": "text main",
    "group_id": "new",
    "initial_url": "https://example.com/article",
    "group_name": "qa-ux-shopkit-sprint12"
  }
  ```

  Same multi-line semantics as `initial_url`: forwarded only on the FIRST line of a multi-line `domshell_execute` call and only when `group_id="new"`. Silently dropped otherwise.

- **`MCP_INSTRUCTIONS` extended with a LANE NAMING + GARBAGE COLLECTION section.** Documents the recommended naming convention, the "capture lane id once, reuse for the whole drive, never re-mint" discipline, and the inline-close-or-end-of-round-sweep cleanup pattern. Visible to every agent that fetches the tool's description.

### Notes — MCP server (`2.0.5`)

- Both changes are purely additive on the API surface and forward-compatible. CLI-Anything's flow (which authenticates on every call and doesn't pass `group_name`) is unaffected. Older integrators picking up 2.0.5 get the same behavior as 2.0.4 unless they opt into the new parameter.

## MCP server `2.0.4` — 2026-06-17

Server-only patch. No Chrome extension changes — extension stays at `1.3.1` on the Chrome Web Store; the kernel side of this feature is queued for a future bundled extension `1.3.2` submission. The new parameter ships now as forward-compatible spec; eager adopters can pass it today and get the optimized behaviour automatically the moment the extension upgrade lands.

### Added — MCP server (`2.0.4`)

- **New `initial_url` parameter on `domshell_execute`** — optional, only meaningful when `group_id="new"`. When set, the new lane's working tab is created with that URL loaded instead of `about:blank`. The fresh lane is ready to use by the time `command` runs (no extra `open <url>` round-trip, no dangling `about:blank` tab, cursor lands inside the loaded tab). Example:

  ```json
  {
    "command": "text main",
    "group_id": "new",
    "initial_url": "https://example.com/article"
  }
  ```

  **Compat note:** the parameter is forwarded to the extension as a new field on the WebSocket `EXECUTE` message. **Extension 1.3.2+ honors it; extension 1.3.1 silently ignores unknown JSON fields**, so the worst case on a current installation is exactly today's behaviour (an `about:blank` placeholder is created, the agent's next `open` command opens a second tab — no regression). Safe to always pass; agents that don't know the URL up front continue to omit it.

  Forwarded only on the FIRST line of a multi-line `domshell_execute` call (since that's when the lane is created) and only when `group_id="new"` (silently dropped otherwise). Tracked kernel-side as [DOMShell #52](https://github.com/apireno/DOMShell/issues/52).

### Notes — MCP server (`2.0.4`)

- Pure additive release. Same auth-token / port / host env-var contract as 2.0.3. CLI-Anything (PR #308 integrator) doesn't need any changes — they don't pass `initial_url` today and their flow keeps working unchanged. If they want the optimisation later for their `page open` flow on a fresh REPL, it's a future opt-in PR on their side; no coordination required with this release.

## MCP server `2.0.3` — 2026-06-08

Server-only patch. No Chrome extension changes; the extension stays at `1.3.1`. Adds an optional container + ToolHive install path alongside the existing native stdio install — both coexist; stdio remains the documented default.

### Added — MCP server (`2.0.3`)

- **Optional Dockerized + ToolHive install paths** (Path 2 and Path 3 in the new three-option matrix). The default native install (`npx @apireno/domshell` over stdio, Path 1) is **unchanged and remains the documented default**. New deliverables:
  - `mcp-server/Dockerfile` — `node:20-slim`, non-root, healthcheck, runs `dist/index.js`. Build context is `mcp-server/`.
  - `mcp-server/docker-compose.yml` — direct dockerized run for Path 2.
  - `mcp-server/.dockerignore` — excludes `.git`, `node_modules`, `dist`, `.mcpregistry_*` tokens, audit logs.
  - `docs/deploy/container-and-toolhive.md` — three-options framing, ToolHive recipe, reboot autostart pointers, end-to-end verification.
- **`DOMSHELL_MCP_HOST` env var (and `--host` flag)** for the listener bind address on both the HTTP MCP server (port 3001) and the WebSocket bridge to the Chrome extension (port 9876). **Defaults to `127.0.0.1`**, preserving exact 2.0.2 behavior for every existing native installation. The Dockerfile sets `DOMSHELL_MCP_HOST=0.0.0.0` so port mapping can reach the listener inside a container. **Do not set `0.0.0.0` outside a container or sandboxed VM** — it exposes DOMShell to your LAN; the audit log + token are still the security boundary but loopback binding is the right default for native installs.
- **`DOMSHELL_TOKEN` env var** read as a fallback after the `--token` flag. Lets the `.env` install pattern (used by both Compose and ToolHive's `--env-file`) carry the auth token without command-line interpolation. Random-fallback unchanged for first-time `npx` users with no token set.
- **`DOMSHELL_MCP_PORT` / `DOMSHELL_WS_PORT` env vars** read as fallbacks for the HTTP and WS ports. `MCP_PORT` (the generic name ToolHive injects per workload from its dynamic port allocator) is also read for the HTTP port so the thv-managed path works out of the box. Defaults remain 3001 / 9876.
- **`streamable-http` transport now declared in `server.json`** alongside `stdio`, so the MCP registry advertises both. Stdio stays first / canonical; HTTP transport is opt-in via the container path. No behavior change for existing consumers (they were already on stdio).

### Notes — MCP server (`2.0.3`)

- Pure additive release. No deprecation, no breaking change. The single code-side delta is the bind-host env var; everything else is new files in `mcp-server/` and `docs/deploy/`.
- HKUDS/CLI-Anything PR #308 merged on 2026-06-08 with a HARNESS.md floor of `2.0.2`. Their `npx @apireno/domshell` invocation auto-pulls latest, so they'll silently get 2.0.3 with zero changes required — the new env var is opt-in and their default-loopback usage is unaffected.

## MCP server `2.0.2` — 2026-05-31

Server-only patch. No Chrome extension changes; the extension stays at `1.3.1`.

### Deprecated — MCP server (`2.0.2`)

- **Omitting `group_id` on `domshell_execute` is now deprecated.** Calls without a `group_id` continue to work as before (mapped to the default per-connection lane) but the response now includes a one-line `[DEPRECATION]` warning. A future major release will require an explicit `group_id`. Migrate by passing one of:
  - `"new"` — create a fresh isolated lane (recommended for most agents)
  - `"shared"` — explicitly opt in to the default per-connection lane (silent; no warning)
  - `"<numeric-id>"` — join an existing lane (handoff)
  - Behavioral motivation: agents have been landing in the default lane by accident rather than declaration. Multi-chat-per-MCP-client scenarios (Claude Desktop multiplexes every chat over one MCP connection) cause silent collisions. The deprecation cycle gives integrators visible notice before the hard switch in `3.0.0`. The change is non-breaking — every existing caller continues to work, just with a warning attached when `group_id` is omitted.

### Added — MCP server (`2.0.2`)

- **`group_id="shared"` accepted as explicit opt-in** to the default per-connection lane (the one multiplexed clients share). Semantically identical to omitting `group_id` (server translates `"shared"` to undefined before passing to the kernel) but no deprecation warning is emitted, because the agent has declared intent. The lane label in the response is also now the keyword `shared` rather than the kernel's numeric tab-group id, giving the agent a stable handle that survives across calls.

### Fixed — MCP server (`2.0.2`)

- **`[lane: ...]` marker no longer appended on lane-resolution failure.** When `group_id` named a lane that didn't exist (or `"new"` creation failed), the response previously ended with `[lane: shared]`, which falsely implied the agent had landed in the shared lane when in fact the call hadn't run anywhere. The marker is now suppressed only in this specific case — detected by checking whether the agent named a specific lane (`group_id !== undefined`) and the kernel returned `laneId: null`. Command-level errors (`cd: No tab matching ...`, `focus: No such element`, domain allowlist rejections, etc.) keep the marker, because they ran inside a real lane and the agent needs to know which lane to continue in for the next call. Successful responses unchanged.

### Future work

Named lanes (e.g. `group_id="my-task-name"` with get-or-create semantics and human-readable Chrome tab group titles) require kernel-side changes — `swapToAgentLane()` currently rejects non-numeric strings, and `createAgentLane()` doesn't accept user-supplied names. Tracked separately; will bundle with a future Chrome extension update.

## MCP server `2.0.1` · Chrome extension `1.3.1` — 2026-05-26

Patch release sweeping up four bugs found while exercising 1.3.0/2.0.0 against real-world SPAs (LinkedIn, in particular). No new permissions on either artifact — Chrome Web Store re-review is code-only.

### Added — Chrome extension (`1.3.1`)

- **`key` command** — dispatch a keyDown+keyUp pair to the element with DOM focus. Built-in names: `Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, `Space`, `ArrowUp/Down/Left/Right`, `Home`, `End`, `PageUp`, `PageDown`, `F1`–`F12`, plus single characters with `--modifiers ctrl,shift,alt,meta`. Write tier. Two non-obvious things had to be right for the keystroke to fire at all: (1) special keys (Escape, arrows, F-keys) go through CDP's `rawKeyDown` path — `keyDown` without a `text` field is silently dropped — while text-producing keys (Enter='\r', Tab='\t', Space=' ') and printable chars use `keyDown` with `text` set; (2) `chrome.debugger`-routed `Input.dispatchKeyEvent` is silently no-op'd by Chrome when the target tab isn't the active tab in its window (mouse events are exempt because they carry coordinates and Chrome hit-tests by position). To avoid disrupting the agent's window focus, `key` auto-selects per call: **if the target tab is already active**, the trusted CDP path runs (`event.isTrusted === true`); **otherwise** it falls back to a JS-synthesized dispatch on `document.activeElement` (untrusted, no focus shift, fires handlers that don't check `isTrusted` — the majority). For SPAs that gate activation on `isTrusted` (LinkedIn, etc.) when the tab is in the background, pass `--activate` — DOMShell briefly makes the target the active tab, dispatches a trusted key, then restores the previously-active tab. One visible flicker per call. Each reply marks which path ran. Motivated by LinkedIn's conversation list, whose `<div tabindex="0">` rows activate on Enter — see #37. (#40)

### Fixed — Chrome extension (`1.3.1`)

- `navigate` (and `back` / `forward`) no longer return the previous page's AX tree after a same-tab page change. `cdpSwitchToTab`'s fast path was content-preserving but nothing invalidated the cache, so the post-navigation `nodeMap` was the pre-navigation snapshot — node count frozen across pages, stale element IDs, and `wait` failing with a misleading "Not attached to any tab" because the fast path skipped re-attaching CDP. Fixed by an `invalidateTreeCache()` helper called from the three same-tab navigation handlers. (#36)
- `click` now produces **trusted** browser-level mouse events by default — React-driven SPAs (LinkedIn, Twitter/X, Notion, …) and other code that checks `event.isTrusted` no longer silently ignore the click. Swapped the fallback order in `handleClick`: `clickByCoordinates` (CDP `Input.dispatchMouseEvent`) is now primary; `Element.prototype.click()` via `Runtime.callFunctionOn` is the fallback for nodes without a usable bounding box. (#37)
- `js` / `eval` no longer hang indefinitely when the expression returns a non-resolving Promise or triggers a page-level deadlock. `cdp.evaluateJs()` now races against a configurable timeout (default 30s) and best-effort calls `Runtime.terminateExecution` on timeout to free the evaluator. (#38)
- `scroll down` / `scroll up` now walk up from the cursor to find the nearest scrollable ancestor and scroll IT — virtualized lists (LinkedIn conversation list, react-window, …) finally advance through off-screen rows. Falls back to `window` when no scrollable ancestor exists. Pass `--window` to force document scroll. Output marks `(inner container)` when an inner element was scrolled. (#35)
- `ls <path>` now actually respects the path argument — previously it silently ignored the positional path and returned the cursor's listing. Single-name and slash-separated paths both work (`ls main_443/conversation_list`). Same flag set as bare `ls`. (#41)
- `cd <name>` failure messages now list available subdirectories at the current level and point at `tree` for deeper paths — was previously a bare "No such directory" with no diagnostic. The underlying parity question between `cd` / `ls` / `tree` (#42) remains open pending a clean repro; this is the actionable interim improvement.

### Changed — MCP server (`2.0.1`)

- **Per-action terminal confirmation is now OFF by default.** The prompt lived in the MCP server's stdout, detached from the agent and the side panel where the user actually watches — it could only be answered in a setup almost no one runs (server in a terminal). The canonical GUI-spawned configurations (Claude Desktop, Cursor, CLI-Anything's harness) all worked around it with `--no-confirm`. The audit log, tier flags (`--allow-write`, `--allow-sensitive`), and `--domains` remain the security boundary. `--no-confirm` is preserved as a no-op for backward compatibility; the new `--confirm` flag re-enables per-action prompts for users who genuinely want them. README + `init` wizard updated accordingly.
- **MCP tool annotations published per tool** (`readOnlyHint`, `destructiveHint`, `openWorldHint`). All 38 tools now carry per-call hints so MCP hosts (Claude Desktop, Cursor, …) can render context-aware approval UIs with the surrounding conversation context — the right layer for human-in-the-loop approval — rather than relying on the server to own the prompt. Mapping: read-tier tools (`ls`, `find`, `grep`, `cat`, `text`, `tree`, `extract_links`, `extract_table`, `screenshot`, `wait`, `eval`, `functions`, `diff`, `refresh`, `tabs`, `here`, `cd`, `pwd`) → `readOnlyHint: true`; navigation tools (`navigate`, `open`, `back`, `forward`) → `destructiveHint: false`; write-tier (`click`, `focus`, `type`, `key`, `scroll`, `select`, `js`, `close`, `submit`, `call`, `watch`, `for`, `each`, `script`) and sensitive (`whoami`) and the default `domshell_execute` (worst-case) → `destructiveHint: true`. These are hints, not policy — the server's tier checks remain the actual security boundary. (#39 follow-up; thanks @m13v for the architectural framing.)

### Fixed — MCP server (`2.0.1`)

- `confirmAction` no longer deadlocks the Node event loop when `--confirm` is enabled but the MCP server is spawned from a non-interactive parent. The synchronous `readSync` on `/dev/tty` would freeze the whole process — the 60-second `setTimeout` backstop could not fire while JS was parked in the syscall. Now detects `!process.stderr.isTTY` at module load and skips the TTY probe entirely. Mostly latent given the default flip above, but still meaningful for users running the server in a terminal that later loses its TTY. (#39)

## MCP server `2.0.0` · Chrome extension `1.3.0` — 2026-05-22

The first release since November 2025, bundling Sprints 02 – 04. Big interface change on the MCP server (the major bump) and a substantial kernel refactor on the extension.

### Added — MCP server (`@apireno/domshell`)

- **Single-tool default.** `domshell_execute` is the primary interface — pass any DOMShell command as a string, or several newline-separated for a whole workflow in one call. The 38 per-command tools (`domshell_ls`, `domshell_open`, …) remain available via the opt-in `--granular` flag.
- **Concurrent multi-agent.** Multiple MCP clients can connect simultaneously — each gets its own isolated `🐚 agent` tab group and its own shell state. No kicking, no collision. The previous single-session limit is gone.
- **Agent-declared sessions.** Optional `group_id` parameter on `domshell_execute`. Pass `"new"` to mint a fresh lane (its id is returned in the trailing `[lane: <id>]` line of every reply); pass an existing lane id to join it (agent-to-agent handoff). Lets two chats in one Claude Desktop each get their own lane despite sharing one MCP connection.

### Added — Chrome extension

- **Per-session kernel.** Each side-panel window and each MCP connection runs in its own session — its own current tab, DOM cursor, command history, and tab-group binding. Two side panels in two Chrome windows now hold independent positions.
- **Window-relative `%here%`.** `cd %here%` resolves to the active tab of the console's own Chrome window — not the globally-focused window.
- **Per-session persistence.** Each session's durable state (path, env, history) survives a service-worker restart, keyed per session.
- **Tab-group session isolation** (shipped in 1.2.0 / Sprint 01). A session can run inside an isolated Chrome tab group so the agent works in its own lane while you keep browsing freely in other tabs.

### Changed

- The MCP server's default tool surface changed from **38 per-command tools** to **one** (`domshell_execute`). Granular tools remain available with `--granular`.
- Single-session enforcement (a 2nd MCP client rejected with HTTP 409) is **removed** in favor of concurrent sessions.
- Every `domshell_execute` reply now ends with a `[lane: <id>]` line — the agent's current session lane (`[lane: shared]` in shared mode).
- `cd %here%` resolves window-relatively per session (was: a single global `getLastFocused`).

### Fixed

- A failed `cd` into a `chrome://` page no longer leaves the shell wedged on that tab.
- Targeting a tab Chrome forbids debugging (`chrome://`, `devtools://`, `view-source:`, …) returns a clear, actionable error instead of a raw CDP message.
- Two side panels can no longer corrupt each other's cursor (command serialization + per-session state).
- A human side-panel terminal is no longer conscripted into an MCP agent's tab-group binding.
- The MCP server's stale-session lock no longer permanently rejects reconnects — replaced by the clean concurrent-session model.

### Migration

- A caller that does nothing differently sees no behavioral change for typical use — the single-tool default exposes the full command vocabulary; the agent learns it from the `domshell_execute` description.
- To keep the legacy 38-tool surface: start the server with `--granular`.
- To opt into agent-declared lanes (e.g. two Claude Desktop chats coexisting): pass `group_id: "new"` on the first call and carry the returned id thereafter.

### Versions

- `@apireno/domshell` — npm `2.0.0`; the Official MCP Registry, mcpservers.org, Glama, and awesome-mcp-servers listings updated to match.
- Chrome extension — `1.3.0`; submitted to the Chrome Web Store for re-review (no new permissions vs. `1.2.0`).

## Earlier — `1.1.x` and before

The 1.1.x line shipped DOMShell's foundation — the AX-tree-to-filesystem mapping, the side-panel terminal, the MCP server, and the 38 granular tools. See the [GitHub releases](https://github.com/apireno/DOMShell/releases) for that history.
