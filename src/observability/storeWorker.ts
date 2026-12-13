/** Self-contained worker source works in tsx, published unbundled Node, and Electron builds. */
export const traceStoreWorkerSource = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const file = workerData.path;
fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(file);
let config = workerData.config;
let dropped = 0;
let paused = false;
let lastPruned = 0;
function retryStartup(fn) {
  const deadline = Date.now() + 1000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    try { return fn(); }
    catch (error) {
      if (!/database (?:table )?is locked/.test(String(error.message)) || Date.now() >= deadline) throw error;
      Atomics.wait(wait, 0, 0, 25);
    }
  }
}
function limits() {
  db.exec('PRAGMA max_page_count=' + Math.floor((config.local.maxStoreMiB - 4) * 1048576 / 8192));
}
db.exec('PRAGMA busy_timeout=100;');
retryStartup(() => {
if (Number(db.prepare('PRAGMA user_version').get().user_version) > 2) throw new Error('Trace database schema is newer than this runtime');
db.exec('PRAGMA page_size=4096; PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=128; PRAGMA journal_size_limit=1048576;');
db.exec('CREATE TABLE IF NOT EXISTS traces (trace_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL, conversation_id TEXT, run_id TEXT, agent_id TEXT, owner TEXT, data TEXT NOT NULL, partial_reason TEXT); CREATE INDEX IF NOT EXISTS trace_time ON traces(started_at,trace_id); CREATE INDEX IF NOT EXISTS trace_conversation ON traces(conversation_id,started_at); CREATE TABLE IF NOT EXISTS spans (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, data TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(trace_id,span_id)); CREATE TABLE IF NOT EXISTS debug_blobs (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, raw_bytes INTEGER NOT NULL, compressed_bytes INTEGER NOT NULL, data BLOB NOT NULL, last_used_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS debug_blobs_used ON debug_blobs(last_used_at); CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, epoch INTEGER NOT NULL, window INTEGER NOT NULL, written INTEGER NOT NULL); INSERT OR IGNORE INTO state VALUES(1,0,0,0); CREATE TABLE IF NOT EXISTS leases (owner TEXT PRIMARY KEY, heartbeat INTEGER NOT NULL); PRAGMA user_version=2;');
limits();
});
function size() {
  return ['', '-wal', '-shm'].reduce((sum, suffix) => { try { return sum + fs.statSync(file + suffix).size; } catch { return sum; } }, 0);
}
function permissions() { for (const suffix of ['', '-wal', '-shm']) { try { fs.chmodSync(file + suffix, 0o600); } catch {} } }
function transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch(e) { db.exec('ROLLBACK'); throw e; } }
function heartbeat() {
  db.prepare('INSERT INTO leases VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET heartbeat=excluded.heartbeat').run(workerData.owner, Date.now());
  const stale = db.prepare('SELECT trace_id,data FROM traces WHERE ended_at IS NULL AND (started_at < ? OR owner IN (SELECT owner FROM leases WHERE heartbeat < ?)) LIMIT 256').all(Date.now()-86400000, Date.now()-120000);
  for (const row of stale) { const data=JSON.parse(row.data); data.endedAt=Date.now(); data.status='interrupted'; db.prepare('UPDATE traces SET ended_at=?,status=?,data=? WHERE trace_id=?').run(data.endedAt,data.status,JSON.stringify(data),row.trace_id); }
  db.prepare('DELETE FROM leases WHERE heartbeat < ? AND NOT EXISTS (SELECT 1 FROM traces WHERE traces.owner=leases.owner AND ended_at IS NULL)').run(Date.now()-120000);
}
function remove(ids) {
  for (const row of ids) { db.prepare('DELETE FROM spans WHERE trace_id=?').run(row.trace_id); db.prepare('DELETE FROM traces WHERE trace_id=?').run(row.trace_id); }
}
function allocatedBytes() { return (Number(db.prepare('PRAGMA page_count').get().page_count) - Number(db.prepare('PRAGMA freelist_count').get().freelist_count)) * 4096; }
function counts() {
  const t=db.prepare('SELECT COUNT(*) AS traces FROM traces').get();
  const s=db.prepare('SELECT COUNT(*) AS spans,COALESCE(SUM(bytes),0) AS bytes FROM spans').get();
  const b=db.prepare('SELECT COUNT(*) AS blobs,COALESCE(SUM(compressed_bytes),0) AS blobBytes FROM debug_blobs').get();
  return { ...t,...s,...b };
}
function prune() {
  transaction(() => {
    const expiry = Date.now()-config.local.retentionDays*86400000;
    remove(db.prepare('SELECT trace_id FROM traces WHERE ended_at IS NOT NULL AND started_at < ? LIMIT 1000').all(expiry));
    db.prepare('DELETE FROM debug_blobs WHERE last_used_at < ?').run(expiry);
    for(let i=0;i<10;i++) {
      const c=counts();
      if(c.traces < config.local.maxTraces && c.spans < config.local.maxSpans && c.bytes < (config.local.maxStoreMiB-4)*1048576*0.3 && allocatedBytes() < (config.local.maxStoreMiB-4)*1048576*0.3) break;
      const old=db.prepare('SELECT trace_id FROM traces WHERE ended_at IS NOT NULL ORDER BY started_at LIMIT ?').all(Math.max(1,Math.min(100,Math.ceil(config.local.maxTraces/10))));
      if(!old.length) break;
      remove(old);
    }
    const maxBlobBytes = Math.max(4*1048576, (config.local.maxStoreMiB-4)*1048576*0.45);
    for(let i=0;i<10;i++) {
      const c=counts();
      if(c.blobBytes <= maxBlobBytes) break;
      const oldBlobs=db.prepare('SELECT hash FROM debug_blobs ORDER BY last_used_at ASC LIMIT 200').all();
      if(!oldBlobs.length) break;
      const del=db.prepare('DELETE FROM debug_blobs WHERE hash=?');
      for(const row of oldBlobs) del.run(row.hash);
    }
  });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA incremental_vacuum(16384); PRAGMA wal_checkpoint(TRUNCATE);');
  lastPruned=Date.now();
  permissions();
}
function putBlobs(items) {
  if(!Array.isArray(items) || !items.length) return 0;
  const max=config.local.maxStoreMiB*1048576;
  if(size()>max*0.85) prune();
  if(size()>max-2097152) { dropped+=items.length; return 0; }
  const now=Date.now();
  let stored=0;
  transaction(() => {
    const exists=db.prepare('SELECT 1 FROM debug_blobs WHERE hash=?');
    const touch=db.prepare('UPDATE debug_blobs SET last_used_at=? WHERE hash=?');
    const ins=db.prepare('INSERT OR IGNORE INTO debug_blobs VALUES(?,?,?,?,?,?)');
    for(const item of items) {
      if(!item || typeof item.hash!=='string' || typeof item.content!=='string') continue;
      if(exists.get(item.hash)) { touch.run(now,item.hash); continue; }
      const gz=zlib.gzipSync(Buffer.from(item.content,'utf8'));
      ins.run(item.hash, String(item.kind||'unknown'), Number(item.rawBytes||Buffer.byteLength(item.content)), gz.length, gz, now);
      stored++;
    }
  });
  permissions();
  return stored;
}
function getBlobs(hashes) {
  const result={};
  if(!Array.isArray(hashes) || !hashes.length) return result;
  const query=db.prepare('SELECT hash, data FROM debug_blobs WHERE hash=?');
  const seen=new Set();
  for(const hash of hashes.slice(0, 250)) {
    if(typeof hash!=='string' || seen.has(hash)) continue;
    seen.add(hash);
    const row=query.get(hash);
    if(!row) continue;
    try { result[hash]=zlib.gunzipSync(Buffer.from(row.data)).toString('utf8'); } catch {}
  }
  return result;
}
function put(records, epoch) {
  const max=config.local.maxStoreMiB*1048576;
  const initial=counts();
  if(size()>max*0.75 || initial.traces>=config.local.maxTraces || initial.spans>=config.local.maxSpans || initial.bytes>(max-4194304)*0.4 || allocatedBytes()>(max-4194304)*0.4 || Date.now()-lastPruned>60000) prune();
  if(size()>max-2097152) { paused=true; dropped+=records.length; return; }
  paused=false;
  let acceptedEpoch;
  transaction(() => {
    const state=db.prepare('SELECT * FROM state WHERE id=1').get();
    acceptedEpoch=state.epoch;
    if(epoch !== null && epoch !== state.epoch) { dropped+=records.length; return; }
    const minute=Math.floor(Date.now()/60000);
    let written=minute===state.window ? state.written : 0;
    let c=counts();
    for(const source of records) {
      const r={ ...source, attributes:{ ...source.attributes } };
      const root=!r.parentSpanId || r.attributes['xopc.localRoot']===true;
      if(written>=config.local.maxWriteMiBPerMinute*1048576+65536) { dropped++; continue; }
      let trace=db.prepare('SELECT * FROM traces WHERE trace_id=?').get(r.traceId);
      if(!trace) {
        if(c.traces>=config.local.maxTraces) { dropped++; continue; }
        const a=r.attributes;
        const overview={ ...r, attributes: Object.fromEntries(Object.entries(a).filter(([k]) => !k.endsWith('.input') && !k.endsWith('.output'))) };
        db.prepare('INSERT INTO traces VALUES(?,?,?,?,?,?,?,?,?,NULL)').run(r.traceId,r.startedAt,root?r.endedAt??null:null,root?r.status:'running',a['xopc.conversationId']??null,a['xopc.runId']??null,a['xopc.agentId']??null,workerData.owner,JSON.stringify(overview));
        c.traces++;
        trace=db.prepare('SELECT * FROM traces WHERE trace_id=?').get(r.traceId);
      }
      let text=JSON.stringify(r);
      let bytes=Buffer.byteLength(text);
      const previous=db.prepare('SELECT bytes FROM spans WHERE trace_id=? AND span_id=?').get(r.traceId,r.spanId);
      const total=db.prepare('SELECT COUNT(*) AS n,COALESCE(SUM(bytes),0) AS bytes FROM spans WHERE trace_id=?').get(r.traceId);
      const limited=c.bytes+bytes>(max-4194304)*0.4 || total.bytes+bytes-(previous?.bytes??0)>config.local.maxTraceKiB*1024 || written+bytes*(root?2:1)>config.local.maxWriteMiBPerMinute*1048576;
      if(limited) {
        delete r.attributes['langfuse.observation.input']; delete r.attributes['langfuse.observation.output'];
        r.attributes['xopc.partialReason']='quota'; text=JSON.stringify(r); bytes=Buffer.byteLength(text);
        db.prepare('UPDATE traces SET partial_reason=? WHERE trace_id=?').run('quota',r.traceId);
      }
      if(!previous && (c.spans>=config.local.maxSpans || total.n>=1000 || total.bytes+bytes>config.local.maxTraceKiB*1024) || written+bytes*(root?2:1)>config.local.maxWriteMiBPerMinute*1048576+65536) {
        dropped++; db.prepare('UPDATE traces SET partial_reason=? WHERE trace_id=?').run('quota',r.traceId);
        continue;
      } else {
        db.prepare('INSERT INTO spans VALUES(?,?,?,?) ON CONFLICT(trace_id,span_id) DO UPDATE SET data=excluded.data,bytes=excluded.bytes').run(r.traceId,r.spanId,text,bytes);
        if(!previous) c.spans++;
        written+=bytes*(root?2:1); c.bytes+=bytes-(previous?.bytes??0);
      }
      if(r.attributes['xopc.partialReason']) db.prepare('UPDATE traces SET partial_reason=? WHERE trace_id=?').run(String(r.attributes['xopc.partialReason']),r.traceId);
      if(root) db.prepare('UPDATE traces SET started_at=?,ended_at=?,status=?,data=?,conversation_id=?,run_id=?,agent_id=? WHERE trace_id=?').run(r.startedAt,r.endedAt??null,r.status,text,r.attributes['xopc.conversationId']??null,r.attributes['xopc.runId']??null,r.attributes['xopc.agentId']??null,r.traceId);
    }
    db.prepare('UPDATE state SET window=?,written=? WHERE id=1').run(minute,written);
  });
  permissions();
  return acceptedEpoch;
}
function summarizeTraceSpans(traceId) {
  const stats={
    generations:0, toolCalls:0, toolErrors:0, tokens:0,
    inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0,
    knownCostUsd:0, unknownCostCalls:0, hasIntervention:false, model:undefined,
  };
  for(const value of db.prepare('SELECT data FROM spans WHERE trace_id=?').all(traceId)) {
    const span=JSON.parse(value.data);
    if(span.name==='context.compaction' || span.name==='model.fallback') stats.hasIntervention=true;
    if(span.type==='tool') {
      stats.toolCalls++;
      if(span.status==='error') stats.toolErrors++;
      continue;
    }
    if(span.type!=='generation') continue;
    stats.generations++;
    const inp=Number(span.attributes['gen_ai.usage.input_tokens']||0);
    const out=Number(span.attributes['gen_ai.usage.output_tokens']||0);
    stats.inputTokens+=inp; stats.outputTokens+=out;
    stats.tokens+=inp+out;
    if(!stats.model && typeof span.attributes['gen_ai.request.model']==='string') {
      const sys=typeof span.attributes['gen_ai.system']==='string' ? span.attributes['gen_ai.system']+'/' : '';
      stats.model=sys+span.attributes['gen_ai.request.model'];
    }
    const usageRaw=span.attributes['langfuse.observation.usage_details'];
    if(usageRaw) {
      try {
        const u=JSON.parse(usageRaw);
        stats.cacheReadTokens+=Number(u.cache_read||0);
        stats.cacheWriteTokens+=Number(u.cache_write||0);
      } catch {}
    }
    const intervRaw=span.attributes['xopc.debug.interventions'];
    if(intervRaw) {
      try {
        const iv=JSON.parse(intervRaw);
        if(iv.prunedToolResults>0 || iv.prunedImages>0 || iv.loopWarningInjected || iv.transcriptRepaired || iv.sharedEvidenceChars>0) stats.hasIntervention=true;
      } catch {}
    }
    const cacheRaw=span.attributes['xopc.debug.promptCache'];
    if(cacheRaw) {
      try {
        const pc=JSON.parse(cacheRaw);
        if(Array.isArray(pc.changes) && pc.changes.length>0) stats.hasIntervention=true;
      } catch {}
    }
    const cost=span.attributes['langfuse.observation.cost_details'];
    const total=cost ? JSON.parse(cost).total : undefined;
    if(typeof total==='number') stats.knownCostUsd+=total; else stats.unknownCostCalls++;
  }
  return stats;
}
function list(q) {
  const where=[]; const values=[];
  for(const [key,column] of [['status','status'],['conversationId','conversation_id'],['runId','run_id'],['agentId','agent_id']]) if(q[key]) { where.push(column+'=?'); values.push(q[key]); }
  if(q.from!==undefined) { where.push('started_at>=?'); values.push(q.from); }
  if(q.to!==undefined) { where.push('started_at<?'); values.push(q.to); }
  if(q.cursor) { const [time,id]=q.cursor.split(':'); where.push('(started_at < ? OR (started_at=? AND trace_id<?))'); values.push(Number(time),Number(time),id); }
  const limit=Math.min(100,Math.max(1,q.limit||30));
  const rows=db.prepare('SELECT * FROM traces'+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY started_at DESC,trace_id DESC LIMIT ?').all(...values,limit+1);
  const more=rows.length>limit; const page=rows.slice(0,limit);
  return { traces:page.map(row => { const r=JSON.parse(row.data); delete r.attributes['langfuse.observation.input']; delete r.attributes['langfuse.observation.output']; const s=summarizeTraceSpans(row.trace_id); return {...r,partialReason:row.partial_reason,stats:{generations:s.generations,tokens:s.tokens,knownCostUsd:s.knownCostUsd,unknownCostCalls:s.unknownCostCalls}}; }), nextCursor:more? page.at(-1).started_at+':'+page.at(-1).trace_id:null };
}
function listWorkbench(q) {
  const where=[]; const values=[];
  for(const [key,column] of [['status','status'],['conversationId','conversation_id'],['runId','run_id'],['agentId','agent_id']]) if(q[key]) { where.push(column+'=?'); values.push(q[key]); }
  if(q.from!==undefined) { where.push('started_at>=?'); values.push(q.from); }
  if(q.to!==undefined) { where.push('started_at<?'); values.push(q.to); }
  if(q.cursor) { const [time,id]=q.cursor.split(':'); where.push('(started_at < ? OR (started_at=? AND trace_id<?))'); values.push(Number(time),Number(time),id); }
  const limit=Math.min(100,Math.max(1,q.limit||30));
  const includeAux=q.includeAuxiliary===true;
  const scanLimit=(!includeAux || q.onlyInterventions || q.search) ? Math.min(500, limit*8) : limit+1;
  const rows=db.prepare('SELECT * FROM traces'+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY started_at DESC,trace_id DESC LIMIT ?').all(...values,scanLimit);
  const searchTerm=typeof q.search==='string' ? q.search.trim().toLowerCase() : '';
  const mapped=[];
  for(const row of rows) {
    const r=JSON.parse(row.data);
    delete r.attributes['langfuse.observation.input']; delete r.attributes['langfuse.observation.output'];
    if(!includeAux && r.type!=='agent' && r.name!=='agent.run') continue;
    const stats=summarizeTraceSpans(row.trace_id);
    if(q.onlyInterventions && !stats.hasIntervention && row.status!=='error' && stats.toolErrors===0) continue;
    if(searchTerm) {
      const hay=[r.name, r.traceId, row.run_id, row.conversation_id, row.agent_id, stats.model].filter(Boolean).join(' ').toLowerCase();
      if(!hay.includes(searchTerm)) continue;
    }
    mapped.push({...r,partialReason:row.partial_reason,stats});
    if(mapped.length>limit) break;
  }
  const more=mapped.length>limit; const page=mapped.slice(0,limit);
  return { traces:page, nextCursor:more? page.at(-1).startedAt+':'+page.at(-1).traceId:null };
}
retryStartup(heartbeat); permissions();
const timer=setInterval(() => { try { heartbeat(); prune(); } catch {} },60000); timer.unref();
parentPort.on('message', msg => {
  try {
    let value;
    if(msg.op==='put') value=put(msg.data.records,msg.data.epoch);
    if(msg.op==='putBlobs') value=putBlobs(msg.data);
    if(msg.op==='getBlobs') value=getBlobs(msg.data);
    if(msg.op==='configure') { config=msg.data; limits(); prune(); }
    if(msg.op==='status') value={...counts(),physicalBytes:size(),dropped,paused,lastPruned,epoch:db.prepare('SELECT epoch FROM state WHERE id=1').get().epoch};
    if(msg.op==='list') value=list(msg.data);
    if(msg.op==='listWorkbench') value=listWorkbench(msg.data);
    if(msg.op==='detail') {
      const row=db.prepare('SELECT * FROM traces WHERE trace_id=?').get(msg.data);
      value=row? {trace:{...JSON.parse(row.data),partialReason:row.partial_reason,stats:summarizeTraceSpans(msg.data)},spans:db.prepare('SELECT data FROM spans WHERE trace_id=? ORDER BY json_extract(data,\'$.startedAt\'),span_id LIMIT 1000').all(msg.data).map(x=>JSON.parse(x.data))}:null;
    }
    if(msg.op==='prune') { prune(); value=true; }
    if(msg.op==='clear') { value=transaction(() => { db.exec('DELETE FROM debug_blobs; DELETE FROM spans; DELETE FROM traces; UPDATE state SET epoch=epoch+1 WHERE id=1'); return db.prepare('SELECT epoch FROM state WHERE id=1').get().epoch; }); prune(); }
    parentPort.postMessage({id:msg.id,value});
  } catch(error) { parentPort.postMessage({id:msg.id,error:'Trace storage operation failed: '+String(error.message).slice(0,200)}); }
});
`;
