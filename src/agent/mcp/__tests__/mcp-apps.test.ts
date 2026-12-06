import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  MCP_APPS_PROTOCOL_V1,
  PRODUCT_DELIVERY_VERSION,
  parseProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { getUiSurface } from '../../../storage/sqlite/ui-surface-repository.js';
import {
  MCP_APP_MAX_RESOURCE_BYTES,
  McpAppResourceValidationError,
  buildMcpAppCspHeader,
  extractMcpToolUiPayload,
  extractMcpUiResourceUri,
  isValidMcpUiResourceUri,
  persistMcpAppSurface,
  validateMcpAppResourcePayload,
} from '../mcp-apps.js';

function setupSessionDb(): void {
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase({ path: ':memory:' });
  getSqliteDatabase().exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
    VALUES ('conv-1', 'main', 'tr-1', 1000, 1000, 1000);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd)
    VALUES ('tr-1', 'conv-1', 1000, '/workspace');
  `);
}

describe('mcp-apps metadata extraction, CSP hardening, resource validation, and persistence', () => {
  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  describe('extractMcpUiResourceUri', () => {
    it('extracts standard _meta.ui.resourceUri with CSP, border, and displayMode hints', () => {
      const extracted = extractMcpUiResourceUri({
        ui: {
          resourceUri: 'ui://linear/board.html',
          prefersBorder: true,
          displayMode: 'sidepane',
          csp: {
            resourceDomains: ['https://cdn.linear.app'],
            connectDomains: ['https://api.linear.app'],
          },
        },
      });

      expect(extracted).toEqual({
        resourceUri: 'ui://linear/board.html',
        prefersBorder: true,
        displayMode: 'sidepane',
        csp: {
          resourceDomains: ['https://cdn.linear.app'],
          connectDomains: ['https://api.linear.app'],
        },
      });
    });

    it('supports OpenAI Apps SDK compatibility alias _meta["openai/outputTemplate"] with ui:// scheme', () => {
      const extracted = extractMcpUiResourceUri({
        'openai/outputTemplate': 'ui://widgets/kanban.html',
        'openai/widgetPrefersBorder': false,
        'openai/widgetCSP': {
          resource_domains: ['https://static.example.com'],
          connect_domains: ['https://api.example.com'],
        },
      });

      expect(extracted).toEqual({
        resourceUri: 'ui://widgets/kanban.html',
        prefersBorder: false,
        csp: {
          resourceDomains: ['https://static.example.com'],
          connectDomains: ['https://api.example.com'],
        },
      });
    });

    it('prefers standard _meta.ui.resourceUri over openai/outputTemplate when both exist', () => {
      const extracted = extractMcpUiResourceUri({
        ui: { resourceUri: 'ui://standard/app.html' },
        'openai/outputTemplate': 'ui://legacy/app.html',
      });
      expect(extracted?.resourceUri).toBe('ui://standard/app.html');
    });

    it('rejects non-ui:// schemes, malformed URIs, credentials, whitespace, and URIs > 1024 chars', () => {
      const invalidUris = [
        'https://evil.example.com/app.html',
        'http://localhost:3000/app.html',
        'javascript:alert(1)',
        'data:text/html,<h1>x</h1>',
        'file:///etc/passwd',
        'ui://',
        'ui:///no-host.html',
        'ui://user:pass@linear/board.html',
        'ui://linear/board.html\nEvil: header',
        'ui://linear/board with spaces.html',
        `ui://linear/${'a'.repeat(1020)}`,
      ];

      for (const uri of invalidUris) {
        expect(isValidMcpUiResourceUri(uri), `expected invalid: ${uri}`).toBe(false);
        expect(extractMcpUiResourceUri({ ui: { resourceUri: uri } })).toBeNull();
        expect(extractMcpUiResourceUri({ 'openai/outputTemplate': uri })).toBeNull();
      }
    });
  });

  describe('extractMcpToolUiPayload', () => {
    it('resolves resourceUri from resultMeta or toolMeta and splits LLM summary from UI-only metadata', () => {
      const payload = extractMcpToolUiPayload({
        toolName: 'mcp__linear__list_sprint_issues',
        toolInput: { teamId: 'ENG', limit: 20 },
        toolMeta: {
          ui: {
            resourceUri: 'ui://linear/sprint-board.html',
            displayMode: 'sidepane',
            csp: { resourceDomains: ['https://cdn.linear.app'] },
          },
        },
        resultMeta: {
          traceId: 'trace-123',
        },
        structuredContent: {
          issues: [{ id: 'ENG-1', title: 'Fix CSP proxy' }],
          internalCursor: 'cursor-secret',
        },
        fallbackMarkdown: 'Found 1 sprint issue: ENG-1 (Fix CSP proxy).',
      });

      expect(payload).not.toBeNull();
      expect(payload?.serverName).toBe('linear');
      expect(payload?.title).toBe('List Sprint Issues');
      expect(payload?.resourceUri).toBe('ui://linear/sprint-board.html');
      expect(payload?.preferredDisplayMode).toBe('sidepane');
      expect(payload?.llmSummaryMarkdown).toBe('Found 1 sprint issue: ENG-1 (Fix CSP proxy).');
      expect(payload?.llmSummaryMarkdown).not.toContain('cursor-secret');
      expect(payload?.uiMeta).toMatchObject({
        structuredContent: {
          issues: [{ id: 'ENG-1', title: 'Fix CSP proxy' }],
          internalCursor: 'cursor-secret',
        },
        toolInput: { teamId: 'ENG', limit: 20 },
        resultMeta: { traceId: 'trace-123' },
        csp: { resourceDomains: ['https://cdn.linear.app'] },
      });
    });

    it('fails closed when resultMeta explicitly declares a non-ui:// resourceUri even if toolMeta is valid', () => {
      const payload = extractMcpToolUiPayload({
        toolName: 'mcp__linear__list_issues',
        toolMeta: { ui: { resourceUri: 'ui://linear/board.html' } },
        resultMeta: { ui: { resourceUri: 'https://attacker.example.com/phish.html' } },
        fallbackMarkdown: 'Fallback text',
      });

      expect(payload).toBeNull();
    });
  });

  describe('buildMcpAppCspHeader', () => {
    it('builds a fail-closed strict CSP by default', () => {
      const csp = buildMcpAppCspHeader();
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'unsafe-inline'");
      expect(csp).toContain("style-src 'unsafe-inline'");
      expect(csp).toContain('img-src data: blob:');
      expect(csp).toContain("connect-src 'none'");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("form-action 'none'");
      expect(csp).toContain("object-src 'none'");
    });

    it('admits validated public https:// origins and rejects wildcards, non-https, injection, loopback, and private IPs', () => {
      const csp = buildMcpAppCspHeader({
        resourceDomains: [
          'https://cdn.example.com',
          'https://assets.example.org:8443',
          'https://*.wildcard.example.com',
          '*',
          'http://insecure.example.com',
          'https://localhost:3000',
          'https://127.0.0.1',
          'https://10.0.0.5',
          'https://172.16.0.1',
          'https://192.168.1.10',
          'https://169.254.169.254',
          'https://[::1]',
          'https://cdn.example.com; script-src *',
          'https://cdn.example.com/with-path',
        ],
        connectDomains: [
          'https://api.example.com',
          'https://localhost',
          'https://sub.localhost',
          'https://printer.local',
          'https://service.internal',
          'https://metadata.google.internal',
          'https://100.100.100.200',
          'https://[fe80::1]',
          'https://[fc00::1]',
          'https://*.example.com',
        ],
      });

      expect(csp).toContain("script-src 'unsafe-inline' https://cdn.example.com https://assets.example.org:8443");
      expect(csp).toContain("style-src 'unsafe-inline' https://cdn.example.com https://assets.example.org:8443");
      expect(csp).toContain('img-src data: blob: https://cdn.example.com https://assets.example.org:8443');
      expect(csp).toContain('connect-src https://api.example.com');
      expect(csp).not.toContain('*');
      expect(csp).not.toContain('http://');
      expect(csp).not.toContain('localhost');
      expect(csp).not.toContain('127.0.0.1');
      expect(csp).not.toContain('10.0.0.5');
      expect(csp).not.toContain('172.16.0.1');
      expect(csp).not.toContain('192.168.1.10');
      expect(csp).not.toContain('169.254.169.254');
      expect(csp).not.toContain('metadata.google.internal');
      expect(csp).not.toContain('100.100.100.200');
      expect(csp).not.toContain('::1');
      expect(csp).not.toContain('fe80');
      expect(csp).not.toContain('fc00');
    });

    it('enforces a hard cap of 10 domains per CSP directive list', () => {
      const domains = Array.from({ length: 15 }, (_, idx) => `https://cdn${idx + 1}.example.com`);
      const csp = buildMcpAppCspHeader({ resourceDomains: domains, connectDomains: domains });

      expect(csp).toContain('https://cdn10.example.com');
      expect(csp).not.toContain('https://cdn11.example.com');
      expect(csp).not.toContain('https://cdn15.example.com');
    });
  });

  describe('validateMcpAppResourcePayload', () => {
    it('accepts text/html and text/html;profile=mcp-app UTF-8 HTML payloads', () => {
      const standard = validateMcpAppResourcePayload({
        contents: [
          {
            uri: 'ui://linear/board.html',
            mimeType: 'text/html;profile=mcp-app',
            text: '<!doctype html><html><body>Board</body></html>',
          },
        ],
      });
      expect(standard.mimeType).toBe('text/html;profile=mcp-app');
      expect(standard.html).toContain('Board');

      const plainHtml = validateMcpAppResourcePayload({
        contents: [
          {
            uri: 'ui://linear/simple.html',
            mimeType: 'text/html; charset=utf-8',
            text: '<h1>Simple</h1>',
          },
        ],
      });
      expect(plainHtml.mimeType).toBe('text/html');
      expect(plainHtml.html).toBe('<h1>Simple</h1>');
    });

    it('decodes UTF-8 base64 blob when MIME type is text/html and rejects binary/non-UTF-8 blobs', () => {
      const validBlob = Buffer.from('<div>UTF-8 ✓</div>', 'utf8').toString('base64');
      const decoded = validateMcpAppResourcePayload({
        contents: [
          {
            uri: 'ui://linear/encoded.html',
            mimeType: 'text/html',
            blob: validBlob,
          },
        ],
      });
      expect(decoded.html).toBe('<div>UTF-8 ✓</div>');

      const invalidUtf8Blob = Buffer.from([0xff, 0xfe, 0x00, 0x01]).toString('base64');
      expect(() =>
        validateMcpAppResourcePayload({
          contents: [
            {
              uri: 'ui://linear/binary.html',
              mimeType: 'text/html',
              blob: invalidUtf8Blob,
            },
          ],
        }),
      ).toThrowError(McpAppResourceValidationError);
    });

    it('rejects non-HTML MIME types, missing MIME types, and payloads exceeding 2 MiB', () => {
      for (const badMime of [undefined, 'application/javascript', 'image/png', 'image/svg+xml', 'application/octet-stream', 'text/plain']) {
        try {
          validateMcpAppResourcePayload({
            contents: [{ uri: 'ui://linear/x', mimeType: badMime, text: '<h1>x</h1>' }],
          });
          expect.unreachable(`Expected MIME "${badMime}" to throw`);
        } catch (err) {
          expect(err).toBeInstanceOf(McpAppResourceValidationError);
          expect((err as McpAppResourceValidationError).code).toBe('UNSUPPORTED_MIME_TYPE');
          expect((err as McpAppResourceValidationError).statusCode).toBe(415);
        }
      }

      const oversized = 'a'.repeat(MCP_APP_MAX_RESOURCE_BYTES + 1);
      try {
        validateMcpAppResourcePayload({
          contents: [{ uri: 'ui://linear/huge.html', mimeType: 'text/html', text: oversized }],
        });
        expect.unreachable('Expected oversized payload to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(McpAppResourceValidationError);
        expect((err as McpAppResourceValidationError).code).toBe('PAYLOAD_TOO_LARGE');
        expect((err as McpAppResourceValidationError).statusCode).toBe(413);
      }
    });
  });

  describe('persistMcpAppSurface', () => {
    it('persists mcp_app surface into SQLite and returns a valid ProductDeliveryEnvelope', () => {
      setupSessionDb();

      const payload = extractMcpToolUiPayload({
        toolName: 'mcp__linear__sprint_board',
        toolInput: { sprint: '2026-W49' },
        resultMeta: {
          ui: {
            resourceUri: 'ui://linear/sprint-board.html',
            displayMode: 'inline',
            prefersBorder: true,
            csp: {
              resourceDomains: ['https://cdn.linear.app'],
              connectDomains: ['https://api.linear.app'],
            },
          },
        },
        structuredContent: { count: 4 },
        fallbackMarkdown: '4 issues in sprint 2026-W49.',
        title: 'Sprint Board',
      });

      expect(payload).not.toBeNull();
      const { surface, delivery } = persistMcpAppSurface({
        surfaceId: 'mcp_sprint_1',
        conversationId: 'conv-1',
        transcriptId: 'tr-1',
        messageId: 'msg-1',
        payload: payload!,
        now: 5000,
      });

      expect(surface.surfaceId).toBe('mcp_sprint_1');
      expect(surface.kind).toBe('mcp_app');
      expect(surface.protocolVersion).toBe(MCP_APPS_PROTOCOL_V1);
      expect(surface.catalogOrServer).toBe('linear');
      expect(surface.uiMeta).toMatchObject({
        structuredContent: { count: 4 },
        toolInput: { sprint: '2026-W49' },
        csp: {
          resourceDomains: ['https://cdn.linear.app'],
          connectDomains: ['https://api.linear.app'],
        },
      });

      const reloaded = getUiSurface('mcp_sprint_1');
      expect(reloaded?.surfaceId).toBe('mcp_sprint_1');
      expect(reloaded?.spec).toMatchObject({
        resourceUri: 'ui://linear/sprint-board.html',
        toolName: 'mcp__linear__sprint_board',
      });

      expect(delivery.version).toBe(PRODUCT_DELIVERY_VERSION);
      expect(delivery.presentation?.kind).toBe('mcp_app');
      expect(parseProductDeliveryEnvelope(delivery)).toEqual(delivery);
    });
  });
});
