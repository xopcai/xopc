# ADR 0005: Rich Interactive UI Platform (A2UI v1.0 + MCP Apps)

Status: Proposed  
Date: 2026-12-06  
Owners: Agent, Gateway, Web UI, and Mobile (iOS / Android / HarmonyOS) maintainers

## Decision

xopc adopts a four-tier progressive UI architecture (`L0 → L3`) anchored on two open community standards rather than inventing proprietary wire formats:

1. **L0 (Default): Markdown + inline semantic extensions** — prose, code, math, Mermaid, and `@xopcai/chart-spec` remain the default output for routine turns.
2. **L1 (Declarative Cross-Platform Surfaces): Google A2UI v1.0** — used when structured comparison, multi-field input collection, live progress boards, or high-risk action confirmation outperform plain text.
   - Mobile clients use official platform SDKs (`a2ui-project/a2ui` SwiftUI on iOS, `androidx.a2ui` Compose on Android, `@arkui-genius/genui` on HarmonyOS).
   - Gateway maintains a single v1.0-to-v0.9 projection layer while Android/HarmonyOS SDKs finish transitioning to v1.0.
   - Web implements a spec-compliant, Zod 4–native renderer package (`packages/a2ui-react`) bound directly to `packages/design-tokens` and existing React/Radix primitives, avoiding the Zod 3 + Lit dependency tree of `@a2ui/react@0.17.0` that violates xopc's production dependency audit.
3. **L2 (Sandboxed Interactive Micro-Apps): MCP Apps (`@modelcontextprotocol/ext-apps`) + `chat_preview`** — used for third-party MCP servers exposing `_meta.ui.resourceUri` (`ui://`) and ad-hoc interactive simulators/prototypes that exceed A2UI Basic Catalog. Both share a unified `SandboxedFrameHost` with `useInlinePreviewLease`, strict CSP, credential isolation, and unified approval gating for mutating tool calls.
4. **L3 (Durable Personal Software): Local App Platform ([ADR 0002](./0002-local-app-platform.md))** — `chat_preview` artifacts can be promoted to durable, permission-reviewed Local Apps.

All L1 and L2 surfaces share:
- **SQLite persistence** (`conversation_ui_surfaces`) so interactive patches and state survive reloads and cross-device handoffs;
- **Three-layer state separation** (`llmOutput` vs UI-only `_meta` vs persisted `interactiveState`);
- **Unified `HiddenContextItem`** (`conversation_hidden_contexts`) so user clicks/submissions inform the next LLM turn without polluting visible chat history with raw JSON;
- **Dual-channel actions** (direct capability/MCP tool calls bypassing the LLM vs agent turns) governed by server-side action allowlists and unified session action approvals;
- **Client UI capability negotiation** (`clientUiCapabilities`) and mandatory `fallbackMarkdown` for TUI, IM channels (Telegram/Weixin), and read-only public shares.

## Context

PR #51 (`feat/a2ui`) proved end-to-end A2UI rendering across Web, iOS, Android, and HarmonyOS for a single hard-coded feature (`projectComparison`). However:

- Domain-specific interactive cards (`Clarification`, `ConfigChange`, `ScheduleProposal`, `ProjectComparison`) currently require per-feature contracts and duplicated UI work across Web and three mobile platforms.
- PR #51 kept interaction patches only in in-memory Maps (`patchesBySurface`), losing state on reload/device switch and leaving the Agent unaware of user selections.
- `@a2ui/react@0.17.0` / `@a2ui/web_core@0.17.0` require `zod@^3.25.76` and `lit`, conflicting with xopc's `zod@4.6.6` and security audit policy (verified in PR #51 commit `86311ea6a7`).
- `@modelcontextprotocol/ext-apps@2.0.4` natively targets `zod@^4.2.0` + React 19, and `@earendil-works/pi-mcp` already preserves `Tool._meta`, `CallToolResult._meta`, `structuredContent`, and `readResource(uri)`.

## Consequences

### Positive
- **Zero proprietary UI wire format**: LLMs, third-party MCP servers, and native mobile SDKs speak standard A2UI v1.0 and MCP Apps protocols.
- **Fast deterministic interactions**: Direct capability and read-only MCP tool calls execute in milliseconds without LLM round trips.
- **Cross-device continuity & clean transcripts**: Persisted surfaces and `HiddenContextItem` keep desktop/mobile in sync and chat bubbles clean.
- **Parallel delivery**: Shared SQLite + contract foundations allow Track A (A2UI v1.0 generalization) and Track B (MCP Apps integration) to execute concurrently.

### Trade-offs & Mitigations
- Maintaining `packages/a2ui-react` requires tracking A2UI v1.0 spec fixtures, mitigated by keeping the wire contract 100% standard so upstream adoption remains drop-in once `@a2ui/web_core` migrates to Zod 4.
- Third-party MCP Apps introduce untrusted HTML/JS bundles, mitigated by fail-closed CSP, credential-free sandboxed origins, server-bound resource authorization, and unified session approval gates on write tools.

## References

- Detailed Product & Technical Design (Dual-Track Parallel Plan): [docs/design/rich-ui-a2ui-mcp-apps.md](../design/rich-ui-a2ui-mcp-apps.md)
- Related ADRs: [ADR 0002: Local App Platform](./0002-local-app-platform.md)
