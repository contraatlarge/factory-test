/* 工厂测试记录系统 - 前端逻辑 */
const $ = id => document.getElementById(id);
const cfg = {
  get api() { return localStorage.getItem('ft_api') || ''; },
  get token() { return localStorage.getItem('ft_token') || ''; },
};
let serialPort = null, serialReader = null, serialBuf = '', keepReading = false;
let backupDirHandle = null;       // File System Access 目录句柄
let currentProductItems = [];     // 当前产品的测试项清单
let currentValues = {};           // {testItemId: {value, result}}
let currentSn = '';
const MODE_LABEL = { serial: '串口', scan: '扫码', keyboard: '按键', manual: '手填' };

/* ---------------- 通用 ---------------- */
function toast(msg, ms = 2500) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms);
}
async function api(method, path, body) {
  const url = (cfg.api || '') + path;
  const opt = { method, headers: {} };
  if (body != null) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  if (cfg.token) opt.headers['X-Auth-Token'] = cfg.token;
  const res = await fetch(url, opt);
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { _raw: text }; }
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
function fmtTime(s) { return s ? s.replace('T', ' ').slice(0, 19) : ''; }

/* ---------------- Tab 切换 ---------------- */
document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.pane').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); $('tab-' + b.dataset.tab).classList.add('active');
  if (b.dataset.tab === 'manage') loadManage();
  if (b.dataset.tab === 'query') loadQueryOptions();
});

/* ---------------- 数据管理 ---------------- */
async function loadManage() {
  const [prods, items] = await Promise.all([api('GET', '/api/products'), api('GET', '/api/test-items')]);
  $('productList').innerHTML = prods.map(p => `<li><input value="${esc(p.name)}" data-id="${p.id}"><button class="btn sm" data-act="saveP" data-id="${p.id}">改</button><button class="btn sm" data-act="delP" data-id="${p.id}">删</button></li>`).join('');
  $('itemList').innerHTML = items.map(t => `<li><input value="${esc(t.name)}" data-id="${t.id}"><input value="${esc(t.unit || '')}" placeholder="单位" style="width:80px" data-unit="${t.id}"><select data-mode="${t.id}">${['serial','scan','keyboard','manual'].map(m => `<option value="${m}" ${t.input_mode === m ? 'selected' : ''}>${MODE_LABEL[m]}</option>`).join('')}</select><button class="btn sm" data-act="saveI" data-id="${t.id}">改</button><button class="btn sm" data-act="delI" data-id="${t.id}">删</button></li>`).join('');
  $('cfgProduct').innerHTML = prods.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (prods.length) loadCfgItems();
}
$('productList').onclick = async e => {
  const id = Number(e.target.dataset.id);
  if (e.target.dataset.act === 'delP') { if (confirm('删除该型号？其测试配置也会清除')) { await api('DELETE', '/api/products/' + id); loadManage(); toast('已删除'); } }
  if (e.target.dataset.act === 'saveP') { const name = document.querySelector(`input[data-id="${id}"]`).value.trim(); await api('PUT', '/api/products/' + id, { name }); toast('已保存'); }
};
$('itemList').onclick = async e => {
  const id = Number(e.target.dataset.id);
  if (e.target.dataset.act === 'delI') { if (confirm('删除该测试项目？')) { await api('DELETE', '/api/test-items/' + id); loadManage(); toast('已删除'); } }
  if (e.target.dataset.act === 'saveI') {
    const name = document.querySelector(`input[data-id="${id}"]`).value.trim();
    const unit = document.querySelector(`input[data-unit="${id}"]`).value.trim();
    const input_mode = document.querySelector(`select[data-mode="${id}"]`).value;
    await api('PUT', '/api/test-items/' + id, { name, unit: unit || null, input_mode }); toast('已保存');
  }
};
$('addProduct').onclick = async () => { const name = $('newProduct').value.trim(); if (!name) return; await api('POST', '/api/products', { name }); $('newProduct').value = ''; loadManage(); toast('已添加'); };
$('addItem').onclick = async () => {
  const name = $('newItem').value.trim(); if (!name) return;
  await api('POST', '/api/test-items', { name, unit: $('newItemUnit').value.trim() || null, input_mode: $('newItemMode').value });
  $('newItem').value = ''; $('newItemUnit').value = ''; toast('已添加'); loadManage();
};
$('cfgProduct').onchange = loadCfgItems;
async function loadCfgItems() {
  const pid = $('cfgProduct').value; if (!pid) return;
  const [all, sel] = await Promise.all([api('GET', '/api/test-items'), api('GET', '/api/products/' + pid + '/test-items')]);
  const selIds = new Set(sel.map(s => s.id));
  $('cfgItems').innerHTML = all.map(t => `<label><input type="checkbox" value="${t.id}" ${selIds.has(t.id) ? 'checked' : ''}>${esc(t.name)}（${MODE_LABEL[t.input_mode]}）</label>`).join('');
}
$('saveCfg').onclick = async () => {
  const pid = $('cfgProduct').value; if (!pid) return;
  const ids = [...document.querySelectorAll('#cfgItems input:checked')].map(c => Number(c.value));
  await api('PUT', '/api/products/' + pid + '/test-items', { ids }); toast('配置已保存');
};

/* ---------------- 测试台 ---------------- */
async function loadProducts() {
  const prods = await api('GET', '/api/products');
  $('productSelect').innerHTML = prods.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (prods.length) loadProductItems();
}
$('productSelect').onchange = loadProductItems;
$('refreshItems').onclick = loadProductItems;
async function loadProductItems() {
  const pid = $('productSelect').value; if (!pid) { $('itemHint').textContent = '请先在「数据管理」添加产品型号'; return; }
  currentProductItems = await api('GET', '/api/products/' + pid + '/test-items');
  currentValues = {};
  if (!currentProductItems.length) { $('itemHint').textContent = '该产品暂无测试项，请在「数据管理」配置'; $('testBody').innerHTML = ''; return; }
  $('itemHint').textContent = `共 ${currentProductItems.length} 项测试`;
  renderTestRows();
}
function renderTestRows() {
  $('testBody').innerHTML = currentProductItems.map(t => {
    const spec = (t.spec_min != null || t.spec_max != null) ? `${t.spec_min ?? '-'} ~ ${t.spec_max ?? '-'} ${t.unit || ''}`.trim() : '-';
    let ctrl = '';
    if (t.input_mode === 'serial') ctrl = `<input data-v="${t.id}" placeholder="等待串口数据…" readonly>`;
    else if (t.input_mode === 'scan') ctrl = `<input data-v="${t.id}" placeholder="扫码枪扫描后填入">`;
    else if (t.input_mode === 'manual') ctrl = `<input data-v="${t.id}" placeholder="手填数值">`;
    else ctrl = `<span class="hint">按 F1=PASS / F2=FAIL</span>`;
    return `<tr data-item="${t.id}"><td>${esc(t.name)}</td><td>${MODE_LABEL[t.input_mode]}</td><td>${spec}</td><td>${ctrl}</td><td class="r-cell" data-r="${t.id}">待判定</td><td><button class="btn sm" data-reset="${t.id}">重测</button></td></tr>`;
  }).join('');
  // 绑定手填/扫码输入
  document.querySelectorAll('#testBody input[data-v]').forEach(inp => inp.oninput = () => {
    const id = Number(inp.dataset.v); currentValues[id] = currentValues[id] || {}; currentValues[id].value = inp.value;
    if (inp.value) judgeById(id);
  });
  document.querySelectorAll('#testBody button[data-reset]').forEach(b => b.onclick = () => resetItem(Number(b.dataset.reset)));
}
function judgeById(id) {
  const item = currentProductItems.find(t => t.id === id); if (!item) return;
  const v = currentValues[id]; if (!v) return;
  let result = 'PASS';
  if (item.input_mode !== 'keyboard' && v.value != null && v.value !== '') {
    const num = parseFloat(v.value);
    if (!isNaN(num)) {
      if (item.spec_min != null && num < item.spec_min) result = 'FAIL';
      if (item.spec_max != null && num > item.spec_max) result = 'FAIL';
    }
  }
  v.result = v.result || result;
  const cell = document.querySelector(`.r-cell[data-r="${id}"]`);
  if (cell) { cell.textContent = v.result; cell.className = 'r-cell ' + (v.result === 'PASS' ? 'result-pass' : 'result-fail'); }
}
function resetItem(id) {
  delete currentValues[id];
  const inp = document.querySelector(`input[data-v="${id}"]`); if (inp) inp.value = '';
  const cell = document.querySelector(`.r-cell[data-r="${id}"]`); if (cell) { cell.textContent = '待判定'; cell.className = 'r-cell'; }
}

/* SN 扫码 */
$('snInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const sn = $('snInput').value.trim(); if (!sn) return;
    currentSn = sn; $('snPill').textContent = 'SN: ' + sn; $('snPill').className = 'pill ok';
    $('snInput').value = ''; $('snInput').focus();
    toast('已扫码：' + sn + '，开始测试');
  }
});
$('clearSn').onclick = () => { currentSn = ''; $('snPill').textContent = '未扫码'; $('snPill').className = 'pill'; $('snInput').focus(); };

/* 全局按键：F1=PASS F2=FAIL（keyboard 项） */
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.target.id !== 'snInput') return;
  if (e.key === 'F1') { e.preventDefault(); markNextKeyboard('PASS'); }
  if (e.key === 'F2') { e.preventDefault(); markNextKeyboard('FAIL'); }
});
function markNextKeyboard(result) {
  const kbItems = currentProductItems.filter(t => t.input_mode === 'keyboard');
  const next = kbItems.find(t => !currentValues[t.id]);
  if (!next) { toast('没有待判定的按键项'); return; }
  currentValues[next.id] = { value: '', result }; judgeById(next.id);
  toast(`${next.name}：${result}`);
}

/* Web Serial */
$('connectSerial').onclick = async () => {
  if (!('serial' in navigator)) { toast('当前浏览器不支持 Web Serial，请用 Chrome/Edge', 4000); return; }
  try {
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: Number($('baudRate').value) });
    $('connStatus').textContent = '串口已连接'; $('connStatus').style.color = '#a5f3fc';
    $('connectSerial').disabled = true; $('disconnectSerial').disabled = false; $('baudRate').disabled = true;
    keepReading = true;
    readSerialLoop();
    toast('串口已连接');
  } catch (err) { toast('连接失败：' + err.message, 4000); }
};
$('disconnectSerial').onclick = async () => {
  keepReading = false;
  // 1. 先取消读取：让正在 await 的 read() 立即退出，finally 中释放锁
  if (serialReader) { try { await Promise.race([serialReader.cancel(), waitMs(1500)]); } catch {} }
  // 2. 锁释放后再关端口；带超时兜底，避免底层竞态永久挂起卡死页面
  if (serialPort) { try { await Promise.race([serialPort.close(), waitMs(1500)]); } catch {} }
  serialPort = null; serialReader = null;
  $('connStatus').textContent = '未连接'; $('connStatus').style.color = '';
  $('connectSerial').disabled = false; $('disconnectSerial').disabled = true; $('baudRate').disabled = false;
  toast('串口已断开');
};
function waitMs(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }
async function readSerialLoop() {
  const decoder = new TextDecoder();
  while (serialPort && serialPort.readable && keepReading) {
    try {
      serialReader = serialPort.readable.getReader();
      while (keepReading) {
        const { value, done } = await serialReader.read();
        if (done || !keepReading) break;
        serialBuf += decoder.decode(value, { stream: true });
        $('serialRaw').textContent = serialBuf.slice(-500);
        let nl; while ((nl = serialBuf.indexOf('\n')) >= 0) {
          const line = serialBuf.slice(0, nl).trim(); serialBuf = serialBuf.slice(nl + 1);
          if (line) parseSerialLine(line);
        }
      }
    } catch (err) { /* 断开时 cancel 触发，属正常 */ }
    finally { if (serialReader) { try { serialReader.releaseLock(); } catch {} serialReader = null; } }
  }
}
/* 默认解析规则：文本行 key=value / key:value，匹配测试项名 */
function parseSerialLine(line) {
  // 尝试 key=value 或 key:value 对
  const pairs = line.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  for (const p of pairs) {
    const m = p.match(/^(.+?)[=:](.+)$/); if (!m) continue;
    const key = m[1].trim().toLowerCase(); const val = m[2].trim();
    const item = currentProductItems.find(t => t.input_mode === 'serial' && t.name.toLowerCase() === key);
    if (item) {
      currentValues[item.id] = { value: val, result: 'PASS' };
      const inp = document.querySelector(`input[data-v="${item.id}"]`); if (inp) inp.value = val;
      judgeById(item.id);
    }
  }
}

/* 提交记录 */
$('submitRecord').onclick = async () => {
  const pid = Number($('productSelect').value); if (!pid) return toast('请选择产品型号');
  const values = [];
  for (const t of currentProductItems) {
    const v = currentValues[t.id];
    if (!v || v.result == null) return toast(`请先完成「${t.name}」的测试`);
    values.push({ test_item_id: t.id, value: v.value || '', result: v.result });
  }
  const payload = { product_id: pid, device_id: $('deviceId').value.trim() || null, source: currentSn ? 'scan' : 'serial', values };
  if (currentSn) payload.sn = currentSn;
  try {
    const rec = await api('POST', '/api/records', payload);
    // 本地备份
    await backupRecord({ ...rec, values, sn: currentSn });
    toast('已保存（id=' + rec.id + '），自动进入下一个', 3500);
    // 重置进入下一个产品
    currentSn = ''; $('snPill').textContent = '未扫码'; $('snPill').className = 'pill';
    currentValues = {}; renderTestRows(); $('snInput').focus();
  } catch (err) { toast('保存失败：' + err.message, 4000); }
};
$('resetForm').onclick = () => { currentValues = {}; renderTestRows(); toast('已重置'); };

/* 本地备份（File System Access API） */
$('pickBackupDir').onclick = async () => {
  if (!('showDirectoryPicker' in window)) { toast('当前浏览器不支持文件夹选择，请用 Chrome/Edge', 4000); return; }
  try {
    backupDirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    $('backupDirStatus').textContent = backupDirHandle.name; $('backupDirStatus').className = 'pill ok';
    toast('备份文件夹已选择：' + backupDirHandle.name);
  } catch (err) { /* 用户取消 */ }
};
async function backupRecord(rec) {
  if (!backupDirHandle) return; // 未选择则跳过，不阻塞上传
  try {
    const day = new Date().toISOString().slice(0, 10);
    const fh = await backupDirHandle.getFileHandle('records_' + day + '.jsonl', { create: true });
    const writable = await fh.createWritable({ keepExistingData: true });
    await writable.seek((await fh.getFile()).size);
    await writable.write(JSON.stringify(rec) + '\n');
    await writable.close();
  } catch (err) { console.warn('backup failed', err); }
}

/* ---------------- 查询统计 ---------------- */
async function loadQueryOptions() {
  const [prods, items] = await Promise.all([api('GET', '/api/products'), api('GET', '/api/test-items')]);
  $('qProduct').innerHTML = '<option value="">全部</option>' + prods.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  $('qItem').innerHTML = '<option value="">全部</option>' + items.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
}
let qPage = 1, qView = 'flat', gPage = 1, _cacheRows = null, _cacheTotal = 0;
$('qSearch').onclick = () => { qPage = 1; gPage = 1; runQuery(); };
$('qView').onchange = () => { qView = $('qView').value; qPage = 1; gPage = 1; runQuery(); };
$('qExport').onclick = () => {
  const p = new URLSearchParams(buildQParams()).toString();
  window.open((cfg.api || '') + '/api/records.csv?' + p, '_blank');
};
function buildQParams() {
  const p = {};
  if ($('qFrom').value) p.from = $('qFrom').value;
  if ($('qTo').value) p.to = $('qTo').value;
  if ($('qProduct').value) p.product_id = $('qProduct').value;
  if ($('qItem').value) p.test_item_id = $('qItem').value;
  if ($('qResult').value) p.result = $('qResult').value;
  if ($('qSn').value) p.sn = $('qSn').value;
  return p;
}
async function runQuery() {
  const pageSize = qView === 'group' ? 500 : 50;
  const params = new URLSearchParams({ ...buildQParams(), page: qPage, pageSize });
  const data = await api('GET', '/api/records?' + params.toString());
  _cacheRows = data.rows; _cacheTotal = data.total;
  if (qView === 'group') { renderGrouped(); return; }
  const pass = data.rows.filter(r => r.result === 'PASS').length;
  $('qSummary').textContent = `共 ${data.total} 条，本页 ${data.rows.length} 条，PASS ${data.rows.length ? pass : 0} / FAIL ${data.rows.length ? data.rows.length - pass : 0}`;
  $('qBody').innerHTML = data.rows.map(r => `<tr><td>${fmtTime(r.tested_at)}</td><td>${esc(r.product)}</td><td>${esc(r.sn)}</td><td>${esc(r.device_id)}</td><td>${esc(r.source)}</td><td class="${r.result === 'PASS' ? 'result-pass' : 'result-fail'}">${r.result}</td><td>${r.values.map(v => `${esc(v.test_item)}=${esc(v.value)}[${v.result}]`).join('；')}</td></tr>`).join('') || '<tr><td colspan="7" style="text-align:center;color:#888">无数据</td></tr>';
  const pages = Math.ceil(data.total / 50);
  $('qPager').innerHTML = `<button class="btn sm" ${qPage <= 1 ? 'disabled' : ''} onclick="window._qp(${qPage - 1})">上一页</button> 第 ${qPage}/${pages || 1} 页 <button class="btn sm" ${qPage >= pages ? 'disabled' : ''} onclick="window._qp(${qPage + 1})">下一页</button>`;
}
function renderGrouped() {
  const rows = _cacheRows || [];
  const map = new Map();
  for (const r of rows) {
    const key = r.sn || ('id:' + r.product_instance_id);
    if (!map.has(key)) map.set(key, { sn: r.sn, product: r.product, records: [] });
    map.get(key).records.push(r);
  }
  const groups = [...map.values()];
  for (const g of groups) g.records.sort((a, b) => new Date(a.tested_at) - new Date(b.tested_at));
  groups.sort((a, b) => new Date(b.records[b.records.length - 1].tested_at) - new Date(a.records[a.records.length - 1].tested_at));
  const gSize = 25;
  const pages = Math.ceil(groups.length / gSize);
  if (gPage > pages) gPage = Math.max(1, pages);
  const slice = groups.slice((gPage - 1) * gSize, gPage * gSize);
  let passGroups = 0;
  for (const g of groups) if (g.records.every(r => r.result === 'PASS')) passGroups++;
  $('qSummary').textContent = `共 ${groups.length} 个产品 / ${_cacheTotal} 条记录${_cacheTotal > 500 ? '（分组基于最近 500 条匹配记录）' : ''}，全 PASS ${passGroups}，含 FAIL ${groups.length - passGroups}`;
  let html = '';
  for (const g of slice) {
    const anyFail = g.records.some(r => r.result !== 'PASS');
    const devices = [...new Set(g.records.map(r => r.device_id).filter(Boolean))].join(' / ');
    html += `<tr class="group-head"><td colspan="7"><b>${esc(g.sn)}</b> · ${esc(g.product)} · ${g.records.length} 条记录 · 工位：${esc(devices)} · <span class="${anyFail ? 'result-fail' : 'result-pass'}">${anyFail ? '含 FAIL' : '全 PASS'}</span></td></tr>`;
    for (const r of g.records) {
      html += `<tr><td>${fmtTime(r.tested_at)}</td><td>${esc(r.product)}</td><td>${esc(r.sn)}</td><td>${esc(r.device_id)}</td><td>${esc(r.source)}</td><td class="${r.result === 'PASS' ? 'result-pass' : 'result-fail'}">${r.result}</td><td>${r.values.map(v => `${esc(v.test_item)}=${esc(v.value)}[${v.result}]`).join('；')}</td></tr>`;
    }
  }
  $('qBody').innerHTML = html || '<tr><td colspan="7" style="text-align:center;color:#888">无数据</td></tr>';
  $('qPager').innerHTML = `<button class="btn sm" ${gPage <= 1 ? 'disabled' : ''} onclick="window._gp(${gPage - 1})">上一页</button> 第 ${gPage}/${pages || 1} 组 <button class="btn sm" ${gPage >= pages ? 'disabled' : ''} onclick="window._gp(${gPage + 1})">下一页</button>`;
}
window._qp = p => { qPage = p; runQuery(); };
window._gp = p => { gPage = p; renderGrouped(); };

/* ---------------- 设置 ---------------- */
$('setApi').value = cfg.api; $('setToken').value = cfg.token;
$('saveSettings').onclick = () => {
  localStorage.setItem('ft_api', $('setApi').value.trim());
  localStorage.setItem('ft_token', $('setToken').value.trim());
  $('setHint').textContent = '已保存，刷新后生效'; setTimeout(() => $('setHint').textContent = '', 3000);
  toast('设置已保存');
};
$('setApi').placeholder = '留空 = 当前站点（' + location.origin + '）';

function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : s; return d.innerHTML; }

/* 启动 */
loadProducts().catch(e => toast('加载失败：' + e.message + '（检查设置里的 API 地址）', 5000));
// 默认聚焦扫码框，扫码枪即扫即用
setTimeout(() => $('snInput') && $('snInput').focus(), 300);
