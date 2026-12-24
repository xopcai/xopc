/** Opt-in model check with synthetic turns and an isolated Markdown store. */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';

assert.equal(process.env.XOPC_MEMORY_LIVE, '1', 'Set XOPC_MEMORY_LIVE=1 for real configured model calls');
const sourceRoot = process.env.XOPC_STATE_DIR ?? join(homedir(), '.xopc');
const directory = mkdtempSync(join(tmpdir(), 'xopc-acquisition-benchmark-'));
process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
for (const name of ['models.json', 'cache/model-catalog']) if (existsSync(join(sourceRoot, name))) {
  cpSync(join(sourceRoot, name), join(directory, name), { recursive: true });
}
process.env.XOPC_CREDENTIALS_DIR ??= join(sourceRoot, 'credentials');
process.env.XOPC_STATE_DIR = directory;
process.env.XOPC_CONFIG_PATH = join(directory, 'xopc.json');
process.env.XOPC_CONFIG = process.env.XOPC_CONFIG_PATH;
process.env.XOPC_LOG_DIR = join(directory, 'logs');
process.env.XOPC_LOG_LEVEL = 'fatal';
writeFileSync(process.env.XOPC_CONFIG_PATH, '{}', { mode: 0o600 });
const modelRef = process.env.XOPC_MEMORY_LIVE_MODEL ?? 'qwen-token-plan-cn/qwen3.8-max';
const reportPath = resolve(process.env.XOPC_MEMORY_REPORT ?? 'reports/memory/acquisition-benchmark.json');
mkdirSync(dirname(reportPath), { recursive: true });
const { ConfigSchema } = await import('../../src/config/schema.js');
const { openXopcDatabase, closeXopcDatabase } = await import('../../src/storage/sqlite/index.js');
const { seedTestAgentCatalog } = await import('../../src/agent-catalog/test-support.js');
const { resolveModel } = await import('../../src/providers/index.js');
const { MemoryFileStore, extractMarkdownMemoryFromTranscript } = await import('../../src/memory-store/index.js');

const db = { path: join(directory, 'xopc.db') };
const root = join(directory, 'memory');
const conversationId = 'acquisition-fixture';
const started = performance.now();
const checks = { profile: false, project: false, provenance: false, removed: false };
let store = new MemoryFileStore(root);
try {
  openXopcDatabase(db);
  seedTestAgentCatalog();
  const { receipts } = await extractMarkdownMemoryFromTranscript({
    config: ConfigSchema.parse({}), agentId: 'main', conversationId, projectId: 'cedar',
    modelOverride: resolveModel(modelRef), store,
    turns: [{ role: 'user', text: '请记住，我一直偏好周报先写结论。另外，cedar 项目决定长期使用 cedar-stable 作为发布分支。' }],
  });
  store.stopWatcher();
  closeXopcDatabase();
  openXopcDatabase(db);
  store = new MemoryFileStore(root);
  checks.profile = store.readProfile().entries.some(entry => entry.cleanText.includes('结论'));
  const entry = store.readDoc('project-cedar')?.entries.find(entry => entry.cleanText.includes('cedar-stable'));
  checks.project = Boolean(entry && receipts.some(receipt => receipt.docId === 'project-cedar'));
  checks.provenance = store.search('cedar-stable', { projectSlug: 'cedar' })
    .some(hit => hit.sourceRef === 'xopc://chat/' + conversationId);
  if (entry) {
    await store.patchDoc('project-cedar', { action: 'remove', entryKey: entry.entryKey }, { actor: 'user' });
    checks.removed = !store.readDoc('project-cedar')?.entries.some(item => item.cleanText.includes('cedar-stable'));
  }
  assert.ok(Object.values(checks).every(Boolean), 'Markdown acquisition failed. See ' + reportPath);
} finally {
  store.stopWatcher();
  closeXopcDatabase();
  const report = { benchmark: 'markdown-acquisition-v1', model: modelRef, checks,
    success: Object.values(checks).every(Boolean), durationMs: performance.now() - started };
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}
