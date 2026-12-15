# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm start` — launch Electron app in dev mode
- `npm test` — run all Jest tests (305 tests, 26 suites; finalized by B4)
- `npm run test:electron` — hidden Electron renderer smoke test with isolated userData and mocked IPC (60 reported checks / 63 assertions; finalized by B4)
- `npm run test:agent` — hidden Electron Agent end-to-end test (real preload/IPC, loopback model server, direct answer, permission modes, workspace first run, MCP bridge, approval and recovery scenarios; main 48 + crash/verify 3; finalized by B4)
- `npm run test:stress` — hidden Electron client stress test: long-text cases plus the Agent 50-step long-task case (`test/electron/long-text-stress.cjs && test/electron/agent-stress.cjs`; 7 + 1; finalized by B4)
- `npm run test:agent-stress` — Agent-only 50-step long-task stress subset (`test/electron/agent-stress.cjs`)
- `npm run test:agent-only` — v2 Phase B independent acceptance (real preload/IPC: no-mode default path, direct bypass, workspace first screen, readonly, full-auto workspace scoping, legacy data compatibility; 15 checks)
- `npm run build:assets` — generate browser-compatible Highlight.js from the installed dependency
- `npm run dist` — build Windows NSIS installer
- `npm run pack` — build unpacked Windows directory
- `npm run clean` — delete `dist/` (Windows `rd /s /q`)

## Architecture

### Process Model

**Main process** (`main.js` + `src/js/main/*.js`) — Electron entry point, window/tray management, IPC handlers, SSE streaming, MCP client lifecycle, auto-update, persistent storage.

**Preload bridge** (`preload.js`) — `contextBridge.exposeInMainWorld('api', ...)` with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.

**Renderer process** (`index.html` + `src/js/*.js`) — Vanilla JS, no framework/bundler. All modules loaded via `<script>` tags in order. Global mutable `state` object.

### Key Modules

| Module | Role |
|---|---|
| `src/js/main/store.js` | Persistence via electron-store (fallback: SimpleStore JSON file I/O). Schema migration for new fields. |
| `src/js/main/network.js` | URL fallback chain: generates 6+ candidate URLs from a short endpoint, tries each until success. |
| `src/js/main/stream.js` | Per-message direct-answer channel only: `handleDirectAnswerRequest` (single round, no tools/MCP, stored-credential resolution, `stream-end{...direct:true}`), plus shared `stopStream`/`cleanupMcpClients`/`buildModelRequestConfig`. No two-round MCP chat path. |
| `src/js/main/updater.js` | Auto-update via gh-proxy.com generic feed with GitHub electron-updater fallback. |
| `src/js/main/ipc.js` | All IPC handler registration. `send-message-stream` routes default requests to `agent/loop.handleAgentRequest` and `direct:true` to `stream.handleDirectAnswerRequest`; legacy `mode` fields are ignored. Also owns permission-mode IPC (`request-agent-permission-mode`, `set-agent-permission-mode`) and `list-agent-runs` filtering. |
| `src/js/main/window.js` | BrowserWindow + Tray creation, titlebar theme, close-to-tray behavior. |
| `src/js/requests.js` | Request IDs, pending/streaming lifecycle, attachment conversion; single Agent completion path and direct-answer message path. Stop waits for the authoritative `stream-end` with a 2 s fallback. |
| `src/js/longText.js` | Chunked message buffers, bounded plain-text paging and allocation-efficient word counting. |
| `src/js/modelParameters.js` | Shared parameter metadata, override validation and sampling configuration; unspecified numbers use server defaults. |
| `src/js/chat.js` | Chat CRUD, message sending, markdown rendering pipeline; `normalizeChatShape`/`normalizeChats` lazily mark old comparison chats `legacyComparison` (read-only, old fields kept); single `sendMessage` request shape. |
| `src/js/events.js` | All DOM event bindings and stream IPC listeners. |
| `src/js/settings.js` | Settings modal, provider management, model capability detection (125+ model DB). |
| `src/js/messageFormatConverter.js` | Provider-specific message format conversion (OpenAI, Claude, Gemini, Qwen, etc.), passes through tool messages (`role:'tool'`, `tool_call_id`, `tool_calls`). |
| `src/js/main/agent/` | Agent runtime: `loop.js` (multi-step loop), `context.js` (AGENTS.md/budget/transcript), `session.js` (run JSONL store), `permissions.js` + `permissionState.js` (three permission grades, main-process authoritative in-memory state), `approvals.js`, `workspaces.js`, `providerCompat.js` (request body/tool-call normalisation/degradation ladder/agentModelSupport), `tools/` (builtin tools + `mcpBridge.js`); events via `agent/events.js`. |
| `src/js/agent.js`, `src/js/agentUi.js`, `src/js/textBudget.js` | Renderer Agent data layer/recovery/permission & workspace helpers, Agent timeline UI (steps, approvals, direct badge, full-auto banner/modal, workspace first-run screen), and shared token estimator (UMD, also `require`d by main). |

### Data Flow

```
Default (Agent) path:
chat.js (single sendMessage) → Agent.buildRequestFields (workspaceId, permissionMode, mcpServerIds,
  noTools when workspaceSkipped, agentRunRefs, modelCapabilities, contextWindowTokens)
  → window.api.sendMessageStream() → ipc.js → agent/loop.handleAgentRequest
  → providerCompat.buildRequestBody → model (tool_calls) → permissions/permissionState + approvals
  → builtin tools + MCP bridge tools (mcp__<server>__<tool>, default ask)
  → agent/events.js agent-event → agent.js/agentUi.js timeline → agent/session.js run JSONL
  → stream-end → message.agent summary; degradation ladder + agentModelSupport memory

Direct answer (one-off, not a mode):
send dropdown / Alt+Enter → sendMessage({direct:true}) → ipc.js → stream.handleDirectAnswerRequest
  → single round, no tools/tool_choice/MCP, no run record → message.direct=true (直答 badge)

Legacy comparison chats:
normalizeChatShape sets legacyComparison → read-only column layout, input hidden, cannot send
```

### Testing

- `test/unit/*.test.js` — main process module tests with `jest.mock('electron')`
- `test/integration/*.test.js` — app lifecycle tests
- `test/unit/renderer-regressions.test.js` — VM renderer tests for request state, attachment conversion, compression, single Agent request shape, legacy comparison normalization
- `test/electron/renderer-smoke.cjs` — actual DOM, settings, code controls, sandbox checks, removed mode/comparison entries, legacy comparison read-only, Agent stop semantics (run separately)
- `test/electron/long-text-stress.cjs` — real streaming and JSON responses, large input/output, disk reload, terminal markers, interruption, timeout and cancellation on the default Agent path (run separately)
- `test/electron/agent-loop.cjs` — Agent E2E: multi-step, approvals, recovery/continuation, budget, degradation, direct answer, permission modes, workspace first run, MCP bridge, no-mode default path
- `test/electron/agent-stress.cjs` — Agent 50-step long-task stress (run by `npm run test:stress`)
- `test/electron/agent-only.cjs` — v2 Phase B independent E2E acceptance (default path without mode, direct answer, first-run workspace, permission modes, legacy v1.2.5/v1.3.0/comparison chats, export/import; run with `npm run test:agent-only`)
- `test/unit/agent-*.test.js` — Agent unit/acceptance suites (loop, tools, permissions, session, context, compat, mcp bridge, v2 acceptance, v2 phase-b acceptance, phase-b security, m1–m4 acceptance)
- `docs/test-change-log-v2.md` — v2 Phase B test change ledger (removed/rewritten comparison & MCP two-round cases and their replacements)

## Key Patterns

- **Settings persistence**: `electron-store` ESM import with sync `SimpleStore` fallback. Settings saved on "Save" button click. Chats auto-saved after each message.
- **Request identity**: Renderer registers every request before IPC and routes replies by `requestId`; there is a single Agent request shape (no `mode`, no `comparison`/`isComparisonStream`). Stop waits for the authoritative cancelled `stream-end` (2 s fallback).
- **Default Agent path**: `send-message-stream` always goes to `handleAgentRequest`; `requestData.mode` is ignored. New chats do not write `chat.mode`; assistant messages keep `mode:'agent'` as a compatibility field. `direct:true` is the only bypass (one-off, no tools, no run record).
- **Direct answer**: send button dropdown or Alt+Enter; request carries `direct:true`; stored credentials via `resolveStoredProvider(providerId)`; message has `direct:true` and renders `.agent-direct-badge`; not persisted as chat state.
- **Permission grades**: `chat.permissionMode` / request `permissionMode` ∈ `readonly | standard | full-auto` (default `standard`). Main process `permissionState.js` is authoritative and in-memory: `full-auto` requires a native confirmation + one-time token bound to `(chatId, workspaceId)`, applies only while the request workspace matches the granted workspace, and resets to `standard` on reload/navigation/crash, restart, new chat, chat switch, or workspace change/removal; it never persists in chats/settings (`get-chats`/`save-chats` strip `permissionMode`). Packaged builds never skip the native confirmation (`skipPermissionModeConfirmation` only in unpackaged test env). `readonly` allows only `list_dir`/`read_file`/`grep`/`fetch_url` and rejects everything else with `permission_mode_denied` (no dialog). `full-auto` auto-approves only the three builtin mutating tools (`write_file`/`edit_file`/`run_command`), writes `approval-decision{decision:'auto_full', by:'policy'}` and `permission-mode` audit records (with `permissionModeGrantId`/`permissionModeConfirmedAt` in the run header); MCP tools still ask. Runs record `permissionMode` in header/index/summary and `list-agent-runs` can filter by it.
- **Workspace first run**: new chats show the workspace first-run screen (`#agent-workspace-firstrun`); skipping sets `chat.workspaceSkipped = true` and sends `noTools:true` (no tool schemas, no Agent system-prompt guidance, no AGENTS.md, still an Agent run). Old chats without a workspace prompt to choose one; main-process `workspace_required` fallback remains for unselected/removed workspaces. Paths stay confined to the workspace; sensitive files and protected `.git` paths are hard-rejected.
- **MCP**: MCP servers are main-process managed (`settings.mcpServers`; the settings MCP tab is read-only display and `save-settings` unconditionally preserves the main-process list). Selected per chat via `chat.mcpServerIds` and exposed to the Agent loop as namespaced tools `mcp__<server>__<tool>` (≤64 chars, stable hash suffix when truncated) with `permission:'ask'` and `source:'mcp'`. One session is created per run, reused across steps and closed in `finally`; unknown server ids are ignored with an `mcp_server_unknown` notice; timeouts/cancel are handled by the bridge; text results are capped at 2MB. Old global `state.enabledMcpServerIds` no longer injects MCP tools. No per-chat MCP server picker UI exists in the renderer yet.
- **Legacy compatibility**: `normalizeChatShape` is lazy/idempotent/in-memory; old chats with `isComparisonMode === true` or messages carrying `comparisonModelId`/`comparisonModelName` are marked `legacyComparison` (read-only columns, no input, no send) and old fields are never deleted. Old v1.2.5/v1.3.0 chats without `agent` summaries open and continue normally; `buildAgentHistory` degrades missing run files (`run_ref_missing`) to final text. Exports keep the old shape plus `schemaVersion: 2` and never export `permissionMode`; imports accept old formats, strip `permissionMode`/`workspaceSkipped`/`mcpServerIds`, and keep `workspaceId` only when it matches a registered workspace (`sanitizeImportedChat`).
- **Agent terminal status**: Agent messages use `status` ∈ `complete | error | cancelled`; output-limit and missing-finish-marker notices are carried in `warning` (the direct-answer channel keeps `truncated`/`interrupted`).
- **Preview**: `src/preview/index.html` has a separate CSP; generated code runs in a nested sandbox iframe without the preload bridge.
- **Streaming**: Leave `stream` and `stream_options` omitted to use the service's default; ignore legacy `chat.streamOutput`. Detect SSE versus JSON from response bytes independently in each round. Parse SSE chunks via `response.body.getReader()`. Honor `[DONE]` and `finish_reason` even when HTTP stays open; capture final usage with a one-second finish-reason grace period. Stop after three minutes without incoming data, with no total generation deadline. `CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS` overrides inactivity timeout for tests. Direct answers use the same transport in a single round.
- **Long messages**: Keep complete text in chunk buffers outside DOM attributes. Batch IPC and renderer work; above 30,000 characters use plain-text pages of approximately 20,000 characters. Copy/export/save retain complete text. Context estimates warn without blocking or truncating input.
- **Request feedback**: Show first reply fragment latency, total elapsed time and received character count. After 15 seconds without a displayed fragment, show a waiting notice; preserve partial replies and explicit error/length/interruption/cancellation status.
- **Model detection**: 125+ model capability database with fuzzy matching fallback for unlisted models.
- **Conversation parameters**: The conversation settings dialog shows only temperature and Top P numeric override inputs (no capability card); save these by provider/model in `chat.modelParameterOverrides`. Fetched model lists keep read-only capability cards (context window, output cap, input types) collapsed behind a per-model expander. Switching models restores that model's sampling overrides, leaving system prompts and other conversation settings shared. Fetch model metadata on opening the dialog; published defaults are hints and missing metadata stays unknown. Fetched model lists retain full capability cards. Ignore removed legacy history-count and output-limit settings (including nested model overrides); send all relevant history without a count limit and omit output-limit parameters to use service defaults. Discard obsolete flat fields on saving or switching models.
- **Theming**: CSS custom properties, toggled via `body.light-theme` / `body.dark-theme` class.

## Platform Notes

- Windows-only target (NSIS installer, no macOS/Linux packaging configured)
- `clean` script uses Windows `rd /s /q` command
- `.npmrc` uses Chinese npm mirror (`npmmirror.com`)
- Electron `titleBarStyle: 'hidden'` with `titleBarOverlay` for frameless window
- Native titlebar updates target the configured main window only; auxiliary windows may not enable the overlay.
