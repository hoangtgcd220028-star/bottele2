import Fastify, { type FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { adminRoutes } from './admin.js';
import { checkoutHtml, checkoutJs } from './checkout.js';
import rateLimit from '@fastify/rate-limit';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Config } from './config.js';
import { type Encryption, sameSecret, UserError } from './security.js';
import { createOrder, customerId, lockOrder, markPaid, moneyInput, orderRequest, paymentIntent, price, quantityRange, walletChange } from './store.js';

const eventSchema = z.object({
  id: z.number().int().positive(), accountNumber: z.string().trim(), subAccount: z.string().trim().nullish(), transferType: z.enum(['in', 'out']),
  transferAmount: z.number().int().positive(), referenceCode: z.string().max(300),
  code: z.string().nullish(), content: z.string().max(1000), transactionDate: z.string(),
});
const testEventSchema = z.object({ id: z.literal(0) });
export type BankEvent = z.infer<typeof eventSchema>;

function bankTime(date: string) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date)) return NaN;
  return Date.parse(date.replace(' ', 'T') + '+07:00');
}

export async function bankTransfer(db: PrismaClient, crypto: Encryption, event: BankEvent, bankAccount: string, accountMode: 'main' | 'va') {
  const id = 'sepay:' + event.id;
  return db.$transaction(async tx => {
    if (await tx.paymentTransaction.findUnique({ where: { id } })) return 'DUPLICATE';
    const created = await tx.webhookEvent.createMany({ data: { id, payload: crypto.seal(event, id) }, skipDuplicates: true });
    if (!created.count) return 'DUPLICATE';
    const codes = new Set([event.code ?? '', event.content].flatMap(text =>
      text.toUpperCase().match(/(?<![A-Z0-9])BT[A-F0-9]{16}(?![A-Z0-9])/g) ?? []));
    const code = codes.size === 1 ? [...codes][0] : undefined;
    const receivingAccount = accountMode === 'va' ? event.subAccount : event.subAccount ? undefined : event.accountNumber;
    const validBank = event.transferType === 'in' && receivingAccount === bankAccount;
    const intent = validBank && code ? await tx.paymentIntent.findUnique({ where: { code } }) : null;
    const amount = BigInt(event.transferAmount);

    if (intent) await tx.$queryRaw`SELECT id FROM payment_intents WHERE id = ${intent.id} FOR UPDATE`;
    const current = intent ? await tx.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } }) : null;
    const paidAt = bankTime(event.transactionDate);
    let outcome = 'MATCHED';
    if (!validBank) outcome = 'WRONG_ACCOUNT_OR_DIRECTION';
    else if (!current) outcome = 'UNKNOWN';
    else if (current.settledAt) outcome = 'ALREADY_SETTLED';
    else if (!Number.isFinite(paidAt) || paidAt < Math.floor(current.createdAt.getTime() / 1000) * 1000 || paidAt >= current.expiresAt.getTime()
      || current.expiresAt.getTime() <= Date.now()) outcome = 'LATE_OR_INVALID_DATE';
    else if (amount !== current.amount) outcome = amount < current.amount ? 'UNDERPAID' : 'OVERPAID';
    else if (current.orderId) {
      const order = await lockOrder(tx, current.orderId);
      if (order.paymentStatus !== 'UNPAID' || order.status !== 'PENDING') outcome = 'ORDER_REVIEW';
      else await markPaid(tx, order.id);
    } else {
      await walletChange(tx, current.userId, amount, id, 'SePay nạp ví');
    }
    if (outcome === 'MATCHED' && current) {
      await tx.paymentIntent.update({ where: { id: current.id }, data: { settledAt: new Date() } });
    }
    await tx.paymentTransaction.create({ data: { id, amount, outcome, reference: event.referenceCode, intentId: current?.id } });
    return outcome;
  });
}

export async function server(db: PrismaClient, crypto: Encryption, config: Config, ready: () => Promise<void>, onSepayTest?: () => void) {
  const app = Fastify({ logger: false, bodyLimit: 32_768 });
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'Dữ liệu không hợp lệ.' });
    if (error instanceof UserError) return reply.code(409).send({ error: error.message });
    const status = error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    return reply.code(status).send({ error: status >= 500 ? 'Lỗi hệ thống.' : 'Yêu cầu không hợp lệ.' });
  });
  app.get('/health', async (_req, reply) => {
    try { await ready(); return { ok: true }; }
    catch { return reply.code(503).send({ ok: false }); }
  });
  await adminRoutes(app, db, config);
  const required = config.SEPAY_ENABLED && config.SEPAY_WEBHOOK_SECRET && config.SEPAY_CHANNEL_KEY &&
    config.SEPAY_BANK_ACCOUNT && config.SEPAY_BANK_CODE;
  if (!required) return app;

  const describe = (intent: { id: string; code: string; expiresAt: Date; amount: bigint; settledAt: Date | null }) => {
    const params = new URLSearchParams({ acc: config.SEPAY_BANK_ACCOUNT!, bank: config.SEPAY_BANK_CODE!,
      amount: String(intent.amount), des: intent.code });
    return { id: intent.id, code: intent.code, expiresAt: intent.expiresAt, settledAt: intent.settledAt, amount: String(intent.amount), bank: config.SEPAY_BANK_CODE, account: config.SEPAY_BANK_ACCOUNT,
      accountName: config.SEPAY_ACCOUNT_NAME, qr: 'https://vietqr.app/img?' + params };
  };
  app.post('/webhooks/sepay', async (req, reply) => {
    if (!sameSecret(req.headers.authorization ?? '', 'Apikey ' + config.SEPAY_WEBHOOK_SECRET)) {
      return reply.code(401).send({ success: false });
    }
    // SePay Dashboard uses a mock ID of zero for its connection test.
    if (testEventSchema.safeParse(req.body).success) {
      onSepayTest?.();
      return { success: true };
    }
    await bankTransfer(db, crypto, eventSchema.parse(req.body), config.SEPAY_BANK_ACCOUNT!, config.SEPAY_ACCOUNT_MODE);
    return { success: true };
  });
  app.get('/checkout', async (_req, reply) => reply
    .header('Content-Security-Policy', "default-src 'self'; img-src 'self' https://vietqr.app; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    .header('Referrer-Policy', 'no-referrer').type('text/html; charset=utf-8').send(checkoutHtml));
  app.get('/checkout.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').send(checkoutJs));
  const service = (req: FastifyRequest) =>
    sameSecret(req.headers.authorization ?? '', 'Bearer ' + config.SEPAY_CHANNEL_KEY);
  const digest = (token: string) => createHash('sha256').update(token).digest('hex');
  const sessionSchema = z.object({ userId: customerId, until: z.number().int() });
  async function customer(req: FastifyRequest) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return null;
    const record = await db.setting.findUnique({ where: { key: 'checkout:' + digest(token) } });
    if (!record) return null;
    const session = sessionSchema.parse(JSON.parse(record.value));
    if (session.until < Date.now()) return null;
    return db.user.findFirst({ where: { id: session.userId, locked: false }, include: { wallet: true } });
  }
  async function owns(req: FastifyRequest, userId: bigint) {
    return service(req) || (await customer(req))?.id === userId;
  }
  await app.register(async channel => {
    channel.addHook('onRequest', async (req, reply) => {
      if (!service(req) && !await customer(req)) return reply.code(401).send({ error: 'Mã truy cập không hợp lệ hoặc đã hết hạn.' });
    });
    channel.post('/access', async (req, reply) => {
      if (!service(req)) return reply.code(403).send({ error: 'Cần quyền cấp phiên.' });
      const { userId } = z.object({ userId: customerId }).parse(req.body);
      const user = await db.user.findFirst({ where: { id: userId, locked: false } });
      if (!user) return reply.code(404).send({ error: 'Không tìm thấy khách hoạt động.' });
      const token = randomBytes(32).toString('hex');
      const until = Date.now() + 3_600_000;
      await db.$transaction(async tx => {
        await tx.$executeRaw`DELETE FROM settings WHERE CASE WHEN key LIKE 'checkout:%' THEN (value::jsonb->>'until')::bigint < ${BigInt(Date.now())} ELSE false END`;
        await tx.setting.create({ data: { key: 'checkout:' + digest(token), value: JSON.stringify({ userId: String(userId), until }) } });
      });
      return { token, expiresAt: new Date(until), url: new URL('/checkout', config.PUBLIC_BASE_URL).href };
    });
    channel.get('/me', async (req, reply) => {
      const user = await customer(req);
      if (!user) return reply.code(403).send({ error: 'Cần mã truy cập khách hàng.' });
      return { id: String(user.id), name: user.name, balance: String(user.wallet?.balance ?? 0n), transferLimit: config.SEPAY_MAX_TRANSFER };
    });
    channel.get('/catalog', async () => {
      const products = await db.product.findMany({ where: { visible: true, paused: false, supplierProduct: { active: true } },
        include: { supplierProduct: true, category: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
      const sold = await db.orderItem.groupBy({ by: ['productId'], where: {
        productId: { in: products.map(item => item.id) }, order: { status: 'COMPLETED', paymentStatus: 'PAID' },
      }, _sum: { quantity: true } });
      const soldByProduct = new Map(sold.map(row => [row.productId, row._sum.quantity ?? 0]));
      return products.map(item => ({
        sold: soldByProduct.get(item.id) ?? 0,
        id: item.id, name: item.name, description: item.description, category: item.category?.name,
        minQty: quantityRange(item, item.supplierProduct).min, maxQty: quantityRange(item, item.supplierProduct).max, stock: item.supplierProduct.stock,
        amount: String(price(item, item.supplierProduct)), kind: item.supplierProduct.kind, requirements: item.supplierProduct.requirements,
      }));
    });
    channel.post('/topups', async (req, reply) => {
      const data = z.object({ userId: customerId, amount: moneyInput.max(config.SEPAY_MAX_TRANSFER), requestId: z.uuid() }).parse(req.body);
      if (!await owns(req, data.userId)) return reply.code(403).send({ error: 'Sai chủ tài khoản.' });
      const intent = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${data.requestId}, 48))`;
        const found = await tx.paymentIntent.findUnique({ where: { requestId: data.requestId } });
        if (found) {
          if (found.userId !== data.userId || found.amount !== BigInt(data.amount)) throw new UserError('Mã yêu cầu đã được sử dụng.');
          return found;
        }
        const user = await tx.user.findUnique({ where: { id: data.userId } });
        if (!user || user.locked) throw new UserError('Tài khoản chưa đăng ký hoặc đang bị khóa.');
        const created = await paymentIntent(tx, user.id, BigInt(data.amount));
        return tx.paymentIntent.update({ where: { id: created.id }, data: { requestId: data.requestId } });
      });
      return describe(intent);
    });
    channel.get('/pending', async (req, reply) => {
      const user = await customer(req);
      if (!user) return reply.code(403).send();
      const rows = await db.order.findMany({ where: { userId: user.id, paymentStatus: 'UNPAID', status: 'PENDING',
        expiresAt: { gt: new Date() }, channel: 'TRANSFER' }, include: { items: true, intents: true }, orderBy: { createdAt: 'desc' } });
      return rows.filter(row => row.intents.length).map(row => ({ id: row.id, publicCode: row.publicCode, name: row.items[0].name,
        quantity: row.items[0].quantity, amount: String(row.amount), payment: describe(row.intents[0]) }));
    });
    channel.post('/pending/:id/wallet', async (req, reply) => {
      const user = await customer(req);
      if (!user) return reply.code(403).send();
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      return db.$transaction(async tx => {
        const row = await lockOrder(tx, id);
        if (row.userId !== user.id) throw new UserError('Sai chủ đơn.');
        if (row.channel === 'WALLET' && row.paymentStatus === 'PAID') return { ok: true };
        if (row.paymentStatus !== 'UNPAID' || row.status !== 'PENDING' || row.expiresAt <= new Date()) throw new UserError('Đơn đã đóng hoặc hết hạn.');
        await walletChange(tx, user.id, -row.amount, 'debit:' + id, 'Thanh toán đơn');
        await tx.order.update({ where: { id }, data: { channel: 'WALLET' } });
        await markPaid(tx, id);
        return { ok: true };
      });
    });
    channel.post('/orders', async (req, reply) => {
      const requestId = z.uuid().parse(req.headers['idempotency-key']);
      const data = orderRequest.parse(req.body);
      if (!await owns(req, data.userId)) return reply.code(403).send({ error: 'Sai chủ tài khoản.' });
      const { order, intent } = await createOrder(db, crypto, data, requestId, config.SEPAY_MAX_TRANSFER);
      return { id: order.id, publicCode: order.publicCode, amount: String(order.amount), status: order.status, paymentStatus: order.paymentStatus,
        payment: intent && describe(intent) };
    });
    channel.get('/payments/:id', async (req, reply) => {
      const id = z.object({ id: z.uuid() }).parse(req.params).id;
      const userId = z.object({ userId: customerId }).parse(req.query).userId;
      if (!await owns(req, userId)) return reply.code(403).send({ error: 'Sai chủ tài khoản.' });
      const intent = await db.paymentIntent.findFirst({ where: { id, userId },
        include: { transactions: { select: { id: true, amount: true, outcome: true, receivedAt: true } } } });
      if (!intent) return reply.code(404).send({ error: 'Không tìm thấy giao dịch.' });
      return { ...describe(intent), transactions: intent.transactions.map(row => ({ ...row, amount: String(row.amount) })) };
    });
  }, { prefix: '/channel' });
  return app;
}
