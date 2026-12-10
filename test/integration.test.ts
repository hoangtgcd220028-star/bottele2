import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { loadConfig } from '../src/config.js';
import { database } from '../src/db.js';
import { server } from '../src/http.js';
import { telegram } from '../src/bot.js';
import { encryption } from '../src/security.js';
import { syncCatalog } from '../src/store.js';
import { Canboso, SupplierError, retryDelay } from '../src/supplier.js';
import { Engine } from '../src/worker.js';
import { mockServices } from './mock.js';

const config = loadConfig();
assert.equal(config.NODE_ENV, 'test', 'Chỉ chạy bộ test với cấu hình test');
const db = database(config.DATABASE_URL);
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
const mock = mockServices();
const crypto = encryption(config.ENCRYPTION_KEY);
let supplier: Canboso;
let app: Awaited<ReturnType<typeof server>>;
let base: string;
let engine: Engine;
let productId: number;
let eventId = Math.floor(Date.now() * 100);
let user = 1001n;
const defaultHeaders = { authorization: 'Bearer ' + config.SEPAY_CHANNEL_KEY };
const requestId = () => randomUUID();
const receipt = (code: string, amount: number, id = ++eventId) => ({
  id, accountNumber: config.SEPAY_BANK_ACCOUNT!, transferType: 'in',
  transferAmount: amount, referenceCode: 'MOCK' + id, code, content: code + ' test',
  transactionDate: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' '),
});
const report = () => {};
const webhook = (payload: object, authorized = true) => app.inject({
  method: 'POST', url: '/webhooks/sepay', payload,
  headers: { authorization: authorized ? 'Apikey ' + config.SEPAY_WEBHOOK_SECRET : 'Apikey incorrect' },
});
const topup = (amount: number, id = requestId()) => app.inject({
  method: 'POST', url: '/channel/topups', headers: defaultHeaders, payload: { userId: String(user), amount, requestId: id },
});
const order = (payment: string, extra: Record<string, unknown> = {}, id = requestId()) => app.inject({
  method: 'POST', url: '/channel/orders', headers: { ...defaultHeaders, 'idempotency-key': id },
  payload: { userId: String(user), productId, quantity: 1, payment, ...extra },
});
const orderRow = (id: string) => db.order.findUniqueOrThrow({ where: { id } });
const due = (id: string) => db.order.update({ where: { id }, data: { dueAt: new Date(0) } });
const hideOldOrders = () => db.order.updateMany({ where: { paymentStatus: 'PAID', status: { not: 'COMPLETED' } }, data: { status: 'FAILED' } });

before(async () => {
  base = await mock.app.listen({ port: 0, host: '127.0.0.1' });
  supplier = new Canboso(redis, base, 'mock-key');
  app = await server(db, crypto, config, async () => { await db.$queryRaw`SELECT 1`; await redis.ping(); });
  const bot = telegram(db, config, crypto, supplier, async () => {}, report, base);
  engine = new Engine(db, supplier, crypto, config, bot.messenger, report);
  user = BigInt(Date.now());
  await db.user.create({ data: { id: user, name: 'Người dùng giả lập' } });
});
after(async () => {
  await app?.close();
  await mock.app.close();
  await redis.quit();
  await db.$disconnect();
});

test('Đồng bộ Canboso và giữ giá, tên, trạng thái hiển thị local', async () => {
  assert.equal(await syncCatalog(db, supplier, config.ADMIN_IDS), 1);
  const product = await db.product.findFirstOrThrow({ where: { supplierProduct: { externalId: 'catalog-1' } } });
  productId = product.id;
  assert.equal(product.visible, false);
  await db.product.update({ where: { id: productId }, data: { priceValue: 40_000n, visible: true, name: 'Tên local' } });
  mock.state.amount = 22000;
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  const updated = await db.product.findUniqueOrThrow({ where: { id: productId }, include: { supplierProduct: true } });
  assert.equal(updated.priceValue, 40_000n);
  assert.equal(updated.supplierProduct.cost.toNumber(), 22_000);
  assert.equal(updated.name, 'Tên local');
});

test('Gửi thử SePay cần API key và không tạo giao dịch', async () => {
  const payload = receipt('BT0123456789ABCDEF', 40_000, 0);
  const [beforePayments, beforeLedger] = await Promise.all([db.paymentTransaction.count(), db.walletLedger.count()]);
  assert.equal((await webhook(payload, false)).statusCode, 401);
  const probe = await webhook(payload);
  assert.equal(probe.statusCode, 200, probe.body);
  assert.deepEqual(probe.json(), { success: true });
  assert.equal((await webhook({ id: 1 })).statusCode, 400);
  assert.equal(await db.webhookEvent.count({ where: { id: 'sepay:0' } }), 0);
  assert.equal(await db.paymentTransaction.count(), beforePayments);
  assert.equal(await db.walletLedger.count(), beforeLedger);
});

test('Tạo QR chuyển khoản trực tiếp, xác thực webhook và chống ghi nhận trùng', async () => {
  const wrongQuote = await order('TRANSFER', { expectedAmount: '1' });
  assert.equal(wrongQuote.statusCode, 409);
  const response = await order('TRANSFER', { expectedAmount: '40000' });
  assert.equal(response.statusCode, 200, response.body);
  const { id, payment } = response.json();
  assert.match(payment.qr, /vietqr\.app\/img/);
  assert.equal(payment.amount, '40000');
  const remaining = Date.parse(payment.expiresAt) - Date.now();
  assert(remaining <= 300_000 && remaining >= 290_000);
  const event = receipt(payment.code, 40_000);
  assert.equal((await webhook(event, false)).statusCode, 401);
  assert.equal((await orderRow(id)).paymentStatus, 'UNPAID');
  const repeated = await Promise.all([webhook(event), webhook(event), webhook(event)]);
  assert(repeated.every(r => r.statusCode === 200), repeated.map(r => r.body).join(' '));
  assert.equal((await orderRow(id)).status, 'QUEUED');
  assert.equal(await db.orderStatusHistory.count({ where: { orderId: id, paymentStatus: 'PAID' } }), 1);
  assert.equal(await db.outboxEvent.count({ where: { key: id } }), 1);
  await hideOldOrders();
});

test('Nạp ví, thiếu, thừa, sai tài khoản, không xác định và hết hạn', async () => {
  const id = requestId();
  const created = await topup(100_000, id);
  assert.equal(created.statusCode, 200, created.body);
  const intent = created.json();
  assert.equal((await topup(100_000, id)).json().id, intent.id);
  for (const [amount, expected] of [[50_000, 'UNDERPAID'], [150_000, 'OVERPAID']] as const) {
    const transfer = receipt(intent.code, amount);
    assert.equal((await webhook(transfer)).statusCode, 200);
    assert.equal((await db.paymentTransaction.findUniqueOrThrow({ where: { id: 'sepay:' + transfer.id } })).outcome, expected);
  }
  const invalid = receipt(intent.code, 100_000);
  assert.equal((await webhook({ ...invalid, accountNumber: 'wrong' })).statusCode, 200);
  assert.equal((await db.paymentTransaction.findUniqueOrThrow({ where: { id: 'sepay:' + invalid.id } })).outcome, 'WRONG_ACCOUNT_OR_DIRECTION');
  const unknown = receipt('no-code', 100_000);
  await webhook(unknown);
  assert.equal((await db.paymentTransaction.findUniqueOrThrow({ where: { id: 'sepay:' + unknown.id } })).outcome, 'UNKNOWN');
  const transfer = receipt(intent.code, 100_000);
  const deposits = await Promise.all([webhook(transfer), webhook(transfer), webhook(receipt(intent.code, 100_000))]);
  assert(deposits.every(r => r.statusCode === 200));
  assert.equal((await db.wallet.findUniqueOrThrow({ where: { userId: user } })).balance, 100_000n);
  await db.webhookEvent.delete({ where: { id: 'sepay:' + transfer.id } });
  assert.equal((await webhook(transfer)).statusCode, 200);
  assert.equal(await db.walletLedger.count({ where: { userId: user } }), 1);
  const expired = (await topup(100_000)).json();
  await db.paymentIntent.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } });
  const late = receipt(expired.code, 100_000);
  await webhook(late);
  assert.equal((await db.paymentTransaction.findUniqueOrThrow({ where: { id: 'sepay:' + late.id } })).outcome, 'LATE_OR_INVALID_DATE');
});

test('Trừ ví đồng thời, không âm, idempotency và sổ cái bất biến', async () => {
  const id = requestId();
  const replies = await Promise.all([order('WALLET', {}, id), order('WALLET', {}, id), order('WALLET'), order('WALLET')]);
  assert.equal(replies.filter(r => r.statusCode === 409).length, 1, replies.map(r => r.body).join(' '));
  assert.equal(replies[0].json().id, replies[1].json().id);
  assert.equal((await order('WALLET', { quantity: 2 }, id)).statusCode, 409);
  assert.equal((await db.wallet.findUniqueOrThrow({ where: { userId: user } })).balance, 20_000n);
  assert.equal(await db.walletLedger.count({ where: { userId: user, delta: { lt: 0 } } }), 2);
  await assert.rejects(db.walletLedger.updateMany({ where: { userId: user }, data: { reason: 'tentative rewrite' } }));
  await hideOldOrders();
});

test('Thiếu số dư Canboso, FIFO và tự phục hồi; thất bại Telegram rồi giao lại', async () => {
  const { id, payment } = (await order('TRANSFER')).json();
  await webhook(receipt(payment.code, 40_000));
  const second = (await order('TRANSFER')).json();
  await webhook(receipt(second.payment.code, 40_000));
  mock.state.balance = 0;
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'WAITING_SUPPLIER_FUNDS');
  assert.equal(await db.notification.count({ where: { key: 'customer:paid:' + id } }), 1);
  assert.equal(await db.notification.count({ where: { key: 'customer:waiting-funds:' + id } }), 1);
  assert.equal((await orderRow(second.id)).status, 'QUEUED');
  assert.equal(mock.state.keys.length, 0);
  mock.state.balance = 80_000;
  await due(id);
  await engine.tick();
  mock.state.telegramFails = true;
  await due(id);
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'WAITING_FULFILLMENT');
  mock.state.telegramFails = false;
  await due(id);
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'COMPLETED');
  assert.equal(mock.state.keys.length, 2);
  const encrypted = await db.delivery.findUniqueOrThrow({ where: { orderId: id } });
  assert(encrypted.ciphertext && !encrypted.ciphertext.includes('mock-only-password'));
  assert(!mock.state.messages.some(row => row.includes('mock-only-password')));
  await hideOldOrders();
});

test('Hết hàng, giá nhập tăng và không ghi đè giá bán', async () => {
  const { id, payment } = (await order('TRANSFER')).json();
  await webhook(receipt(payment.code, 40_000));
  mock.state.stock = 0;
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'WAITING_STOCK');
  mock.state.stock = 60;
  mock.state.amount = 40_000;
  await due(id);
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'MANUAL_REVIEW');
  const product = await db.product.findUniqueOrThrow({ where: { id: productId } });
  assert.equal(product.priceValue, 40_000n);
  assert.equal(product.paused, true);
  mock.state.amount = 20_000;
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  await hideOldOrders();
});

test('Purchase mất kết nối, tiến trình phục hồi bằng cùng payload và idempotency key', async () => {
  const before = mock.state.purchases.size;
  mock.state.balance = 100_000;
  mock.state.disconnect = true;
  const { id, payment } = (await order('TRANSFER')).json();
  await webhook(receipt(payment.code, 40_000));
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'PROCESSING');
  const saved = await db.supplierPurchase.findUniqueOrThrow({ where: { orderId: id } });
  const restarted = new Engine(db, supplier, crypto, config, { send: async () => {} }, report);
  await due(id);
  await restarted.tick();
  await restarted.tick();
  assert.equal((await orderRow(id)).status, 'COMPLETED');
  assert.deepEqual(mock.state.keys.slice(-2), [saved.key, saved.key]);
  assert.deepEqual(mock.state.payloads.at(-2), mock.state.payloads.at(-1));
  assert.equal(mock.state.purchases.size, before + 1);
});

test('Slot paid phải đợi Canboso hoàn thành', async () => {
  mock.state.kind = 'slot';
  mock.state.pending = true;
  mock.state.ordersStatus = 'paid';
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  assert.equal((await order('TRANSFER')).statusCode, 409);
  const response = await order('TRANSFER', { email: 'mock@example.test' });
  assert.equal(response.statusCode, 200, response.body);
  const { id, payment } = response.json();
  await webhook(receipt(payment.code, 40_000));
  await engine.tick();
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'WAITING_FULFILLMENT');
  mock.state.ordersStatus = 'completed';
  await due(id);
  await engine.tick();
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'COMPLETED');
});

test('HTTP 429 và Retry-After áp dụng chung cho endpoint Canboso', async () => {
  mock.state.throttle = true;
  assert.equal(retryDelay('Thu, 10 Dec 2026 10:00:09 GMT', Date.parse('2026-12-10T10:00:00Z')), 9000);
  await assert.rejects(supplier.products(), error => error instanceof SupplierError && error.status === 429);
  await assert.rejects(supplier.balance(), error => error instanceof SupplierError && error.status === 429);
  await new Promise(resolve => setTimeout(resolve, 2100));
  await supplier.balance();
});

test('Quyền admin Telegram và phiên truy cập thanh toán theo đúng người sở hữu', async () => {
  const telegramBot = telegram(db, config, crypto, supplier, async () => {}, report, base).bot;
  await telegramBot.init();
  const command = { message_id: 1, date: 1, chat: { id: Number(user), type: 'private' as const, first_name: 'Mock' },
    from: { id: Number(user), is_bot: false, first_name: 'Mock' }, text: '/admin',
    entities: [{ offset: 0, length: 6, type: 'bot_command' as const }] };
  await telegramBot.handleUpdate({ update_id: 1, message: command });
  assert.equal(mock.state.messages.at(-1), 'Bạn không có quyền quản trị.');
  const access = await app.inject({ method: 'POST', url: '/channel/access', headers: defaultHeaders, payload: { userId: String(user) } });
  assert.equal(access.statusCode, 200, access.body);
  const headers = { authorization: 'Bearer ' + access.json().token };
  const me = await app.inject({ url: '/channel/me', headers });
  assert.equal(me.json().id, String(user));
  const other = await app.inject({ method: 'POST', url: '/channel/topups', headers,
    payload: { userId: String(user + 1n), amount: 50_000, requestId: requestId() } });
  assert.equal(other.statusCode, 403);
  const script = await app.inject({ url: '/checkout.js' });
  assert.doesNotThrow(() => new Function(script.body));
});

test('Timeout Canboso và tự đóng đơn chưa thanh toán hết hạn', async () => {
  mock.state.stallMs = 200;
  const slow = new Canboso(redis, base, 'mock-key', 40);
  await assert.rejects(slow.products(), error => error instanceof SupplierError && error.status === 0);
  mock.state.stallMs = 0;
  const placing = await order('TRANSFER', { email: 'mock@example.test' });
  assert.equal(placing.statusCode, 200, placing.body);
  const { id, payment } = placing.json();
  await db.$transaction([
    db.order.update({ where: { id }, data: { expiresAt: new Date(0) } }),
    db.paymentIntent.update({ where: { id: payment.id }, data: { expiresAt: new Date(0) } }),
  ]);
  await engine.tick();
  assert.equal((await orderRow(id)).status, 'CANCELLED');
  await webhook(receipt(payment.code, 40_000));
  assert.equal((await orderRow(id)).paymentStatus, 'UNPAID');
});

test('VA BIDV khớp theo subAccount và áp dụng hạn mức chuyển khoản', async () => {
  const va = 'MOCKVA123';
  const service = await server(db, crypto, { ...config, SEPAY_ACCOUNT_MODE: 'va', SEPAY_BANK_ACCOUNT: va,
    SEPAY_BANK_CODE: 'BIDV', SEPAY_MAX_TRANSFER: 499_000_000 }, async () => {});
  try {
    const tooHigh = await service.inject({ method: 'POST', url: '/channel/topups', headers: defaultHeaders,
      payload: { userId: String(user), amount: 500_000_000, requestId: requestId() } });
    assert.equal(tooHigh.statusCode, 400);
    const top = await service.inject({ method: 'POST', url: '/channel/topups', headers: defaultHeaders,
      payload: { userId: String(user), amount: 50_000, requestId: requestId() } });
    assert.equal(top.statusCode, 200, top.body);
    assert.match(top.json().qr, /acc=MOCKVA123&bank=BIDV/);
    const wrong = receipt(top.json().code, 50_000);
    const right = receipt(top.json().code, 50_000);
    for (const [event, expected, subAccount] of [[wrong, 'WRONG_ACCOUNT_OR_DIRECTION', 'WRONGVA'], [right, 'MATCHED', va]] as const) {
      const res = await service.inject({ method: 'POST', url: '/webhooks/sepay',
        headers: { authorization: 'Apikey ' + config.SEPAY_WEBHOOK_SECRET },
        payload: { ...event, accountNumber: 'MAINMOCKACCOUNT', subAccount } });
      assert.equal(res.statusCode, 200, res.body);
      const row = await db.paymentTransaction.findUniqueOrThrow({ where: { id: 'sepay:' + event.id } });
      assert.equal(row.outcome, expected);
    }
  } finally {
    await service.close();
  }
});

test('Trang quản trị bảo vệ phiên, chỉnh nội dung và cập nhật giá theo giá vốn', async () => {
  const { issueAdminCode } = await import('../src/admin.js');
  const origin = new URL(config.PUBLIC_BASE_URL!).origin;
  const adminUrl = '/admin-store/api';
  assert.equal((await app.inject({ url: '/admin-store/' })).statusCode, 200);
  const script = await app.inject({ url: '/admin-store/app.js' });
  assert.doesNotThrow(() => new Function(script.body));
  assert.equal((await app.inject({ url: adminUrl + '/products' })).statusCode, 401);
  const code = await issueAdminCode(db, config.ADMIN_IDS[0]);
  const login = (from: string, secret = code) => app.inject({
    method: 'POST', url: adminUrl + '/login', headers: { origin: from }, payload: { code: secret },
  });
  assert.equal((await login('https://other.test')).statusCode, 403);
  assert.equal((await login(origin, await issueAdminCode(db, user))).statusCode, 401);
  const opened = await login(origin);
  assert.equal(opened.statusCode, 200, opened.body);
  assert.equal((await login(origin)).statusCode, 401);
  const cookie = String(opened.headers['set-cookie']).split(';')[0];
  const headers = { origin, cookie };
  const get = () => app.inject({ url: adminUrl + '/products/' + productId, headers: { cookie } });
  const patch = (priceMode: string, priceValue: string) => app.inject({
    method: 'PATCH', url: adminUrl + '/products/' + productId, headers,
    payload: { name: 'Sản phẩm chỉnh trên web', description: 'Mô tả mới', priceMode, priceValue, visible: true },
  });
  const current = (await get()).json();
  const fixed = await patch('FIXED', String(BigInt(current.cost) - 1n));
  assert.equal(fixed.statusCode, 200, fixed.body);
  assert.equal(fixed.json().paused, true);
  const markup = await patch('MARKUP', '5000');
  assert.equal(markup.statusCode, 200, markup.body);
  assert.equal(markup.json().paused, false);
  assert.equal(BigInt(markup.json().sale), BigInt(markup.json().cost) + 5000n);
  mock.state.amount += 3000;
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  assert.equal(BigInt((await get()).json().sale), BigInt(markup.json().sale) + 3000n);
  const percentage = await patch('PERCENT', '2000');
  assert.equal(percentage.statusCode, 200, percentage.body);
  mock.state.amount += 2000;
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  const updated = (await get()).json();
  assert.equal(updated.name, 'Sản phẩm chỉnh trên web');
  assert.equal(updated.description, 'Mô tả mới');
  assert.equal(BigInt(updated.sale), BigInt(updated.cost) + (BigInt(updated.cost) * 2000n + 9999n) / 10000n);
  const edited = await app.inject({ url: adminUrl + '/products?q=' + productId + '&status=live', headers: { cookie } });
  assert(edited.json().rows.some((row: { id: number }) => row.id === productId));
  const logout = await app.inject({ method: 'POST', url: adminUrl + '/logout', headers });
  assert.equal(logout.statusCode, 200);
  assert.equal((await get()).statusCode, 401);
});

test('Chọn sản phẩm trong Telegram hỏi số lượng ngay', async () => {
  mock.state.kind = 'account';
  await syncCatalog(db, supplier, config.ADMIN_IDS);
  await db.product.update({ where: { id: productId }, data: { priceMode: 'FIXED', priceValue: 191000n, maxQty: 346 } });
  const bot = telegram(db, config, crypto, supplier, async () => {}, report, base).bot;
  await bot.init();
  const from = { id: Number(user), is_bot: false, first_name: 'Mock' };
  const chat = { id: from.id, type: 'private' as const, first_name: 'Mock' };
  const message = { message_id: 123, date: 1, chat, text: 'Danh mục' };
  await bot.handleUpdate({ update_id: 2, callback_query: {
    id: 'select-product', from, message, chat_instance: 'mock-chat', data: 'product:' + productId,
  } });
  assert.match(mock.state.messages.at(-1) ?? '', /Sản phẩm chỉnh trên web[\s\S]+Vui lòng nhập số lượng/);
  await bot.handleUpdate({ update_id: 3, message: { message_id: 124, date: 2, chat, from, text: '2' } });
  assert.match(mock.state.messages.at(-1) ?? '', /XÁC NHẬN ĐƠN HÀNG[\s\S]+382.000/);
  const saved = await db.order.findFirstOrThrow({ where: { userId: user, amount: 382000n }, include: { items: true, intents: true } });
  assert.equal(saved.items[0].quantity, 2);
  assert.equal(saved.intents[0].amount, saved.amount);
  const access = await app.inject({ method: 'POST', url: '/channel/access', headers: defaultHeaders, payload: { userId: String(user) } });
  const headers = { authorization: 'Bearer ' + access.json().token };
  const pending = await app.inject({ url: '/channel/pending', headers });
  assert.equal(pending.statusCode, 200, pending.body);
  const selected = pending.json().find((row: { id: string }) => row.id === saved.id);
  assert.match(saved.publicCode, /^MĐ[0-9]{9}$/);
  assert.equal(selected.publicCode, saved.publicCode);
  assert.equal(selected.quantity, 2);
  assert.equal(selected.payment.amount, '382000');
  assert.equal(selected.payment.code, saved.intents[0].code);
  assert.equal(saved.paymentStatus, 'UNPAID');
});
