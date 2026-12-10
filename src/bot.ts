import { Bot, GrammyError, InlineKeyboard, InputFile, type Context } from 'grammy';
import { Prisma, FulfillmentStatus, PriceMode, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { issueAdminCode } from './admin.js';
import type { Config } from './config.js';
import { type Encryption, UserError } from './security.js';
import { createOrder, customerId, lockOrder, price, quantityRange, setting, transition, walletChange } from './store.js';
import { requirements, type SupplierAdapter } from './supplier.js';
import type { Messenger } from './worker.js';

const main = (admin = false) => {
  const keys = new InlineKeyboard().text('🛍 Sản phẩm', 'products:0').text('👛 Tài khoản', 'account').row()
    .text('📦 Đơn hàng', 'history:0').text('💬 Hỗ trợ', 'support');
  if (admin) keys.row().text('⚙️ Quản trị cửa hàng', 'a:home');
  return keys;
};
const back = () => new InlineKeyboard().text('‹ Trang chủ', 'home');
const layout = (body: string) => body.split('\n').map((line, index) => {
  const escaped = line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return index === 0 ? '<b>' + escaped + '</b>' : escaped;
}).join('\n');
const orderId = z.uuid();
const confirmation = new Map<bigint, { expires: number; token: string; execute: () => Promise<string> }>();

async function display(ctx: Context, body: string, keyboard = back()) {
  if (!ctx.callbackQuery) return ctx.reply(layout(body), { reply_markup: keyboard, parse_mode: 'HTML' });
  try { await ctx.editMessageText(layout(body), { reply_markup: keyboard, parse_mode: 'HTML' }); }
  catch (error) {
    if (!(error instanceof GrammyError && error.description.includes('message is not modified'))) throw error;
  }
}

export function telegram(db: PrismaClient, config: Config, crypto: Encryption, supplier: SupplierAdapter,
  requestSync: () => Promise<void>, report: (code: string) => void, apiRoot?: string) {
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN, apiRoot ? { client: { apiRoot } } : {});
  const isAdmin = (id: bigint) => config.ADMIN_IDS.includes(id);
  bot.catch(error => { report('telegram_update'); void error.ctx.reply(
    error.error instanceof UserError ? error.error.message : 'Không xử lý được yêu cầu. Vui lòng thử lại.',
  ).catch(() => {}); });

  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || !ctx.from) return;
    await next();
  });
  bot.command('start', async ctx => {
    const name = [ctx.from!.first_name, ctx.from!.last_name].filter(Boolean).join(' ').slice(0, 150);
    const id = BigInt(ctx.from!.id);
    await db.user.upsert({ where: { id }, create: { id, name }, update: { name } });
    await display(ctx, (await setting(db, 'name', config.APP_NAME)) + '\n\n🛍 Danh mục sản phẩm\n👛 Số dư và giao dịch ví\n📦 Theo dõi đơn hàng', main(isAdmin(BigInt(ctx.from!.id))));
  });
  bot.command(['support', 'paysupport'], async ctx => {
    await display(ctx, 'Hỗ trợ: @' + await setting(db, 'support', config.SUPPORT_USERNAME));
  });
  bot.callbackQuery('home', async ctx => {
    await ctx.answerCallbackQuery();
    await display(ctx, (await setting(db, 'name', config.APP_NAME)) + '\n\n🛍 Danh mục sản phẩm\n👛 Số dư và giao dịch ví\n📦 Theo dõi đơn hàng', main(isAdmin(BigInt(ctx.from!.id))));
  });
  bot.callbackQuery('support', async ctx => {
    await ctx.answerCallbackQuery();
    await display(ctx, 'Hỗ trợ: @' + await setting(db, 'support', config.SUPPORT_USERNAME));
  });
  bot.callbackQuery('account', async ctx => {
    await ctx.answerCallbackQuery();
    const id = BigInt(ctx.from.id);
    const user = await db.user.findUnique({ where: { id }, include: { wallet: { include: { _count: { select: { ledger: true } } } },
      _count: { select: { orders: true } } } });
    if (!user) return display(ctx, 'Gửi /start để đăng ký tài khoản.');
    await display(ctx, ['👛 Tài khoản', '', user.name, 'Telegram ID ' + id, 'Số dư ' + (user.wallet?.balance ?? 0n) + ' VND',
      'Giao dịch ví ' + (user.wallet?._count.ledger ?? 0), 'Tổng đơn ' + user._count.orders].join('\n'),
      back().row().text('Lịch sử ví', 'ledger:0').text('Đơn hàng', 'history:0'));
  });
  bot.callbackQuery(/^ledger:(\d{1,5})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const page = Number(ctx.match[1]);
    const ledger = await db.walletLedger.findMany({ where: { userId: BigInt(ctx.from.id) }, orderBy: { id: 'desc' }, skip: page * 8, take: 9 });
    const keys = back().row().text('Tài khoản', 'account').row();
    if (page) keys.text('Trước', 'ledger:' + (page - 1));
    if (ledger.length > 8) keys.text('Sau', 'ledger:' + (page + 1));
    await display(ctx, ledger.slice(0, 8).map(row => row.reason + ' · ' + row.delta + ' VND · ' + row.createdAt.toISOString()).join('\n') || 'Chưa có giao dịch ví.', keys);
  });
  bot.callbackQuery(/^products:(\d{1,5})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const page = Number(ctx.match[1]);
    const products = await db.product.findMany({ where: { visible: true, paused: false, supplierProduct: { active: true } },
      include: { category: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }], skip: page * 8, take: 9 });
    const keys = new InlineKeyboard();
    for (const item of products.slice(0, 8)) keys.text((item.category ? item.category.name + ' · ' : '') + item.name.slice(0, 55), 'product:' + item.id).row();
    if (page) keys.text('Trước', 'products:' + (page - 1));
    if (products.length > 8) keys.text('Sau', 'products:' + (page + 1));
    keys.row().text('Trang chủ', 'home');
    await display(ctx, products.length ? '🛍 Danh mục sản phẩm\nChọn sản phẩm để xem giá và thông tin chi tiết.' : '🛍 Danh mục sản phẩm\nCửa hàng chưa mở bán sản phẩm.', keys);
  });
  bot.callbackQuery(/^product:(\d{1,9})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const product = await db.product.findFirst({ where: { id: Number(ctx.match[1]), visible: true, paused: false,
      supplierProduct: { active: true } }, include: { supplierProduct: true, category: true } });
    const keys = back().row().text('Danh mục', 'products:0');
    if (!product) return display(ctx, 'Sản phẩm đang tạm dừng.', keys);
    const sold = await db.orderItem.aggregate({ where: { productId: product.id, order: { status: 'COMPLETED', paymentStatus: 'PAID' } },
      _sum: { quantity: true } });
    const range = quantityRange(product, product.supplierProduct);
    const format = new Intl.NumberFormat('vi-VN');
    const unit = price(product, product.supplierProduct);
    const details = ['📦 ' + product.name, '',
      '💰 Giá: ' + (unit === null ? 'Đang cập nhật' : format.format(unit) + ' ₫/tài khoản'),
      '📦 Tồn kho: ' + (product.supplierProduct.stock === null ? 'Theo nhà cung cấp' : format.format(product.supplierProduct.stock)),
      '📊 Đã bán: ' + format.format(sold._sum.quantity ?? 0),
      '', '📝 Mô tả:', product.description.slice(0, 2600) || 'Chưa có mô tả.'].join('\n');
    if (range.max < range.min || unit === null) return display(ctx, details + '\n\nSản phẩm hiện chưa thể đặt.', keys);
    await promptQuantity(ctx, product.id, range, details);
  });
  const quotes = new Map<number, { message: number; product: number; until: number; state: 'WAITING_QUANTITY' | 'WAITING_INPUT'; quantity?: number; email?: string; accounts?: string[]; months?: number; field?: 'email' | 'accounts' }>();
  async function quoteProduct(id: number) {
    return db.product.findFirst({ where: { id, visible: true, paused: false,
      supplierProduct: { active: true } }, include: { supplierProduct: true } });
  }

  bot.callbackQuery(/^quote:(\d{1,9})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const id = Number(ctx.match[1]);
    const product = await quoteProduct(id);
    if (!product) throw new UserError('Sản phẩm đang tạm dừng.');
    const { min, max } = quantityRange(product, product.supplierProduct);
    if (max < min) throw new UserError('Sản phẩm hiện không đủ tồn kho.');
    await promptQuantity(ctx, id, { min, max });
  });

  async function promptQuantity(ctx: Context, product: number, range: { min: number; max: number }, details?: string) {
    const prompt = '✏ Vui lòng nhập số lượng muốn mua (' + range.min + '–' + range.max + '):';
    const text = details ? layout(details + '\n\n' + prompt) : prompt;
    const reply = await ctx.reply(text, {
      parse_mode: 'HTML', reply_markup: { force_reply: true, input_field_placeholder: 'Số lượng' },
    });
    const now = Date.now();
    for (const [id, entry] of quotes) if (entry.until <= now) quotes.delete(id);
    quotes.set(ctx.from!.id, { message: reply.message_id, product, state: 'WAITING_QUANTITY', until: now + 5 * 60_000 });
  }
  bot.on('message:text', async (ctx, next) => {
    const pending = quotes.get(ctx.from.id);
    if (!pending || (ctx.message.reply_to_message && ctx.message.reply_to_message.message_id !== pending.message) || ctx.message.text.startsWith('/')) return next();
    if (Date.now() > pending.until) {
      quotes.delete(ctx.from.id);
      return ctx.reply('Phiên nhập số lượng đã hết hạn. Bạn mở lại sản phẩm nhé.');
    }
    const product = await quoteProduct(pending.product);
    if (!product) {
      quotes.delete(ctx.from.id);
      throw new UserError('Sản phẩm đang tạm dừng.');
    }
    const input = ctx.message.text.trim();
    const qty = pending.quantity ?? Number(input);
    const { min, max } = quantityRange(product, product.supplierProduct);
    if ((!pending.quantity && !/^\d+$/.test(input)) || !Number.isSafeInteger(qty) || qty < min || qty > max) {
      const reply = await ctx.reply(max >= min ? 'Vui lòng nhập lại số lượng từ ' + min + ' đến ' + max + '.' : 'Sản phẩm hiện không đủ tồn kho.',
        max >= min ? { reply_markup: { force_reply: true } } : {});
      if (max >= min) pending.message = reply.message_id;
      else quotes.delete(ctx.from.id);
      return;
    }
    const req = requirements.parse(product.supplierProduct.requirements);
    pending.quantity = qty;
    if (pending.field === 'email' && z.email().safeParse(input).success) pending.email = input;
    if (pending.field === 'accounts') {
      const accounts = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      if (accounts.length === qty && new Set(accounts.map(line => line.toLowerCase())).size === qty &&
        accounts.every(line => line.length <= 500)) pending.accounts = accounts;
    }
    if (req.slotMonths && req.allowedMonths?.includes(1)) pending.months = 1;
    const field = req.customerEmail && !pending.email ? 'email' : req.customerAccounts && !pending.accounts ? 'accounts' : undefined;
    if (field) {
      const prompt = field === 'email' ? 'Nhập email nhận sản phẩm:' : 'Nhập ' + qty + ' định danh tài khoản riêng biệt, mỗi dòng một tài khoản:';
      const reply = await ctx.reply(prompt, { reply_markup: { force_reply: true } });
      pending.message = reply.message_id;
      pending.state = 'WAITING_INPUT';
      pending.field = field;
      return;
    }
    const unit = price(product, product.supplierProduct);
    if (unit === null) throw new UserError('Giá đang được cập nhật.');
    const wallet = await db.wallet.findUnique({ where: { userId: BigInt(ctx.from.id) } });
    const format = new Intl.NumberFormat('vi-VN');
    const total = unit * BigInt(qty);
    const { order } = await createOrder(db, crypto, {
      userId: BigInt(ctx.from.id), productId: product.id, quantity: qty, email: pending.email, accounts: pending.accounts, months: pending.months, expectedAmount: String(total), payment: 'TRANSFER',
    }, cryptoRandom(), config.SEPAY_MAX_TRANSFER);
    quotes.delete(ctx.from.id);
    await display(ctx, ['🧾 XÁC NHẬN ĐƠN HÀNG', 'Mã đơn: ' + order.publicCode, 'Sản phẩm: ' + product.name, 'Số lượng: ' + qty,
      'Đơn giá: ' + format.format(unit) + ' ₫', 'Thành tiền: ' + format.format(total) + ' ₫',
      '💵 Tổng thanh toán: ' + format.format(order.amount) + ' ₫', '👛 Số dư ví hiện tại: ' + format.format(wallet?.balance ?? 0n) + ' ₫',
      'Đơn đã có tại kênh thanh toán độc lập của cửa hàng.'].join('\n'), back());
  });

  bot.callbackQuery(/^history:(\d{1,5})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const page = Number(ctx.match[1]);
    const orders = await db.order.findMany({ where: { userId: BigInt(ctx.from.id) }, include: { items: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: page * 8, take: 9 });
    const keys = new InlineKeyboard();
    for (const order of orders.slice(0, 8)) keys.text((order.items[0]?.name ?? 'Đơn').slice(0, 40) + ' · ' + order.publicCode, 'order:' + order.id).row();
    if (page) keys.text('Trước', 'history:' + (page - 1));
    if (orders.length > 8) keys.text('Sau', 'history:' + (page + 1));
    keys.row().text('Trang chủ', 'home');
    await display(ctx, orders.length ? '📦 Lịch sử đơn hàng\nChọn đơn để xem tình trạng và sản phẩm đã giao.' : '📦 Lịch sử đơn hàng\nBạn chưa có đơn hàng.', keys);
  });
  bot.callbackQuery(/^order:([0-9a-f-]{36})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const order = await db.order.findFirst({ where: { id: ctx.match[1], userId: BigInt(ctx.from.id) },
      include: { items: true, delivery: true } });
    if (!order) return display(ctx, 'Không tìm thấy đơn.');
    const keys = back().row().text('Lịch sử', 'history:0');
    if (order.status === 'COMPLETED' && order.delivery?.ciphertext && order.delivery.expiresAt > new Date()) {
      keys.row().text('Xem dữ liệu giao hàng', 'delivery:' + order.id);
    }
    await display(ctx, [order.publicCode, ...(order.items.map(item => item.name + ' × ' + item.quantity)),
      order.amount + ' ' + order.currency, order.paymentStatus + ' · ' + order.status].join('\n'), keys);
  });
  bot.callbackQuery(/^delivery:([0-9a-f-]{36})$/, async ctx => {
    await ctx.answerCallbackQuery();
    const row = await db.delivery.findFirst({ where: { orderId: ctx.match[1], expiresAt: { gt: new Date() },
      order: { userId: BigInt(ctx.from.id), status: 'COMPLETED', user: { locked: false } } } });
    if (!row?.ciphertext) throw new UserError('Dữ liệu giao hàng đã hết hạn hoặc không có quyền xem.');
    const contents = JSON.stringify(crypto.open(row.ciphertext, 'delivery:' + row.orderId), null, 2);
    const chunks = Array.from(contents);
    for (let offset = 0; offset < chunks.length; offset += 3300) {
      await ctx.reply(chunks.slice(offset, offset + 3300).join(''), { protect_content: true });
    }
  });

  function admin(ctx: Context) {
    return ctx.from && ctx.chat?.type === 'private' && isAdmin(BigInt(ctx.from.id));
  }
  const adminMenu = () => {
    const keys = new InlineKeyboard();
    if (config.PUBLIC_BASE_URL) keys.text('🛠 Mở quản trị sản phẩm', 'a:web').row();
    return keys.text('📊 Tổng quan', 'a:dashboard').text('💰 Số dư Canboso', 'a:balance').row()
      .text('📦 Sản phẩm', 'a:products').text('🔄 Đồng bộ', 'a:sync').row()
      .text('🧾 Đơn hàng', 'a:orders').text('👥 Khách hàng', 'a:customers').row()
      .text('🏦 Đối soát SePay', 'a:bank').text('⌨️ Lệnh', 'a:help').row().text('‹ Trang chủ', 'home');
  };
  bot.command('admin', async ctx => {
    if (!admin(ctx)) return ctx.reply('Bạn không có quyền quản trị.');
    await display(ctx, '⚙️ Quản trị cửa hàng', adminMenu());
  });
  bot.callbackQuery(/^a:(home|web)$/, async ctx => {
    if (!admin(ctx)) return ctx.answerCallbackQuery({ text: 'Bạn không có quyền quản trị.', show_alert: true });
    await ctx.answerCallbackQuery();
    if (ctx.match[1] === 'home' || !config.PUBLIC_BASE_URL) {
      return display(ctx, '⚙️ Quản trị cửa hàng', adminMenu());
    }
    const code = await issueAdminCode(db, BigInt(ctx.from.id));
    const url = new URL('/admin-store/', config.PUBLIC_BASE_URL);
    if (config.NODE_ENV === 'production') url.hash = code;
    const keys = new InlineKeyboard().url('🛠 Đăng nhập trang quản trị', url.href).row().text('‹ Quản trị', 'a:home');
    await ctx.reply('Mã đăng nhập dùng một lần, hết hạn sau 10 phút.\n\n<code>' + code + '</code>', {
      parse_mode: 'HTML', reply_markup: keys, protect_content: true,
    });
  });
  const help = [
    '/product ID FIXED|MARKUP|PERCENT GIÁ on|off TỐI_THIỂU TỐI_ĐA VỊ_TRÍ',
    '/label ID Tên | Mô tả | Danh mục',
    '/orders [TRẠNG_THÁI] [TRANG]', '/order UUID', '/retry UUID',
    '/resolve UUID retry|rejected Lý do đối soát',
    '/refund UUID Lý do hoặc mã chuyển hoàn',
    '/customers [TRANG]', '/customer TELEGRAM_ID', '/lock TELEGRAM_ID on|off',
    '/adjust TELEGRAM_ID SỐ_TIỀN(+/-) Lý do', '/settings name|support|maintenance|orders|syncInterval|notifications GIÁ_TRỊ',
    '/confirm MÃ', '/bank [TRANG]',
    'PERCENT dùng điểm cơ bản. 1500 tương ứng 15%. /resolve rejected chỉ sau khi Canboso xác nhận chưa giao và không thu tiền.',
    'Với TRANSFER, /refund chỉ ghi nhận sau khi hoàn ngoài hệ thống và đã có mã chuyển hoàn.',
  ].join('\n');
  async function listOrders(status?: FulfillmentStatus, page = 0) {
    const rows = await db.order.findMany({ where: { status }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: page * 10, take: 10 });
    return rows.map(row => row.publicCode + ' · ' + row.status + ' · ' + row.amount + ' VND').join('\n') || 'Chưa có đơn.';
  }
  async function listCustomers(page = 0) {
    const rows = await db.user.findMany({ orderBy: { id: 'asc' }, skip: page * 10, take: 10, include: { wallet: true } });
    return rows.map(row => row.id + ' · ' + row.name + ' · ' + (row.wallet?.balance ?? 0n) + ' VND').join('\n') || 'Chưa có khách.';
  }
  async function listBank(page = 0) {
    const rows = await db.paymentTransaction.findMany({ orderBy: { receivedAt: 'desc' }, skip: page * 12, take: 12 });
    return rows.map(row => row.id + ' · ' + row.outcome + ' · ' + row.amount + ' VND · ' + row.reference).join('\n').slice(0, 3800) || 'Chưa có giao dịch ngân hàng.';
  }
  async function resolveOrderId(value: string) {
    const code = value.toUpperCase();
    if (!/^MĐ[0-9]{9}$/.test(code)) return orderId.parse(value);
    const row = await db.order.findUnique({ where: { publicCode: code }, select: { id: true } });
    if (!row) throw new UserError('Không tìm thấy đơn.');
    return row.id;
  }
  async function orderDetails(id: string) {
    const order = await db.order.findUnique({ where: { id }, include: { purchase: true,
      history: { orderBy: { id: 'desc' }, take: 10 }, items: true } });
    if (!order) return 'Không tìm thấy đơn.';
    return [order.publicCode + ' · Khách ' + order.userId, order.status + ' · ' + order.paymentStatus,
      order.amount + ' VND · Giá vốn ' + (order.cost ?? 'chưa ghi nhận'), 'Canboso ' + (order.purchase?.supplierOrderCode ?? 'chưa có mã'),
      ...order.items.map(item => item.name + ' × ' + item.quantity),
      ...order.history.map(row => row.createdAt.toISOString() + ' · ' + row.status + ' · ' + row.reason),
    ].join('\n').slice(0, 3900);
  }
  bot.callbackQuery(/^a:(dashboard|balance|products(?::[0-9]{1,5})?|sync|orders|customers|bank|help|order:(?:[0-9a-f-]{36}|MĐ[0-9]{9}))$/, async ctx => {
    if (!admin(ctx)) return ctx.answerCallbackQuery({ text: 'Bạn không có quyền quản trị.', show_alert: true });
    await ctx.answerCallbackQuery();
    const action = ctx.match[1];
    let body = help;
    const keys = new InlineKeyboard().text('‹ Quản trị', 'a:home').text('📊 Tổng quan', 'a:dashboard');
    if (action === 'balance') {
      const balance = await supplier.balance();
      body = 'Số dư Canboso ' + balance.balance + ' ' + balance.currency;
    } else if (action === 'dashboard') {
      const [sold, cost, orders, users, waiting, balance] = await Promise.all([
        db.order.aggregate({ where: { paymentStatus: 'PAID' }, _sum: { amount: true } }),
        db.order.aggregate({ where: { purchase: { is: { supplierOrderCode: { not: null } } }, costCurrency: 'VND' }, _sum: { cost: true } }),
        db.order.count(), db.user.count(), db.order.count({ where: { paymentStatus: 'PAID', status: { notIn: ['COMPLETED', 'FAILED', 'CANCELLED'] } } }),
        supplier.balance().catch(() => null),
      ]);
      const revenue = sold._sum.amount ?? 0n;
      const capital = cost._sum.cost ?? new Prisma.Decimal(0);
      body = ['Doanh thu sau hoàn ' + revenue + ' VND', 'Giá vốn đã phát sinh ' + capital + ' VND',
        'Chênh lệch gộp ' + new Prisma.Decimal(revenue.toString()).minus(capital) + ' VND',
        'Phí thanh toán: SePay webhook chưa cung cấp số liệu', 'Đơn ' + orders, 'Khách ' + users, 'Đơn chờ ' + waiting,
        'Số dư Canboso ' + (balance ? balance.balance + ' ' + balance.currency : 'chưa lấy được')].join('\n');
    } else if (action === 'sync') {
      await requestSync();
      body = 'Đã đưa yêu cầu đồng bộ vào hàng đợi.';
    } else if (action === 'products' || action.startsWith('products:')) {
      const page = Number(action.split(':')[1] ?? 0);
      const rows = await db.product.findMany({ skip: page * 12, take: 13, orderBy: { id: 'asc' }, include: { supplierProduct: true } });
      keys.row();
      if (page > 0) keys.text('Trước', 'a:products:' + (page - 1));
      if (rows.length > 12) keys.text('Sau', 'a:products:' + (page + 1));
      body = rows.slice(0, 12).map(row => '#' + row.id + ' · ' + row.name + ' · ' + (row.visible && !row.paused ? 'đang bán' : 'tạm dừng') +
        ' · giá ' + price(row, row.supplierProduct) + ' · nhập ' + row.supplierProduct.cost + ' · tồn ' +
        (row.supplierProduct.stock ?? '?')).join('\n').slice(0, 3900) || 'Hãy đồng bộ danh mục.';
    } else if (action === 'orders') body = await listOrders();
    else if (action === 'customers') body = await listCustomers();
    else if (action === 'bank') body = await listBank();
    else if (action.startsWith('order:')) body = await orderDetails(await resolveOrderId(action.slice(6)));
    await display(ctx, body, keys);
  });

  bot.command(['product', 'label', 'orders', 'order', 'retry', 'resolve', 'refund', 'customers', 'customer', 'lock', 'adjust',
    'settings', 'confirm', 'bank'], async ctx => {
    if (!admin(ctx)) return ctx.reply('Bạn không có quyền quản trị.');
    const actor = BigInt(ctx.from!.id);
    const command = ctx.message!.text.split(/[\s@]/)[0].slice(1);
    const raw = ctx.match.trim();
    const args = raw.split(/\s+/);
    const [first, second, third] = args;
    const page = (value?: string) => value ? z.coerce.number().int().min(0).max(10000).parse(value) : 0;
    let result = 'Đã lưu.';
    if (command === 'orders') result = await listOrders(first ? z.enum(FulfillmentStatus).parse(first) : undefined, page(second));
    else if (command === 'order') result = await orderDetails(await resolveOrderId(first));
    else if (command === 'customers') result = await listCustomers(page(first));
    else if (command === 'bank') result = await listBank(page(first));
    else if (command === 'customer') {
      const id = customerId.parse(first);
      const user = await db.user.findUnique({ where: { id }, include: { wallet: { include: { ledger: { orderBy: { id: 'desc' }, take: 10 } } } } });
      result = user ? [user.name + ' · ' + id, (user.locked ? 'Đã khóa' : 'Hoạt động') + ' · ' + (user.wallet?.balance ?? 0n) + ' VND',
        ...(user.wallet?.ledger ?? []).map(row => row.reason + ' · ' + row.delta + ' VND')].join('\n') : 'Không tìm thấy khách.';
    } else if (command === 'product') {
      const id = z.coerce.number().int().positive().parse(first);
      const priceMode = z.enum(PriceMode).parse(second);
      const priceValue = BigInt(z.coerce.number().int().positive().max(1_000_000_000).parse(third));
      const visible = z.enum(['on', 'off']).parse(args[3]) === 'on';
      const minQty = z.coerce.number().int().min(1).max(1000).parse(args[4]);
      const maxQty = z.coerce.number().int().min(minQty).max(1000).parse(args[5]);
      const position = z.coerce.number().int().min(0).max(1_000_000).parse(args[6]);
      await db.$transaction(async tx => {
        const current = await tx.product.findUniqueOrThrow({ where: { id }, include: { supplierProduct: true } });
        const amount = price({ ...current, priceMode, priceValue }, current.supplierProduct);
        const paused = amount === null || new Prisma.Decimal(amount.toString()).lte(current.supplierProduct.cost);
        await tx.product.update({ where: { id }, data: { priceMode, priceValue, visible, paused, minQty, maxQty, position } });
        await tx.auditLog.create({ data: { actor, action: command, target: first, reason: raw.slice(0, 500) } });
      });
    } else if (command === 'label') {
      const id = z.coerce.number().int().positive().parse(first);
      const [name, description, category] = raw.slice(first.length).split('|').map(x => x.trim());
      const fields = z.tuple([z.string().min(1).max(100), z.string().max(2500), z.string().max(80)]).parse([name, description, category]);
      await db.$transaction(async tx => {
        const group = fields[2] ? await tx.category.upsert({ where: { name: fields[2] }, create: { name: fields[2] }, update: {} }) : null;
        await tx.product.update({ where: { id }, data: { name: fields[0], description: fields[1], categoryId: group?.id ?? null } });
        await tx.auditLog.create({ data: { actor, action: command, target: first, reason: 'Cập nhật nhãn sản phẩm' } });
      });
    } else if (command === 'settings') {
      const key = z.enum(['name', 'support', 'maintenance', 'orders', 'syncInterval', 'notifications']).parse(first);
      const text = raw.slice(first.length).trim();
      const value = key === 'syncInterval' ? String(z.coerce.number().int().min(60).max(86400).parse(text))
        : key === 'name' ? z.string().min(1).max(50).parse(text)
        : key === 'support' ? z.string().regex(/^[A-Za-z0-9_]{3,32}$/).parse(text)
        : z.enum(['true', 'false']).parse(text);
      await db.$transaction(async tx => {
        await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
        await tx.auditLog.create({ data: { actor, action: command, target: key, reason: value } });
      });
    } else if (command === 'lock') {
      const id = customerId.parse(first);
      const locked = z.enum(['on', 'off']).parse(second) === 'on';
      await db.$transaction(async tx => {
        await tx.user.update({ where: { id }, data: { locked } });
        await tx.auditLog.create({ data: { actor, action: command, target: first, reason: second } });
      });
    } else if (command === 'confirm') {
      const pending = confirmation.get(actor);
      if (!pending || pending.token !== first || pending.expires < Date.now()) throw new UserError('Mã xác nhận hết hạn hoặc không đúng.');
      confirmation.delete(actor);
      result = await pending.execute();
    } else {
      const token = cryptoRandom();
      let execute: () => Promise<string>;
      if (command === 'adjust') {
        const id = customerId.parse(first);
        const delta = BigInt(z.coerce.number().int().min(-1_000_000_000).max(1_000_000_000).refine(x => x !== 0).parse(second));
        const reason = z.string().min(3).max(300).parse(args.slice(2).join(' '));
        execute = () => db.$transaction(async tx => {
          const ledger = await walletChange(tx, id, delta, 'admin:' + token, reason);
          await tx.auditLog.create({ data: { actor, action: command, target: first, reason: String(delta) + ' VND · ' + reason } });
          return 'Số dư sau điều chỉnh ' + ledger.balanceAfter + ' VND';
        });
      } else {
        const id = await resolveOrderId(first);
        const resolution = command === 'resolve' ? z.enum(['retry', 'rejected']).parse(second) : undefined;
        const reason = command === 'retry' ? 'Yêu cầu thử lại' : z.string().min(5).max(300).parse(args.slice(command === 'resolve' ? 2 : 1).join(' '));
        execute = () => db.$transaction(async tx => {
          const order = await lockOrder(tx, id);
          if (order.paymentStatus !== 'PAID') throw new UserError('Đơn chưa thanh toán hoặc đã hoàn.');
          const purchase = await tx.supplierPurchase.findUnique({ where: { orderId: id } });
          if (command === 'refund') {
            if (['PROCESSING', 'WAITING_FULFILLMENT', 'COMPLETED'].includes(order.status)
              || (purchase && order.status !== 'FAILED')) throw new UserError('Cần kết quả đối soát an toàn trước khi hoàn.');
            await transition(tx, id, 'CANCELLED', reason, {}, 'REFUND_PENDING');
            if (order.channel === 'WALLET') await walletChange(tx, order.userId, order.amount, 'refund:' + id, reason);
            await transition(tx, id, 'CANCELLED', reason, {}, 'REFUNDED');
          } else if (resolution === 'rejected') {
            if (order.status !== 'MANUAL_REVIEW') throw new UserError('Đơn chưa ở trạng thái đối soát.');
            await transition(tx, id, 'FAILED', reason);
          } else {
            const eligible = command === 'resolve' ? order.status === 'MANUAL_REVIEW'
              : ['WAITING_STOCK', 'WAITING_SUPPLIER_FUNDS', 'WAITING_FULFILLMENT', 'QUEUED'].includes(order.status);
            if (!eligible) throw new UserError('Đơn chưa đủ điều kiện thử lại.');
            if (purchase && !purchase.supplierOrderCode) await tx.supplierPurchase.update({ where: { orderId: id }, data: { attempts: 0 } });
            const status = purchase?.supplierOrderCode ? 'WAITING_FULFILLMENT' : purchase ? 'PROCESSING' : 'QUEUED';
            await transition(tx, id, status, reason, { dueAt: new Date() });
          }
          await tx.auditLog.create({ data: { actor, action: command, target: id, reason } });
          return 'Đã cập nhật đơn ' + order.publicCode;
        });
      }
      confirmation.set(actor, { token, execute, expires: Date.now() + 120_000 });
      result = 'Xác nhận trong 2 phút bằng /confirm ' + token;
    }
    await ctx.reply(result);
  });

  const messenger: Messenger = {
    async send(userId, text, options) {
      if (options?.delivery) {
        await bot.api.sendDocument(Number(userId), new InputFile(Buffer.from(text), 'tai-khoan.txt'), { protect_content: true });
        return;
      }
      const id = options?.admin ? text.split('\n').find(line => line.startsWith('Đơn '))?.slice(4) : undefined;
      const keyboard = id ? new InlineKeyboard().text('Kiểm tra số dư', 'a:balance').text('Xem đơn', 'a:order:' + id) : undefined;
      await bot.api.sendMessage(Number(userId), text.slice(0, 4000), { reply_markup: keyboard, protect_content: true });
    },
  };
  return { bot, messenger };
}
function cryptoRandom() { return globalThis.crypto.randomUUID(); }
