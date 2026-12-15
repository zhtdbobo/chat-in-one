# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm start` — launch Electron app in dev mode
- `npm test` — run all Jest tests (325 tests, 29 suites; v2.1 final)
- `npm run test:electron` — hidden Electron renderer smoke test with isolated userData and mocked IPC (60 reported checks / 63 assertions; v2.1 final)
- `npm run test:agent` — hidden Electron Agent end-to-end test (real preload/IPC, loopback model server, permission modes, workspace sidebar/default workspace, MCP bridge, approval and recovery scenarios; main 48 + crash/verify 3; v2.1 final)
- `npm run test:stress` — hidden Electron client stress test: long-text cases plus the Agent 50-step long-task case (`test/electron/long-text-stress.cjs && test/electron/agent-stress.cjs`; 7 + 1; v2.1 final)
- `npm run test:agent-stress` — Agent-only 50-step long-task stress subset (`test/electron/agent-stress.cjs`)
- `npm run test:agent-only` — v2.1 independent acceptance (real preload/IPC: no-mode default path, workspace sidebar, default workspace, group new chat/collapse, rename/remove, Ctrl+N, direct-entry removal, continuation_workspace_changed, readonly, full-auto workspace scoping, legacy data compatibility; 24 checks)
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
| `src/js/main/stream.js` | Shared stream helpers only: `stopStream`, `buildModelRequestConfig`, `cleanupMcpClients`. `handleDirectAnswerRequest` and the direct-answer path were removed in v2.1; all sends go to the Agent loop. |
| `src/js/main/updater.js` | Auto-update via gh-proxy.com generic feed with GitHub electron-updater fallback. |
| `src/js/main/ipc.js` | All IPC handler registration. `send-message-stream` always routes to `agent/loop.handleAgentRequest` (`direct:true` is ignored, legacy `mode` ignored). Owns permission-mode IPC (`request-agent-permission-mode`, `set-agent-permission-mode`), run listing/filtering, and workspace IPC (`ensure-default-workspace`, `list/add/remove/rename/open-agent-workspace`). |
| `src/js/main/window.js` | BrowserWindow + Tray creation, titlebar theme, close-to-tray behavior. |
| `src/js/requests.js` | Request IDs, pending/streaming lifecycle, attachment conversion; single Agent completion path. Stop waits for the authoritative `stream-end` with a 2 s fallback. |
| `src/js/longText.js` | Chunked message buffers, bounded plain-text paging and allocation-efficient word counting. |
| `src/js/modelParameters.js` | Shared parameter metadata, override validation and sampling configuration; unspecified numbers use server defaults. |
| `src/js/chat.js` | Chat CRUD, message sending, markdown rendering pipeline; workspace-grouped sidebar (`renderChatList` groups: default first, workspace groups, 未选择工作区, 旧对比记录只读); `createNewChat(workspaceId)` binds workspace; `normalizeChatShape` marks legacyComparison; single `sendMessage` Agent request shape. |
| `src/js/events.js` | All DOM event bindings and stream IPC listeners. |
| `src/js/settings.js` | Settings modal, provider management, model capability detection (125+ model DB). |
| `src/js/messageFormatConverter.js` | Provider-specific message format conversion (OpenAI, Claude, Gemini, Qwen, etc.), passes through tool messages (`role:'tool'`, `tool_call_id`, `tool_calls`). |
| `src/js/main/agent/` | Agent runtime: `loop.js` (multi-step loop; `continuation_workspace_changed` guard), `context.js`, `session.js` (run JSONL store), `permissions.js` + `permissionState.js` (three permission grades, main-process authoritative in-memory state), `approvals.js`, `workspaces.js` (default `ws-default` bootstrap, rename/remove, sameWorkspacePath), `providerCompat.js`, `tools/` (builtin + `mcpBridge.js`); events via `agent/events.js`. |
| `src/js/agent.js`, `src/js/agentUi.js`, `src/js/textBudget.js` | Renderer Agent data layer/recovery/permission & workspace helpers (workspace group ordering, sidebarGroupOf, effectiveWorkspaceId, ensureDefaultWorkspace, rename/remove), Agent timeline UI (steps, approvals, full-auto banner/modal, workspace group sidebar), and shared token estimator (UMD, also `require`d by main). |

### Data Flow

```
Default (Agent) path — the only send path (direct:true is ignored and also goes to the Agent loop):
chat.js (workspace-grouped sidebar, createNewChat binds workspaceId) → Agent.buildRequestFields
  (workspaceId, permissionMode, mcpServerIds, agentRunRefs, modelCapabilities, contextWindowTokens)
  → window.api.sendMessageStream() → ipc.js → agent/loop.handleAgentRequest
  → providerCompat.buildRequestBody → model (tool_calls) → permissions/permissionState + approvals
  → builtin tools + MCP bridge tools (mcp__<server>__<tool>, default ask)
  → agent/events.js agent-event → agent.js/agentUi.js timeline → agent/session.js run JSONL
  → stream-end → message.agent summary; degradation ladder + agentModelSupport memory

Workspace sidebar: default workspace ws-default always first (not removable) → other groups sorted
  by recent chat activity → 未选择工作区 (legacy chats) → 旧对比记录（只读）; group header has
  collapse toggle, name, + new chat, ... menu (rename/remove); add-workspace → new chat immediately.
Legacy chats without workspace show in 未选择工作区; 旧对比 → normalizeChatShape sets legacyComparison → read-only.
```

### Testing

- `test/unit/*.test.js` — main process module tests with `jest.mock('electron')`
- `test/integration/*.test.js` — app lifecycle tests
- `test/unit/renderer-regressions.test.js` — VM renderer tests for request state, attachment conversion, compression, single Agent request shape, workspace sidebar grouping/createNewChat, legacy comparison normalization
- `test/electron/renderer-smoke.cjs` — actual DOM, settings, code controls, sandbox checks, removed mode/comparison entries, legacy comparison read-only, Agent stop semantics (run separately)
- `test/electron/long-text-stress.cjs` — real streaming and JSON responses, large input/output, disk reload, terminal markers, interruption, timeout and cancellation on the default Agent path (run separately)
- `test/electron/agent-loop.cjs` — Agent E2E: multi-step, approvals, recovery/continuation, budget, degradation, permission modes, workspace sidebar/default workspace, MCP bridge, no-mode default path
- `test/electron/agent-stress.cjs` — Agent 50-step long-task stress (run by `npm run test:stress`)
- `test/electron/agent-only.cjs` — v2.1 independent E2E acceptance (24 checks: default workspace bootstrap, sidebar grouping/order/collapse, group new chat, add workspace, rename/remove, Ctrl+N, direct-entry removal, continuation_workspace_changed, permission modes, legacy data; run with `npm run test:agent-only`)
- `test/unit/agent-*.test.js` — Agent unit/acceptance suites (loop, tools, permissions, session, context, compat, mcp bridge, workspaces, v2/v2.1 acceptance, phase-b security, ui review fixes, m1–m4 acceptance)
- `docs/test-change-log-v2.md` — v2/v2.1 test change ledger (removed/rewritten cases and replacements; §9–§11 v2.1)

## Key Patterns

- **Settings persistence**: `electron-store` ESM import with sync `SimpleStore` fallback. Settings saved on "Save" button click. Chats auto-saved after each message.
- **Request identity**: Renderer registers every request before IPC and routes replies by `requestId`; there is a single Agent request shape (no `mode`, no `comparison`/`isComparisonStream`). Stop waits for the authoritative cancelled `stream-end` (2 s fallback).
- **Default Agent path**: `send-message-stream` always goes to `handleAgentRequest`; `requestData.mode` and `direct:true` are ignored (v2.1 removed the direct-answer path). New chats do not write `chat.mode`; assistant messages keep `mode:'agent'` as a compatibility field.
- **Workspace sidebar & default workspace**: `agentWorkspaces` always has the fixed default workspace `ws-default` (name 默认工作区; path `documents/chat-in-one/workspace`, fallback `userData/workspace`; non-packaged `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR` test override; bootstrap is main-process, idempotent, repairs/merges same-path). `getSidebarWorkspaces` puts default first, others by recent chat activity (fallback addedAt desc); `sidebarGroupOf` returns `workspace | unassigned | legacy-comparison`. The sidebar groups chats by workspace: group header has collapse toggle (+ localStorage `agent-ui.collapsed-workspaces`, bounded), name, `+` new chat (reuses blank chat in group), `...` menu (rename); `+ 添加工作区` opens native directory dialog then immediately creates+opens a new chat; `Ctrl+N` creates in current chat's workspace (else default), disabled while busy. `createNewChat(workspaceId)` binds `workspaceId` (default ws-default); no `#new-chat-btn`, no first-run screen, no new `workspaceSkipped` path. Remove workspace is refused for default (`default_workspace`) and active (`in_use`); it clears `workspaceId`/`workspaceSkipped`/`permissionMode` on its chats (`movedChatIds`), does not delete disk files, and rolls back both store keys on failure (V21-A3). Old chats without workspace (or with invalid workspaceId / old workspaceSkipped) appear in 未选择工作区 and can bind the default or choose another; legacyComparison chats appear in 旧对比记录（只读） and cannot send.
- **Permission grades**: `chat.permissionMode` / request `permissionMode` ∈ `readonly | standard | full-auto` (default `standard`). Main process `permissionState.js` is authoritative and in-memory: `full-auto` requires a native confirmation + one-time token bound to `(chatId, workspaceId)`, applies only while the request workspace matches the granted workspace, and resets to `standard` on reload/navigation/crash, restart, new chat, chat switch, or workspace change/removal; it never persists in chats/settings (`get-chats`/`save-chats` strip `permissionMode`). Packaged builds never skip the native confirmation (`skipPermissionModeConfirmation` only in unpackaged test env). `readonly` allows only `list_dir`/`read_file`/`grep`/`fetch_url` and rejects everything else with `permission_mode_denied` (no dialog). `full-auto` auto-approves only the three builtin mutating tools (`write_file`/`edit_file`/`run_command`), writes `approval-decision{decision:'auto_full', by:'policy'}` and `permission-mode` audit records (with `permissionModeGrantId`/`permissionModeConfirmedAt` in the run header); MCP tools still ask. Runs record `permissionMode` in header/index/summary and `list-agent-runs` can filter by it.
- **MCP**: MCP servers are main-process managed (`settings.mcpServers`; the settings MCP tab is read-only display and `save-settings` unconditionally preserves the main-process list). Selected per chat via `chat.mcpServerIds` and exposed to the Agent loop as namespaced tools `mcp__<server>__<tool>` (≤64 chars, stable hash suffix when truncated) with `permission:'ask'` and `source:'mcp'`. One session is created per run, reused across steps and closed in `finally`; unknown server ids are ignored with an `mcp_server_unknown` notice; timeouts/cancel are handled by the bridge; text results are capped at 2MB. Old global `state.enabledMcpServerIds` no longer injects MCP tools. No per-chat MCP server picker UI exists in the renderer yet.
- **Legacy compatibility**: `normalizeChatShape` is lazy/idempotent/in-memory; old chats with `isComparisonMode === true` or messages carrying `comparisonModelId`/`comparisonModelName` are marked `legacyComparison` (read-only columns, no input, no send) and old fields are never deleted. Old v1.2.5/v1.3.0 chats without `agent` summaries open and continue normally; `buildAgentHistory` degrades missing run files (`run_ref_missing`) to final text. Exports keep the old shape plus `schemaVersion: 2` and never export `permissionMode`; imports accept old formats, strip `permissionMode`/`workspaceSkipped`/`mcpServerIds`, and keep `workspaceId` only when it matches a registered workspace (`sanitizeImportedChat`). Old `workspaceSkipped` chats may continue with `noTools` for one compatibility version; old `message.direct` messages render as normal assistant text.
- **Continuation workspace guard**: on `continueFromRunId`, compare the old run's workspace snapshot (id + normalized path, case-insensitive) with the current workspace; if different or missing, skip all unfinished tool reruns (`unfinished=[]`), backfill results as `not_executed`/`interrupted_result_unknown`, and emit `continuation_workspace_changed` notice (V21-A2).
- **Agent terminal status**: Agent messages use `status` ∈ `complete | error | cancelled`; output-limit and missing-finish-marker notices are carried in `warning`.
- **Preview**: `src/preview/index.html` has a separate CSP; generated code runs in a nested sandbox iframe without the preload bridge.
- **Streaming**: Leave `stream` and `stream_options` omitted to use the service's default; ignore legacy `chat.streamOutput`. Detect SSE versus JSON from response bytes independently in each round. Parse SSE chunks via `response.body.getReader()`. Honor `[DONE]` and `finish_reason` even when HTTP stays open; capture final usage with a one-second finish-reason grace period. Stop after three minutes without incoming data, with no total generation deadline. `CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS` overrides inactivity timeout for tests.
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
