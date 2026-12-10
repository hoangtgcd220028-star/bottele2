import { randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient, type FulfillmentStatus, type PaymentStatus, type Product, type SupplierProduct } from '@prisma/client';
import { z } from 'zod';
import { type SupplierAdapter, requirements, purchasePayload } from './supplier.js';
import { type Encryption, UserError } from './security.js';

export type Tx = Prisma.TransactionClient;
export const pendingStatuses: FulfillmentStatus[] = ['QUEUED', 'WAITING_SUPPLIER_FUNDS', 'WAITING_STOCK', 'PROCESSING', 'WAITING_FULFILLMENT'];
export const moneyInput = z.number().int().min(1).max(1_000_000_000);
export const customerId = z.string().regex(/^[1-9]\d{0,15}$/).transform(BigInt);
export const orderRequest = z.strictObject({
  userId: customerId, productId: z.number().int().positive(), quantity: z.number().int().min(1).max(1000),
  email: z.email().max(254).optional(), accounts: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  months: z.number().int().positive().optional(), expectedAmount: z.string().regex(/^\d{1,10}$/).optional(), payment: z.enum(['TRANSFER', 'WALLET']),
});

export function price(product: Product, source: SupplierProduct) {
  if (source.currency !== 'VND') return null;
  const cost = BigInt(source.cost.toFixed(0));
  if (product.priceMode === 'FIXED') return product.priceValue;
  if (product.priceMode === 'MARKUP') return cost + product.priceValue;
  return cost + (cost * product.priceValue + 9999n) / 10000n;
}

export function quantityRange(product: Product, source: SupplierProduct) {
  const req = requirements.parse(source.requirements);
  const fixed = req.quantityFixed ?? (source.kind === 'slot' ? 1 : undefined);
  return {
    min: Math.max(product.minQty, fixed ?? 1),
    max: Math.min(product.maxQty, fixed ?? 1000, source.stock ?? 1000, req.customerAccounts ? 100 : 1000),
  };
}

export async function setting(db: Tx, key: string, fallback = '') {
  return (await db.setting.findUnique({ where: { key } }))?.value ?? fallback;
}

export async function lockOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
  return tx.order.findUniqueOrThrow({ where: { id } });
}

export async function transition(tx: Tx, id: string, status: FulfillmentStatus, reason: string,
  update: Prisma.OrderUncheckedUpdateInput = {}, paymentStatus?: PaymentStatus) {
  const order = await tx.order.update({ where: { id }, data: { ...update, status, paymentStatus } });
  await tx.orderStatusHistory.create({ data: { orderId: id, status, paymentStatus: order.paymentStatus, reason } });
  return order;
}

export async function walletChange(tx: Tx, userId: bigint, delta: bigint, reference: string, reason: string) {
  await tx.wallet.upsert({ where: { userId }, create: { userId }, update: {} });
  await tx.$queryRaw`SELECT "userId" FROM wallets WHERE "userId" = ${userId} FOR UPDATE`;
  const existing = await tx.walletLedger.findUnique({ where: { reference } });
  if (existing) {
    if (existing.userId !== userId || existing.delta !== delta) throw new UserError('Mã giao dịch đã được sử dụng.');
    return existing;
  }
  const wallet = await tx.wallet.findUniqueOrThrow({ where: { userId } });
  const balanceAfter = wallet.balance + delta;
  if (balanceAfter < 0n) throw new UserError('Số dư ví không đủ.');
  await tx.wallet.update({ where: { userId }, data: { balance: balanceAfter } });
  return tx.walletLedger.create({ data: { userId, delta, balanceAfter, reference, reason } });
}

export async function markPaid(tx: Tx, id: string, now = new Date()) {
  await transition(tx, id, 'QUEUED', 'Thanh toán đã đối soát', { paidAt: now, dueAt: now }, 'PAID');
  const order = await tx.order.findUniqueOrThrow({ where: { id } });
  await tx.notification.createMany({ data: { key: 'customer:paid:' + id, chatId: order.userId,
    body: '✅ Đã nhận thanh toán cho đơn ' + order.publicCode + '. Cửa hàng đang chuẩn bị giao sản phẩm.' }, skipDuplicates: true });
  await tx.outboxEvent.upsert({ where: { key: id }, create: { key: id }, update: {} });
}

export async function paymentIntent(tx: Tx, userId: bigint, amount: bigint, orderId?: string, expiresAt = expiry()) {
  return tx.paymentIntent.create({ data: {
    userId, amount, orderId, expiresAt, code: 'BT' + randomBytes(8).toString('hex').toUpperCase(),
  } });
}
const expiry = () => new Date(Date.now() + 30 * 60_000);

export async function createOrder(db: PrismaClient, crypto: Encryption, data: z.infer<typeof orderRequest>, requestId: string, transferLimit: number) {
  const requestFingerprint = crypto.fingerprint(JSON.stringify({ ...data, userId: String(data.userId) }));
  return db.$transaction(async tx => {
    // A stable request identifier protects external callers from charging the wallet twice.
    await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${requestId}, 47))`;
    const existing = await tx.order.findUnique({ where: { id: requestId }, include: { intents: true } });
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) throw new UserError('Mã yêu cầu đã được sử dụng.');
      return { order: existing, intent: existing.intents[0] };
    }
    const user = await tx.user.findUnique({ where: { id: data.userId } });
    if (!user || user.locked) throw new UserError('Tài khoản chưa đăng ký hoặc đang bị khóa.');
    if (await setting(tx, 'maintenance') === 'true' || await setting(tx, 'orders') === 'false') {
      throw new UserError('Cửa hàng đang tạm dừng nhận đơn.');
    }
    const product = await tx.product.findUnique({ where: { id: data.productId }, include: { supplierProduct: true } });
    if (!product?.visible || product.paused || !product.supplierProduct.active) throw new UserError('Sản phẩm đang tạm dừng.');
    const source = product.supplierProduct;
    const unit = price(product, source);
    if (unit === null || new Prisma.Decimal(unit.toString()).lte(source.cost) || unit <= 0n) throw new UserError('Sản phẩm đang tạm dừng.');
    const req = requirements.parse(source.requirements);
    const range = quantityRange(product, source);
    if (data.quantity < range.min || data.quantity > range.max) throw new UserError('Số lượng không hợp lệ hoặc hết hàng.');
    if (Boolean(req.customerEmail) !== Boolean(data.email)) throw new UserError('Thông tin email không khớp yêu cầu sản phẩm.');
    if (Boolean(req.customerAccounts) !== Boolean(data.accounts)
      || (data.accounts && (new Set(data.accounts.map(x => x.toLowerCase())).size !== data.quantity || data.accounts.length !== data.quantity))) {
      throw new UserError('Cần đúng số tài khoản riêng biệt theo số lượng đã đặt.');
    }
    if (Boolean(req.slotMonths) !== Boolean(data.months) || (data.months !== undefined && !req.allowedMonths?.includes(data.months))) {
      throw new UserError('Thời hạn không hợp lệ.');
    }
    const payload = purchasePayload.parse({
      product_id: source.externalId, quantity: data.quantity, customer_email: data.email,
      customer_accounts: data.accounts, slot_months: data.months,
    });
    // Swagger supplies allowed terms but does not provide a per-term price matrix.
    // Limit variable-duration products to the documented base, one month.
    if (data.months !== undefined && data.months !== 1) throw new UserError('Chỉ bán thời hạn một tháng khi bảng giá theo thời hạn chưa được xác minh.');
    const amount = unit * BigInt(data.quantity);
    if (amount > BigInt(data.payment === 'TRANSFER' ? transferLimit : 1_000_000_000)) {
      throw new UserError('Giá trị đơn vượt giới hạn cho cách thanh toán đã chọn.');
    }
    if (data.expectedAmount !== undefined && BigInt(data.expectedAmount) !== amount) {
      throw new UserError('Giá đã thay đổi. Vui lòng tải lại danh mục và xác nhận đơn mới.');
    }
    const expiresAt = data.payment === 'TRANSFER' ? new Date(Date.now() + 5 * 60_000) : expiry();
    const order = await tx.order.create({ data: {
      id: requestId, requestFingerprint, userId: data.userId, channel: data.payment, currency: 'VND', amount, valuedVnd: amount, expiresAt,
      items: { create: { name: product.name, productId: product.id, quantity: data.quantity,
        unitAmount: unit, months: data.months, input: crypto.seal(payload, requestId) } },
      history: { create: { status: 'PENDING', paymentStatus: 'UNPAID', reason: 'Đơn được tạo' } },
    } });
    if (data.payment === 'TRANSFER') return { order, intent: await paymentIntent(tx, data.userId, amount, order.id, expiresAt) };
    await walletChange(tx, data.userId, -amount, 'debit:' + order.id, 'Thanh toán đơn');
    await markPaid(tx, order.id);
    return { order: await tx.order.findUniqueOrThrow({ where: { id: order.id } }) };
  });
}

export async function syncCatalog(db: PrismaClient, supplier: SupplierAdapter, admins: bigint[]) {
  const products = await supplier.products();
  const now = new Date();
  await db.$transaction(async tx => {
    await tx.supplier.upsert({ where: { id: 'canboso' }, create: { id: 'canboso', syncedAt: now }, update: { syncedAt: now } });
    await tx.supplierProduct.updateMany({ where: { supplierId: 'canboso', externalId: { notIn: products.map(x => x.productId) } }, data: { active: false } });
    for (const item of products) {
      const data = {
        name: item.name, description: item.description ?? '', cost: new Prisma.Decimal(item.price.amount.toString()),
        currency: item.price.currency, kind: item.productType, stock: item.availability.available ?? null,
        requirements: item.purchaseRequirements, syncedAt: now, active: true,
      };
      const source = await tx.supplierProduct.upsert({
        where: { supplierId_externalId: { supplierId: 'canboso', externalId: item.productId } },
        create: { ...data, supplierId: 'canboso', externalId: item.productId }, update: data,
      });
      const product = await tx.product.upsert({
        where: { supplierProductId: source.id },
        create: { supplierProductId: source.id, name: data.name, description: data.description }, update: {},
      });
      const ask = price(product, source);
      const paused = ask === null || new Prisma.Decimal(ask.toString()).lte(source.cost);
      if (product.paused !== paused) {
        await tx.product.update({ where: { id: product.id }, data: { paused } });
        if (paused && product.visible) await notifyAdmins(tx, admins, 'margin:' + product.id + ':' + now.getTime(),
          'Tạm dừng sản phẩm #' + product.id + ' · ' + product.name + ' · giá nhập ' + source.cost + ' ' + source.currency);
      }
    }
  }, { timeout: 30_000 });
  return products.length;
}

export async function notifyAdmins(tx: Tx, admins: bigint[], key: string, body: string) {
  if (await setting(tx, 'notifications') === 'false') return;
  await tx.notification.createMany({
    data: admins.map(chatId => ({ key: key + ':' + chatId, chatId, body })), skipDuplicates: true,
  });
}
