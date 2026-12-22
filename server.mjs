// 工厂测试记录系统 - 服务端
// 数据层抽象：默认本地 JSON 文件存储（本地联调），配置 DATABASE_URL 后切换为 PostgreSQL。
// pg 驱动仅在 DATABASE_URL 配置时动态 require，本地无依赖也能跑。
// 鉴权：环境变量 AUTH_TOKEN；未配置时本地开发不鉴权，线上必须配置。
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('./public/', import.meta.url));
const here = fileURLToPath(new URL('./', import.meta.url));
const PORT = Number(process.env.PORT || 8000);
const AUTH_TOKEN = process.env.AUTH_TOKEN || '';           // 线上务必配置
const DATABASE_URL = process.env.DATABASE_URL || '';       // 配置则启用 pg
const DATA_FILE = process.env.DATA_FILE || path.join(os.tmpdir(), 'factory-test-data.json');

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

/* ============================== 数据层 ============================== */
// 内存镜像 + 持久化：默认写 DATA_FILE（本地联调）；配置 DATABASE_URL 后写 PostgreSQL。
// pg 模式下：启动时从库全量加载到内存，写操作后异步全量同步回库（单实例，事务包裹）。
const defaultDb = {
  products: [], test_items: [], product_test_items: [],
  product_instances: [], records: [], record_values: [],
  seq: { products: 0, test_items: 0, product_instances: 0, records: 0, record_values: 0 },
};
let db;
let storageMode = 'file';
let pgClient = null;

function loadDb() {
  try {
    const obj = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return { ...defaultDb, ...obj, seq: { ...defaultDb.seq, ...(obj.seq || {}) } };
  } catch { return JSON.parse(JSON.stringify(defaultDb)); }
}

// pg 行归一化：Date → ISO 字符串，保持与文件模式一致的字段形态
function normalizeRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out;
}

async function initDb() {
  if (DATABASE_URL) {
    const { Client } = require('pg');
    // 连接串可带 ?sslmode=require 控制 SSL
    pgClient = new Client({ connectionString: DATABASE_URL });
    await pgClient.connect();
    // 建表（IF NOT EXISTS，幂等）
    const schema = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');
    await pgClient.query(schema);
    // 全量加载到内存
    const mem = { ...defaultDb, seq: { ...defaultDb.seq } };
    const tables = ['products', 'test_items', 'product_test_items', 'product_instances', 'records', 'record_values'];
    for (const t of tables) {
      const r = await pgClient.query(`SELECT * FROM ${t}`);
      mem[t] = r.rows.map(normalizeRow);
    }
    for (const t of Object.keys(mem.seq)) {
      mem.seq[t] = mem[t].reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
    }
    db = mem;
    storageMode = 'pg';
    console.log(`[db] PostgreSQL connected, loaded ${tables.map(t => `${t}=${mem[t].length}`).join(', ')}`);
  } else {
    db = loadDb();
    storageMode = 'file';
  }
}

// 全量同步内存 → pg（事务：先 truncate 子表，再从父表插入）
let syncing = false;
let syncPending = false;
async function syncToPg() {
  if (!pgClient || syncing) { if (pgClient) syncPending = true; return; }
  syncing = true;
  try {
    await pgClient.query('BEGIN');
    // truncate 顺序：子 → 父
    const order = ['record_values', 'records', 'product_test_items', 'product_instances', 'test_items', 'products'];
    for (const tbl of order) await pgClient.query(`TRUNCATE TABLE ${tbl} RESTART IDENTITY CASCADE`);
    // 插入顺序：父 → 子（反序）
    for (const tbl of order.slice().reverse()) {
      const rows = db[tbl] || [];
      if (!rows.length) continue;
      const cols = Object.keys(rows[0]);
      const placeholders = rows.map((_, i) =>
        `(${cols.map((_, j) => `$${i * cols.length + j + 1}`).join(',')})`
      ).join(',');
      const vals = rows.flatMap(r => cols.map(c => r[c]));
      await pgClient.query(`INSERT INTO ${tbl} (${cols.join(',')}) VALUES ${placeholders}`, vals);
    }
    await pgClient.query('COMMIT');
  } catch (e) {
    try { await pgClient.query('ROLLBACK'); } catch { /* noop */ }
    console.error('[db] syncToPg error:', e.message);
  } finally {
    syncing = false;
    if (syncPending) { syncPending = false; syncToPg(); }
  }
}

let writeQueued = false;
function persist() {
  if (writeQueued) return;
  writeQueued = true;
  setImmediate(() => {
    writeQueued = false;
    if (storageMode === 'pg') {
      syncToPg();
    } else {
      const tmp = DATA_FILE + '.tmp';
      try {
        fs.writeFileSync(tmp, JSON.stringify(db), 'utf8');
        fs.renameSync(tmp, DATA_FILE);
      } catch { /* 写入失败不影响运行，内存数据仍在 */ }
    }
  });
}
function nextId(table) { db.seq[table] = (db.seq[table] || 0) + 1; return db.seq[table]; }
function nowIso() { return new Date().toISOString(); }

/* ============================== HTTP 工具 ============================== */
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 5_000_000) reject(new Error('body too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function checkAuth(req, res) {
  if (!AUTH_TOKEN) return true; // 本地未配置则放行
  const token = req.headers['x-auth-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token !== AUTH_TOKEN) { sendJson(res, 401, { error: 'unauthorized' }); return false; }
  return true;
}

/* ============================== API 路由 ============================== */
async function handleApi(req, res, pathname, method, query) {
  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, mode: AUTH_TOKEN ? 'auth' : 'open', storage: storageMode });
  }
  // 写操作需要鉴权
  if (method !== 'GET' && !checkAuth(req, res)) return;

  // ---- 产品型号 ----
  if (pathname === '/api/products' && method === 'GET') {
    return sendJson(res, 200, db.products);
  }
  if (pathname === '/api/products' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'name required' });
    if (db.products.some(p => p.name === name)) return sendJson(res, 409, { error: 'name exists' });
    const item = { id: nextId('products'), name, created_at: nowIso(), updated_at: nowIso() };
    db.products.push(item); persist();
    return sendJson(res, 201, item);
  }
  const prodMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (prodMatch) {
    const id = Number(prodMatch[1]);
    const idx = db.products.findIndex(p => p.id === id);
    if (idx < 0) return sendJson(res, 404, { error: 'not found' });
    if (method === 'PUT') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'name required' });
      if (db.products.some(p => p.name === name && p.id !== id)) return sendJson(res, 409, { error: 'name exists' });
      db.products[idx].name = name; db.products[idx].updated_at = nowIso(); persist();
      return sendJson(res, 200, db.products[idx]);
    }
    if (method === 'DELETE') {
      db.products.splice(idx, 1);
      db.product_test_items = db.product_test_items.filter(r => r.product_id !== id);
      persist();
      return sendJson(res, 204, {});
    }
  }
  // 某产品的测试项（读取 / 设置）
  const ptiMatch = pathname.match(/^\/api\/products\/(\d+)\/test-items$/);
  if (ptiMatch) {
    const pid = Number(ptiMatch[1]);
    if (!db.products.some(p => p.id === pid)) return sendJson(res, 404, { error: 'product not found' });
    if (method === 'GET') {
      const ids = db.product_test_items.filter(r => r.product_id === pid).sort((a, b) => a.sort_order - b.sort_order).map(r => r.test_item_id);
      return sendJson(res, 200, db.test_items.filter(t => ids.includes(t.id)));
    }
    if (method === 'PUT') {
      const body = await readBody(req);
      const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [];
      db.product_test_items = db.product_test_items.filter(r => r.product_id !== pid);
      ids.forEach((tid, i) => { if (db.test_items.some(t => t.id === tid)) db.product_test_items.push({ product_id: pid, test_item_id: tid, sort_order: i }); });
      persist();
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---- 测试项目 ----
  if (pathname === '/api/test-items' && method === 'GET') return sendJson(res, 200, db.test_items);
  if (pathname === '/api/test-items' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'name required' });
    const modes = ['serial', 'scan', 'keyboard', 'manual'];
    const input_mode = modes.includes(body.input_mode) ? body.input_mode : 'serial';
    const item = {
      id: nextId('test_items'), name,
      unit: body.unit || null,
      spec_min: body.spec_min == null ? null : Number(body.spec_min),
      spec_max: body.spec_max == null ? null : Number(body.spec_max),
      input_mode, created_at: nowIso(), updated_at: nowIso(),
    };
    db.test_items.push(item); persist();
    return sendJson(res, 201, item);
  }
  const tiMatch = pathname.match(/^\/api\/test-items\/(\d+)$/);
  if (tiMatch) {
    const id = Number(tiMatch[1]);
    const idx = db.test_items.findIndex(t => t.id === id);
    if (idx < 0) return sendJson(res, 404, { error: 'not found' });
    if (method === 'PUT') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'name required' });
      const modes = ['serial', 'scan', 'keyboard', 'manual'];
      Object.assign(db.test_items[idx], {
        name,
        unit: body.unit == null ? db.test_items[idx].unit : body.unit,
        spec_min: body.spec_min == null ? db.test_items[idx].spec_min : Number(body.spec_min),
        spec_max: body.spec_max == null ? db.test_items[idx].spec_max : Number(body.spec_max),
        input_mode: modes.includes(body.input_mode) ? body.input_mode : db.test_items[idx].input_mode,
        updated_at: nowIso(),
      });
      persist();
      return sendJson(res, 200, db.test_items[idx]);
    }
    if (method === 'DELETE') {
      db.test_items.splice(idx, 1);
      db.product_test_items = db.product_test_items.filter(r => r.test_item_id !== id);
      persist();
      return sendJson(res, 204, {});
    }
  }

  // ---- 产品实例（SN ↔ 内部ID） ----
  if (pathname === '/api/instances' && method === 'GET') {
    const sn = query.get('sn');
    if (!sn) return sendJson(res, 400, { error: 'sn required' });
    const inst = db.product_instances.find(i => i.sn === sn);
    if (!inst) return sendJson(res, 404, { error: 'sn not found' });
    return sendJson(res, 200, inst);
  }
  if (pathname === '/api/instances' && method === 'POST') {
    const body = await readBody(req);
    const sn = String(body.sn || '').trim();
    const product_id = Number(body.product_id);
    if (!sn || !product_id) return sendJson(res, 400, { error: 'sn and product_id required' });
    if (!db.products.some(p => p.id === product_id)) return sendJson(res, 404, { error: 'product not found' });
    let inst = db.product_instances.find(i => i.sn === sn);
    if (inst) return sendJson(res, 200, inst); // 已存在则返回
    inst = { id: nextId('product_instances'), product_id, sn, created_at: nowIso() };
    db.product_instances.push(inst); persist();
    return sendJson(res, 201, inst);
  }

  // ---- 测试记录：上传 ----
  if (pathname === '/api/records' && method === 'POST') {
    const body = await readBody(req);
    const product_id = Number(body.product_id);
    if (!product_id) return sendJson(res, 400, { error: 'product_id required' });
    if (!db.products.some(p => p.id === product_id)) return sendJson(res, 404, { error: 'product not found' });
    const values = Array.isArray(body.values) ? body.values : [];
    if (values.length === 0) return sendJson(res, 400, { error: 'values required' });
    // 解析产品实例（可选）
    let product_instance_id = null;
    if (body.product_instance_id) product_instance_id = Number(body.product_instance_id);
    else if (body.sn) {
      let inst = db.product_instances.find(i => i.sn === body.sn);
      if (!inst) {
        // SN 未注册：默认自动建档（AUTO_REGISTER_SN=false 时拒绝）
        if (process.env.AUTO_REGISTER_SN === 'false') return sendJson(res, 404, { error: 'sn not registered' });
        inst = { id: nextId('product_instances'), product_id, sn: body.sn, created_at: nowIso() };
        db.product_instances.push(inst);
      }
      product_instance_id = inst.id;
    }
    // 时间戳以后端服务器时间为准
    const tested_at = nowIso();
    const record = {
      id: nextId('records'), product_id, product_instance_id,
      device_id: body.device_id || null, source: body.source || 'manual',
      tested_at, uploaded_at: tested_at,
    };
    db.records.push(record);
    for (const v of values) {
      const tid = Number(v.test_item_id);
      if (!db.test_items.some(t => t.id === tid)) continue;
      db.record_values.push({
        id: nextId('record_values'), record_id: record.id, test_item_id: tid,
        value: v.value == null ? null : String(v.value),
        result: v.result === 'FAIL' ? 'FAIL' : 'PASS',
      });
    }
    persist();
    return sendJson(res, 201, { ...record, value_count: values.length });
  }

  // ---- 测试记录：查询 ----
  if (pathname === '/api/records' && method === 'GET') {
    return queryRecords(res, query, false);
  }
  if (pathname === '/api/records.csv' && method === 'GET') {
    return queryRecords(res, query, true);
  }

  return sendJson(res, 404, { error: 'not found' });
}

function queryRecords(res, query, asCsv) {
  const from = query.get('from'); const to = query.get('to');
  const product_id = query.get('product_id'); const test_item_id = query.get('test_item_id');
  const sn = query.get('sn'); const result = query.get('result');
  const page = Math.max(1, Number(query.get('page') || 1));
  const pageSize = Math.min(500, Math.max(1, Number(query.get('pageSize') || 50)));

  let recs = db.records.slice();
  if (from) recs = recs.filter(r => r.tested_at >= from);
  if (to) recs = recs.filter(r => r.tested_at <= (to.length === 10 ? to + 'T23:59:59' : to));
  if (product_id) recs = recs.filter(r => r.product_id === Number(product_id));
  if (sn) {
    const instIds = db.product_instances.filter(i => i.sn.includes(sn)).map(i => i.id);
    recs = recs.filter(r => instIds.includes(r.product_instance_id));
  }
  // 按测试项/结果过滤
  if (test_item_id || result) {
    const wantItem = test_item_id ? Number(test_item_id) : null;
    recs = recs.filter(r => {
      const vs = db.record_values.filter(v => v.record_id === r.id);
      return vs.some(v => (!wantItem || v.test_item_id === wantItem) && (!result || v.result === result));
    });
  }
  recs.sort((a, b) => (a.tested_at < b.tested_at ? 1 : -1));
  const total = recs.length;

  // 关联名称
  const nameOf = (arr, id) => (arr.find(x => x.id === id) || {}).name;
  const rows = recs.map(r => {
    const inst = db.product_instances.find(i => i.id === r.product_instance_id);
    const vs = db.record_values.filter(v => v.record_id === r.id);
    const fail = vs.some(v => v.result === 'FAIL');
    return {
      id: r.id, tested_at: r.tested_at,
      product: nameOf(db.products, r.product_id),
      sn: inst ? inst.sn : '', device_id: r.device_id || '', source: r.source || '',
      result: fail ? 'FAIL' : 'PASS',
      values: vs.map(v => ({ test_item: nameOf(db.test_items, v.test_item_id), value: v.value, result: v.result })),
    };
  });

  if (asCsv) {
    const esc = s => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;
    const lines = ['时间,产品型号,SN,设备ID,来源,总结果,测试项,数值,项结果'];
    for (const r of rows) {
      if (r.values.length === 0) lines.push([r.tested_at, r.product, r.sn, r.device_id, r.source, r.result, '', '', ''].map(esc).join(','));
      for (const v of r.values) lines.push([r.tested_at, r.product, r.sn, r.device_id, r.source, r.result, v.test_item, v.value, v.result].map(esc).join(','));
    }
    const body = '\uFEFF' + lines.join('\r\n'); // BOM + CRLF，Excel 友好
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="records.csv"' });
    return res.end(body);
  }
  const start = (page - 1) * pageSize;
  return sendJson(res, 200, { total, page, pageSize, rows: rows.slice(start, start + pageSize) });
}

/* ============================== 静态文件 ============================== */
async function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  try {
    if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').some(p => p === '..')) { res.writeHead(403).end(); return; }
    let filename = path.resolve(root, `.${pathname}`);
    if (filename !== path.resolve(root) && !filename.startsWith(root)) { res.writeHead(403).end(); return; }
    let info = await stat(filename);
    if (info.isDirectory()) { filename = path.join(filename, 'index.html'); info = await stat(filename); }
    if (!info.isFile()) { res.writeHead(404).end(); return; }
    const etag = `"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': mime[path.extname(filename).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'public, max-age=0, must-revalidate', 'X-Content-Type-Options': 'nosniff', ETag: etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers).end(); return; }
    headers['Content-Length'] = info.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD' || info.size === 0) res.end();
    else pipeline(createReadStream(filename), res, () => {});
  } catch (e) { res.writeHead(['ENOENT', 'ENOTDIR'].includes(e.code) ? 404 : 500).end(); }
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  const u = new URL(url, `http://${req.headers.host}`);
  const pathname = decodeURIComponent(u.pathname);
  if (pathname.startsWith('/api/')) {
    try { await handleApi(req, res, pathname, req.method, u.searchParams); }
    catch (e) { sendJson(res, e.message === 'body too large' ? 413 : 400, { error: e.message }); }
    return;
  }
  serveStatic(req, res, pathname);
});

initDb().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`factory-test server listening on ${server.address().port} (storage: ${storageMode}, auth: ${AUTH_TOKEN ? 'on' : 'off'})`);
  });
}).catch(e => {
  console.error('initDb failed:', e);
  process.exit(1);
});
