export const adminHtml = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quản trị cửa hàng · BotTele</title>
<link rel="stylesheet" href="/admin-store/style.css">
<script src="/admin-store/app.js" defer></script>
</head>
<body>
<header class="bar">
  <div class="brand"><span class="mark" aria-hidden="true">B</span><div><strong id="brand">BotTele</strong><small>Quản trị cửa hàng</small></div></div>
  <button id="logout" class="secondary" type="button" hidden>Đăng xuất</button>
</header>
<main>
  <section id="sign-in" class="login panel" hidden>
    <h1>Đăng nhập quản trị</h1>
    <p>Mở menu quản trị trong bot Telegram để lấy mã đăng nhập dùng một lần.</p>
    <form id="login-form">
      <label for="code">Mã đăng nhập</label>
      <input id="code" name="code" type="password" autocomplete="off" required pattern="[a-f0-9]{48}" placeholder="Dán mã từ Telegram">
      <button type="submit">Đăng nhập</button>
    </form>
    <p id="login-status" class="feedback" role="status"></p>
  </section>
  <section id="catalog" hidden>
    <div class="intro">
      <div><h1>Sản phẩm</h1><p>Quản lý danh mục, giá bán và trạng thái mở bán.</p></div>
      <div class="total"><strong id="total">—</strong><small>Kết quả</small></div>
    </div>
    <form id="filter" class="filters">
      <label class="search"><span>Tìm sản phẩm</span><input id="search" name="q" placeholder="Tên hoặc mã sản phẩm" maxlength="120"></label>
      <label><span>Trạng thái</span><select name="status"><option value="all">Tất cả</option><option value="live">Đang bán</option><option value="hidden">Đang ẩn</option><option value="paused">Tạm dừng</option></select></label>
      <button type="submit" class="secondary">Tìm kiếm</button>
    </form>
    <div class="panel table-card">
      <div class="table-view">
        <table><thead><tr><th>Sản phẩm</th><th>Giá vốn</th><th>Giá bán</th><th>Trạng thái</th><th><span class="sr-only">Thao tác</span></th></tr></thead><tbody id="rows"></tbody></table>
      </div>
      <p id="list-status" class="feedback table-note" role="status"></p>
      <nav class="pagination" aria-label="Phân trang">
        <button id="previous" class="secondary" type="button">‹ Trước</button>
        <span id="page"></span>
        <button id="next" class="secondary" type="button">Sau ›</button>
      </nav>
    </div>
  </section>
</main>
<dialog id="editor" aria-labelledby="edit-title">
  <div class="editor-head"><div><small id="edit-id"></small><h2 id="edit-title">Chỉnh sửa sản phẩm</h2></div><button type="button" id="close" class="secondary" aria-label="Đóng">✕</button></div>
  <form id="product-form">
    <label>Tên hiển thị<input name="name" maxlength="100" required></label>
    <label>Mô tả<textarea name="description" rows="3" maxlength="2500"></textarea></label>
    <div class="switch-row"><div><label for="visible">Mở bán sản phẩm</label><small>Hiển thị với khách khi giá bán an toàn và nguồn hàng còn hoạt động.</small></div><input type="checkbox" id="visible" name="visible"></div>
    <fieldset>
      <legend>Giá bán</legend>
      <div class="pricing">
        <label>Cách tính<select name="priceMode"><option value="FIXED">Giá cố định</option><option value="MARKUP">Cộng lãi cố định</option><option value="PERCENT">Cộng lãi theo % giá vốn</option></select></label>
        <label><span id="amount-label">Giá bán (VND)</span><input name="value" type="number" min="0" step="1" required></label>
      </div>
      <p id="mode-note"></p>
      <dl class="estimate">
        <div><dt>Giá vốn hiện tại</dt><dd id="cost"></dd></div>
        <div><dt>Giá bán dự kiến</dt><dd id="sale"></dd></div>
        <div><dt>Lãi gộp / sản phẩm</dt><dd id="profit"></dd></div>
      </dl>
    </fieldset>
    <p id="save-status" class="feedback" role="status"></p>
    <div class="actions"><button type="button" id="cancel" class="secondary">Hủy</button><button type="submit">Lưu thay đổi</button></div>
  </form>
</dialog>
</body>
</html>`;

export const adminCss = `
:root { color-scheme:light; --ink:#172a24; --muted:#54655d; --accent:#185846; --line:#dbe4de; --bg:#f3f6f2; --panel:#fff; font: 15px/1.5 system-ui,sans-serif; }
* { box-sizing:border-box; }
[hidden] { display:none !important; }
body { margin:0; background:var(--bg); color:var(--ink); }
.bar { min-height:72px; background:#122e25; color:white; display:flex; justify-content:space-between; align-items:center; padding:12px max(22px,calc((100vw - 1160px)/2)); }
.bar .secondary { background:#224337; color:white; border-color:#517064; }
.brand { display:flex; align-items:center; gap:12px; }
.brand strong { display:block; font-size:1.12rem; }
.brand small { color:#c4d8cc; display:block; }
.mark { background:#d2e8b5; color:#183626; border-radius:13px; width:43px; height:43px; display:grid; place-items:center; font-size:1.38rem; font-weight:800; }
main { width:min(1160px,calc(100% - 44px)); margin:34px auto 60px; }
h1,h2,p { margin:0; }
h1 { font-size:clamp(1.85rem,5vw,2.9rem); line-height:1.15; letter-spacing:-.045em; }
h2 { font-size:1.45rem; letter-spacing:-.025em; }
.intro { display:flex; align-items:end; justify-content:space-between; gap:12px; margin-bottom:22px; }
.intro p,.login p { color:var(--muted); margin-top:8px; }
.total { min-width:84px; padding:8px 12px; border-left:2px solid #99b48b; text-align:right; }
.total strong { display:block; font-size:1.5rem; }
.total small { color:var(--muted); }
.panel { background:var(--panel); border:1px solid var(--line); border-radius:16px; box-shadow:0 12px 28px #173b2010; }
.login { max-width:470px; padding:clamp(20px,5vw,34px); margin:10vh auto; }
.login form { margin-top:20px; display:grid; gap:10px; }
.filters { display:flex; align-items:end; gap:12px; margin-bottom:16px; }
.search { flex:1; max-width:420px; }
label { font-weight:650; display:grid; gap:5px; }
input,select,textarea,button { font:inherit; border-radius:9px; }
input,select,textarea { width:100%; padding:10px 12px; border:1px solid #acbdb3; color:var(--ink); background:white; }
button { cursor:pointer; min-height:42px; padding:9px 14px; border:1px solid transparent; background:var(--accent); color:white; font-weight:680; }
button:hover:not(:disabled) { filter:brightness(1.12); }
button:disabled { cursor:default; opacity:.45; }
.secondary { background:#eef4ef; color:#193e32; border-color:var(--line); }
:focus-visible { outline:3px solid #37886a; outline-offset:2px; }
.table-view { overflow-x:auto; border-radius:16px 16px 0 0; }
table { width:100%; border-collapse:collapse; min-width:610px; }
th { background:#edf3ee; font-size:.86rem; color:#364d42; white-space:nowrap; }
th,td { padding:12px 15px; text-align:left; border-bottom:1px solid var(--line); }
td:nth-child(2),td:nth-child(3) { white-space:nowrap; font-variant-numeric:tabular-nums; }
td:last-child { text-align:right; }
td:first-child { width:42%; }
td small { display:block; color:var(--muted); }
tr:hover td { background:#f9fbf8; }
.pill { display:inline-block; white-space:nowrap; border-radius:999px; padding:4px 9px; font-size:.78rem; font-weight:700; background:#edf0ee; color:#42534a; }
.pill.live { background:#dcefe1; color:#1a5436; }
.pill.paused { background:#fff0ce; color:#7c490a; }
.pagination { display:flex; align-items:center; justify-content:center; gap:15px; padding:14px; }
.table-note { text-align:center; margin:12px; }
.feedback { min-height:1.5em; color:#963a2d; }
.feedback:empty { display:none; }
.feedback.success { color:#185944; }
dialog { width:min(650px,calc(100% - 26px)); max-height:calc(100dvh - 28px); border:1px solid var(--line); border-radius:16px; padding:0; color:var(--ink); box-shadow:0 25px 80px #10251f55; }
dialog::backdrop { background:#10251fa0; }
.editor-head { position:sticky; top:0; z-index:1; background:#edf3ee; display:flex; justify-content:space-between; gap:12px; align-items:center; padding:14px 20px; border-bottom:1px solid var(--line); }
.editor-head small, .switch-row small, fieldset p { color:var(--muted); }
#product-form { padding:18px 20px; display:grid; gap:16px; }
.switch-row { background:#f4f7f3; border-radius:10px; padding:12px; display:flex; align-items:center; justify-content:space-between; gap:14px; }
.switch-row input { width:21px; height:21px; accent-color:var(--accent); flex:none; }
fieldset { border:1px solid var(--line); border-radius:10px; margin:0; padding:12px; }
legend { font-weight:750; padding:0 5px; }
.pricing { display:grid; grid-template-columns:1.3fr 1fr; gap:10px; }
fieldset p { margin:8px 0; font-size:.9rem; }
.estimate { display:grid; grid-template-columns:repeat(3,1fr); gap:2px; margin:8px 0 0; padding:10px; background:#edf3ee; border-radius:8px; }
.estimate dt { color:var(--muted); font-size:.82rem; }
.estimate dd { font-weight:750; margin:0; overflow-wrap:anywhere; }
.actions { display:flex; justify-content:end; gap:8px; }
.sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
@media(max-width:595px) {
  main { width:calc(100% - 26px); margin-top:24px; }
  .bar { padding-inline:13px; }
  .filters { flex-wrap:wrap; }
  .search { flex:1 1 100%; max-width:none; }
  table,tbody { display:block; min-width:0; }
  thead { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
  tbody tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); padding:12px; border-bottom:1px solid var(--line); gap:7px 12px; }
  td { display:block; padding:0; border:0; min-width:0; overflow-wrap:anywhere; }
  td:first-child { width:auto; grid-column:1 / -1; font-weight:700; }
  td:nth-child(2)::before,td:nth-child(3)::before { display:block; color:var(--muted); font-size:.78rem; }
  td:nth-child(2)::before { content:'Giá vốn'; }
  td:nth-child(3)::before { content:'Giá bán'; }
  td:last-child { align-self:center; }
  .pricing { grid-template-columns:1fr; }
}
`;

export const adminJs = String.raw`
'use strict';
const el = id => document.getElementById(id);
const filter = el('filter');
const editor = el('editor');
const form = el('product-form');
const mode = form.elements.priceMode;
const value = form.elements.value;
const numbers = new Intl.NumberFormat('vi-VN');
let page = 1;
let selection;
let listing = 0;

function money(number, currency = 'VND') {
  if (number == null) return '—';
  const label = currency === 'VND' ? ' ₫' : ' ' + currency;
  return (/^-?\d+$/.test(String(number)) ? numbers.format(BigInt(number)) : numbers.format(Number(number))) + label;
}
async function api(path, options = {}) {
  const response = await fetch('/admin-store/api' + path, {
    method: options.method || 'GET', credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== '/login') signIn();
    throw new Error(body.error || 'Không xử lý được yêu cầu.');
  }
  return body;
}
function signIn() {
  if (editor.open) editor.close();
  el('catalog').hidden = true;
  el('logout').hidden = true;
  el('sign-in').hidden = false;
}
function append(parent, tag, text, className) {
  const child = document.createElement(tag);
  child.textContent = text;
  if (className) child.className = className;
  parent.append(child);
  return child;
}
async function list() {
  const request = ++listing;
  const status = el('list-status');
  status.textContent = 'Đang tải sản phẩm…';
  try {
    const query = new URLSearchParams(new FormData(filter));
    query.set('page', String(page));
    const data = await api('/products?' + query);
    if (request !== listing) return;
    const rows = el('rows');
    rows.replaceChildren();
    for (const item of data.rows) {
      const row = append(rows, 'tr', '');
      const title = append(row, 'td', item.name);
      append(title, 'small', '#' + item.id + (item.stock === null ? '' : ' · Tồn kho ' + item.stock));
      append(row, 'td', money(item.cost, item.currency));
      append(row, 'td', money(item.sale));
      const state = append(row, 'td', '');
      if (!item.visible) append(state, 'span', 'Đang ẩn', 'pill');
      else if (item.paused || !item.active) append(state, 'span', 'Tạm dừng', 'pill paused');
      else append(state, 'span', 'Đang bán', 'pill live');
      const action = append(append(row, 'td', ''), 'button', 'Chỉnh sửa', 'secondary');
      action.type = 'button';
      action.setAttribute('aria-label', 'Chỉnh sửa ' + item.name);
      action.addEventListener('click', () => openProduct(item.id));
    }
    el('total').textContent = numbers.format(data.total);
    const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
    el('page').textContent = 'Trang ' + page + ' / ' + lastPage;
    el('previous').disabled = page <= 1;
    el('next').disabled = page >= lastPage;
    status.textContent = data.rows.length ? '' : 'Không tìm thấy sản phẩm.';
  } catch (error) { if (request === listing) status.textContent = error.message; }
}
function priceValue() {
  const input = value.value;
  if (mode.value === 'PERCENT') {
    if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(input)) return null;
    const [whole, fraction = ''] = input.split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  }
  return /^\d{1,10}$/.test(input) ? BigInt(input) : null;
}
const modes = {
  FIXED: ['Giá bán (VND)', 'Giá giữ nguyên. Sản phẩm tạm dừng nếu giá bán không cao hơn giá vốn.'],
  MARKUP: ['Tiền lãi cộng thêm (VND)', 'Giá bán bằng giá vốn cộng số tiền lãi cố định.'],
  PERCENT: ['Tỷ lệ lãi cộng thêm (%)', 'Giá bán tăng theo giá vốn. Nhập 20 để cộng 20% trên giá vốn.'],
};
function preview() {
  const percentage = mode.value === 'PERCENT';
  value.step = percentage ? '0.01' : '1';
  value.max = percentage ? '10000' : '1000000000';
  el('amount-label').textContent = modes[mode.value][0];
  el('mode-note').textContent = modes[mode.value][1];
  el('cost').textContent = money(selection.cost, selection.currency);
  const markup = priceValue();
  let sell = null;
  let profit = null;
  if (markup !== null && selection.currency === 'VND') {
    const cost = BigInt(selection.cost);
    sell = mode.value === 'FIXED' ? markup : cost + (percentage ? (cost * markup + 9999n) / 10000n : markup);
    profit = sell - cost;
  }
  el('sale').textContent = money(sell);
  el('profit').textContent = money(profit);
  const note = el('save-status');
  note.classList.remove('success');
  note.textContent = selection.currency !== 'VND' ? 'Nguồn hàng này chưa hỗ trợ giá bán VND.' :
    selection.active === false ? 'Nguồn hàng này đang ngừng hoạt động.' :
    form.elements.visible.checked && profit !== null && profit <= 0n ? 'Sản phẩm sẽ tạm dừng với mức giá này.' : '';
}
async function openProduct(id) {
  try {
    selection = await api('/products/' + id);
    el('edit-id').textContent = 'Sản phẩm #' + id;
    form.elements.name.value = selection.name;
    form.elements.description.value = selection.description;
    form.elements.visible.checked = selection.visible;
    mode.value = selection.priceMode;
    value.value = selection.priceMode === 'PERCENT' ? Number(selection.priceValue) / 100 : selection.priceValue;
    preview();
    if (!editor.open) editor.showModal();
  } catch (error) { el('list-status').textContent = error.message; }
}
async function dashboard() {
  const session = await api('/session');
  el('brand').textContent = session.name;
  el('sign-in').hidden = true;
  el('catalog').hidden = false;
  el('logout').hidden = false;
  await list();
}
async function login(code) {
  el('login-status').textContent = '';
  try {
    await api('/login', { method: 'POST', body: { code } });
    el('login-form').reset();
    await dashboard();
  } catch (error) {
    signIn();
    el('login-status').textContent = error.message;
  }
}
el('login-form').addEventListener('submit', event => {
  event.preventDefault();
  login(el('code').value.trim());
});
filter.addEventListener('submit', event => { event.preventDefault(); page = 1; list(); });
filter.elements.status.addEventListener('change', () => { page = 1; list(); });
el('previous').addEventListener('click', () => { if (page > 1) { page--; list(); } });
el('next').addEventListener('click', () => { page++; list(); });
el('close').addEventListener('click', () => editor.close());
el('cancel').addEventListener('click', () => editor.close());
mode.addEventListener('change', () => { value.value = ''; preview(); });
value.addEventListener('input', preview);
form.elements.visible.addEventListener('change', preview);
el('logout').addEventListener('click', async () => {
  try { await api('/logout', { method: 'POST' }); signIn(); }
  catch (error) { el('list-status').textContent = error.message; }
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  const note = el('save-status');
  const amount = priceValue();
  if (amount === null) { note.textContent = 'Nhập giá hoặc tỷ lệ hợp lệ.'; return; }
  const button = form.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    selection = await api('/products/' + selection.id, { method: 'PATCH', body: {
      name: form.elements.name.value,
      description: form.elements.description.value,
      visible: form.elements.visible.checked,
      priceMode: mode.value,
      priceValue: String(amount),
    } });
    preview();
    note.textContent = selection.visible && (selection.paused || !selection.active)
      ? 'Đã lưu. Sản phẩm đang tạm dừng.' : 'Đã lưu thay đổi.';
    note.classList.add('success');
    await list();
  } catch (error) { note.textContent = error.message; }
  finally { button.disabled = false; }
});
const code = location.hash.slice(1);
if (location.hash) history.replaceState(null, '', location.pathname);
if (/^[a-f0-9]{48}$/.test(code)) {
  signIn();
  login(code);
} else {
  dashboard().catch(() => signIn());
}
`;
