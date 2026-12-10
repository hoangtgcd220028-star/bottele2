export const checkoutHtml = `<!doctype html>
<html lang="vi">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Thanh toán</title>
<style>
  :root { color-scheme: light dark; font: 16px system-ui; }
  body { max-width: 38rem; padding: 1.5rem; margin: auto; }
  h1 { font-size: 1.8rem; } h2 { font-size: 1.25rem; }
  form, label { display: grid; gap: .55rem; }
  form { margin-block: 1.25rem; } section { margin-block: 1.75rem; }
  input, select, textarea, button { font: inherit; padding: .65rem; }
  button { cursor: pointer; } img { display: block; max-width: min(20rem, 100%); }
  [hidden] { display: none; } #product-details, #summary, #result { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
<main>
  <h1>Thanh toán</h1>
  <form id="login">
    <label>Mã truy cập<input name="token" required type="password" minlength="64" autocomplete="off"></label>
    <button>Mở phiên thanh toán</button>
  </form>
  <section id="checkout" hidden>
    <p id="balance"></p><section id="pending"></section>
    <form id="order">
      <h2>Đặt hàng</h2>
      <label>Sản phẩm<select name="productId" required></select></label>
      <p id="product-details"></p>
      <label><span id="quantity-label">Số lượng</span><input name="quantity" type="number" min="1" value="1" required></label>
      <div id="requirements"></div>
      <button>Xác nhận số lượng</button>
    </form>
    <section id="confirmation" hidden>
      <h2>🧾 Xác nhận đơn hàng</h2>
      <p id="summary"></p>
      <p>Vui lòng chọn phương thức thanh toán:</p>
      <button id="wallet" type="button">Thanh toán qua ví</button>
      <button id="transfer" type="button">Thanh toán ngay</button>
      <button id="edit" type="button">Sửa số lượng</button>
    </section>
    <form id="topup">
      <h2>Nạp ví</h2>
      <label>Số tiền (VND)<input name="amount" type="number" min="1" max="1000000000" required></label>
      <button>Tạo mã chuyển khoản</button>
    </form>
  </section>
  <p id="result" role="status"></p>
  <img id="qr" alt="Mã QR chuyển khoản" hidden>
  <button id="refresh" type="button" hidden>Kiểm tra giao dịch</button>
</main>
<script src="/checkout.js" defer></script>
</html>`;

export const checkoutJs = String.raw`
'use strict';
const get = id => document.getElementById(id);
const order = get('order');
const topup = get('topup');
const productSelect = order.elements.productId;
const result = get('result');
let token;
let user;
let products = [];
let paymentId;
let busy = false;
let draft;
let draftId;
let uncertainMethod;
let currentPayment;
let refreshing = false;
let lastCheck = 0;
const currency = value => new Intl.NumberFormat('vi-VN').format(BigInt(value)) + ' ₫';
const retries = new Map();

async function request(path, data, id) {
  const headers = { Authorization: 'Bearer ' + token };
  if (data) headers['Content-Type'] = 'application/json';
  if (id) headers['Idempotency-Key'] = id;
  const response = await fetch('/channel' + path, { method: data ? 'POST' : 'GET', headers,
    body: data ? JSON.stringify(data) : undefined, cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || 'Yêu cầu thất bại.');
    error.confirmed = response.status < 500;
    throw error;
  }
  return payload;
}
async function refreshBalance() {
  user = await request('/me');
  topup.elements.amount.max = user.transferLimit;
  get('balance').textContent = user.name + ' · Số dư ' + user.balance + ' VND';
}
function present(intent) {
  paymentId = intent.id;
  currentPayment = intent;
  renderPayment();
}
function renderPayment() {
  const intent = currentPayment;
  const remaining = Math.max(0, Math.ceil((Date.parse(intent.expiresAt) - Date.now()) / 1000));
  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, '0');
  result.textContent = intent.settledAt ? '✅ Đã nhận thanh toán. Bot sẽ cập nhật đơn hàng qua Telegram.' : [
    remaining ? 'Vui lòng chuyển khoản ' + currency(intent.amount) : 'Mã QR đã hết hạn.',
    intent.bank + ' · ' + intent.account + ' · ' + intent.accountName,
    '📌 Nội dung chuyển khoản: ' + intent.code,
    '⏳ Thời gian còn lại: ' + minutes + ':' + seconds,
    '✅ Bot tự xác nhận sau khi nhận được thanh toán.',
  ].join('\n');
  const qr = get('qr');
  qr.hidden = Boolean(intent.settledAt) || remaining === 0;
  if (!qr.hidden && qr.getAttribute('src') !== intent.qr) qr.src = intent.qr;
  get('refresh').hidden = Boolean(intent.settledAt);
}
async function checkPayment() {
  if (refreshing || !paymentId) return;
  refreshing = true;
  const id = paymentId;
  try {
    const payment = await request('/payments/' + id + '?userId=' + user.id);
    if (id !== paymentId) return;
    present(payment);
    if (payment.settledAt) await refreshBalance();
  } finally { refreshing = false; }
}
setInterval(() => {
  if (!currentPayment || currentPayment.settledAt) return;
  renderPayment();
  if (Date.now() - lastCheck >= 5000 && Date.now() < Date.parse(currentPayment.expiresAt) + 60_000) {
    lastCheck = Date.now();
    checkPayment().catch(() => {});
  }
}, 1000);
function requirement(labelText, name, type, choices) {
  const label = document.createElement('label');
  const input = document.createElement(type);
  label.append(document.createTextNode(labelText), input);
  input.name = name;
  input.required = true;
  if (type === 'input') input.type = 'email';
  for (const choice of choices || []) input.add(new Option(choice, choice));
  get('requirements').append(label);
}
function renderProduct() {
  const product = products.find(item => String(item.id) === productSelect.value);
  get('requirements').replaceChildren();
  get('product-details').textContent = '';
  if (!product) return;
  const info = product.requirements;
  const fixed = info.quantityFixed || (product.kind === 'slot' ? 1 : undefined);
  const qty = order.elements.quantity;
  qty.min = Math.max(product.minQty, fixed || 1);
  qty.max = Math.min(fixed || product.maxQty, product.maxQty, product.stock ?? product.maxQty);
  order.querySelector('button').disabled = Number(qty.max) < Number(qty.min);
  get('quantity-label').textContent = Number(qty.max) < Number(qty.min) ? 'Sản phẩm hiện chưa đủ tồn kho' :
    '✏ Vui lòng nhập số lượng muốn mua (' + qty.min + '–' + qty.max + ')';
  qty.value = qty.min;
  get('product-details').textContent = [
    'Giá: ' + currency(product.amount), 'Tồn kho: ' + (product.stock ?? 'Theo nhà cung cấp'),
    'Đã bán tại cửa hàng: ' + product.sold, '', 'Mô tả:', product.description || 'Chưa có mô tả.',
  ].join('\n');
  if (info.customerEmail) requirement('Email cần xử lý', 'email', 'input');
  if (info.customerAccounts) requirement('Mỗi dòng một định danh tài khoản', 'accounts', 'textarea');
  if (info.slotMonths) requirement('Số tháng', 'months', 'select', (info.allowedMonths || []).filter(month => month === 1));
}
productSelect.addEventListener('change', renderProduct);

async function submit(event, operation) {
  event.preventDefault();
  if (busy) return;
  busy = true;
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try { await operation(new FormData(event.currentTarget)); }
  catch (error) { result.textContent = error.message; }
  finally { button.disabled = event.target === order && Number(order.elements.quantity.max) < Number(order.elements.quantity.min); busy = false; }
}
async function create(path, data) {
  const key = JSON.stringify([path, data]);
  const id = retries.get(key) || crypto.randomUUID();
  retries.set(key, id);
  try {
    const value = await request(path, path === '/topups' ? { ...data, requestId: id } : data, id);
    retries.delete(key);
    return value;
  } catch (error) {
    if (error.confirmed) retries.delete(key);
    throw error;
  }
}
async function refreshPendingOrders() {
  const pending = await request('/pending');
  get('pending').replaceChildren();
  for (const row of pending) {
    const card = document.createElement('section');
    const title = document.createElement('h2');
    title.textContent = row.name;
    const details = document.createElement('p');
    details.textContent = 'Đơn ' + row.publicCode + ' · Số lượng ' + row.quantity + ' · Tổng ' + currency(row.amount);
    const wallet = document.createElement('button');
    wallet.textContent = 'Thanh toán qua ví';
    wallet.onclick = async () => {
      wallet.disabled = true;
      try {
        await request('/pending/' + row.id + '/wallet', {});
        currentPayment = undefined;
        paymentId = undefined;
        get('qr').hidden = true;
        get('refresh').hidden = true;
        card.remove();
        result.textContent = '✅ Đã thanh toán đơn ' + row.publicCode;
        await refreshBalance();
      } catch (error) { result.textContent = error.message; wallet.disabled = false; }
    };
    const transfer = document.createElement('button');
    transfer.textContent = 'Thanh toán ngay';
    transfer.onclick = () => { present(row.payment); result.scrollIntoView(); };
    card.append(title, details, wallet, transfer);
    get('pending').append(card);
  }
}
document.addEventListener('visibilitychange', () => {
  if (user && !document.hidden) refreshPendingOrders().catch(() => {});
});
get('login').addEventListener('submit', event => submit(event, async data => {
  token = data.get('token').trim();
  await refreshBalance();
  await refreshPendingOrders();
  products = await request('/catalog');
  productSelect.replaceChildren(...products.map(item => new Option(item.name, item.id)));
  renderProduct();
  get('login').reset();
  get('login').hidden = true;
  get('checkout').hidden = false;
  result.textContent = '';
}));
topup.addEventListener('submit', event => submit(event, async data => {
  present(await create('/topups', { userId: user.id, amount: Number(data.get('amount')) }));
}));
order.addEventListener('submit', event => submit(event, async data => {
  await refreshBalance();
  const product = products.find(item => String(item.id) === data.get('productId'));
  if (!product) throw new Error('Sản phẩm không còn mở bán.');
  const body = { userId: user.id, productId: product.id, quantity: Number(data.get('quantity')) };
  body.expectedAmount = String(BigInt(product.amount) * BigInt(body.quantity));
  if (data.has('email')) body.email = data.get('email').trim();
  if (data.has('accounts')) body.accounts = data.get('accounts').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (data.has('months')) body.months = Number(data.get('months'));
  draft = body;
  draftId = crypto.randomUUID();
  get('summary').textContent = [
    'Sản phẩm: ' + product.name, 'Số lượng: ' + body.quantity,
    'Thành tiền: ' + currency(body.expectedAmount), '💵 Tổng thanh toán: ' + currency(body.expectedAmount),
    '👛 Số dư ví hiện tại: ' + currency(user.balance),
  ].join('\n');
  order.hidden = true;
  get('confirmation').hidden = false;
}));
get('edit').addEventListener('click', () => {
  if (busy || uncertainMethod) return;
  draft = undefined;
  order.hidden = false;
  get('confirmation').hidden = true;
});
async function pay(payment) {
  if (busy || !draft || (uncertainMethod && uncertainMethod !== payment)) return;
  busy = true;
  get('wallet').disabled = true;
  get('transfer').disabled = true;
  try {
    const placed = await request('/orders', { ...draft, payment }, draftId);
    draft = undefined;
    uncertainMethod = undefined;
    order.hidden = false;
    get('confirmation').hidden = true;
    if (placed.payment) present(placed.payment);
    else {
      paymentId = undefined;
      currentPayment = undefined;
      get('qr').hidden = true;
      get('refresh').hidden = true;
      result.textContent = '✅ Đơn ' + placed.publicCode + ' đã thanh toán bằng ví.';
      await refreshBalance().catch(() => {});
    }
  } catch (error) {
    if (!error.confirmed) uncertainMethod = payment;
    result.textContent = uncertainMethod
      ? 'Chưa xác định được kết quả. Vui lòng bấm lại cùng phương thức để kiểm tra đơn trước khi thử cách khác.'
      : error.message;
  } finally {
    busy = false;
    get('wallet').disabled = Boolean(uncertainMethod && uncertainMethod !== 'WALLET');
    get('transfer').disabled = Boolean(uncertainMethod && uncertainMethod !== 'TRANSFER');
    get('edit').disabled = Boolean(uncertainMethod);
  }
}
get('wallet').addEventListener('click', () => pay('WALLET'));
get('transfer').addEventListener('click', () => pay('TRANSFER'));
get('refresh').addEventListener('click', () => checkPayment().catch(error => {
  result.textContent = error.message;
}));
`;
