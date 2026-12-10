import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient, type FulfillmentStatus } from '@prisma/client';
import type { Config } from './config.js';
import { type Encryption } from './security.js';
import { lockOrder, notifyAdmins, pendingStatuses, price, setting, syncCatalog, transition } from './store.js';
import { purchasePayload, SupplierError, type SupplierAdapter } from './supplier.js';

const include = { items: { include: { product: { include: { supplierProduct: true } } } }, purchase: true, delivery: true } as const;
type WorkOrder = Prisma.OrderGetPayload<{ include: typeof include }>;
const finished = (status: string | null) => status?.toLowerCase() === 'completed';
const rejected = (status: string | null) => ['failed', 'cancelled', 'canceled', 'refunded'].includes(status?.toLowerCase() ?? '');

export interface Messenger {
  send(userId: bigint, body: string, options?: { admin?: boolean; delivery?: boolean }): Promise<void>;
}

export class Engine {
  constructor(private db: PrismaClient, private supplier: SupplierAdapter, private crypto: Encryption,
    private config: Config, private messenger: Messenger, private report: (code: string) => void) {}

  async tick() {
    const db = this.db;
    const now = new Date();
    await db.$transaction(async tx => {
      const expired = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM orders WHERE status = 'PENDING' AND "paymentStatus" = 'UNPAID'
        AND "expiresAt" <= ${now} ORDER BY "expiresAt" LIMIT 100 FOR UPDATE SKIP LOCKED
      `;
      for (const order of expired) await transition(tx, order.id, 'CANCELLED', 'Hết hạn thanh toán');
    });
    const source = await db.supplier.findUnique({ where: { id: 'canboso' } });
    const configured = Number(await setting(db, 'syncInterval', String(this.config.PRODUCT_SYNC_INTERVAL)));
    if (!source?.syncedAt || now.getTime() - source.syncedAt.getTime() >= configured * 1000) {
      try { await syncCatalog(db, this.supplier, this.config.ADMIN_IDS); }
      catch { this.report('catalog_sync'); }
    }
    // Check accepted supplier orders independently while purchases use strict paid-time FIFO.
    const follow = await db.order.findMany({ where: {
      paymentStatus: 'PAID', status: 'WAITING_FULFILLMENT', dueAt: { lte: now },
    }, include, take: 10, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }] });
    for (const order of follow) await this.process(order);

    if (await db.order.count({ where: { status: 'MANUAL_REVIEW', purchase: { is: { supplierOrderCode: null } } } }) === 0) {
      const next = await db.order.findFirst({ where: { paymentStatus: 'PAID', status: { in: [
        'QUEUED', 'WAITING_STOCK', 'WAITING_SUPPLIER_FUNDS', 'PROCESSING',
      ] } }, include, orderBy: [{ paidAt: 'asc' }, { id: 'asc' }] });
      if (next && next.dueAt <= now) await this.process(next);
    }
    const notices = await db.notification.findMany({ where: { sentAt: null, dueAt: { lte: now } },
      orderBy: [{ dueAt: 'asc' }, { key: 'asc' }], take: 15 });
    for (const notice of notices) {
      try {
        await this.messenger.send(notice.chatId, notice.body, { admin: notice.key.startsWith('funds:') });
        await db.notification.update({ where: { key: notice.key }, data: { sentAt: new Date() } });
      } catch {
        this.report('telegram_notification');
        await db.notification.update({ where: { key: notice.key }, data: { dueAt: new Date(Date.now() + 60_000) } });
      }
    }

    const cutoff = new Date(now.getTime() - this.config.DELIVERY_RETENTION_DAYS * 86_400_000);
    await db.delivery.updateMany({ where: { expiresAt: { lte: now }, ciphertext: { not: null } }, data: { ciphertext: null } });
    await db.supplierPurchase.updateMany({ where: { payload: { not: null },
      order: { status: { in: ['COMPLETED', 'FAILED', 'CANCELLED'] }, updatedAt: { lt: cutoff } } }, data: { payload: null } });
    await db.orderItem.updateMany({ where: { input: { not: null }, order: {
      OR: [{ status: { in: ['COMPLETED', 'FAILED', 'CANCELLED'] }, updatedAt: { lt: cutoff } },
        { paymentStatus: 'UNPAID', expiresAt: { lt: cutoff } }],
    } }, data: { input: null } });
    await db.$executeRaw`DELETE FROM webhook_events WHERE id IN (
      SELECT e.id FROM webhook_events e JOIN payment_transactions t ON t.id = e.id
      WHERE e."createdAt" < ${cutoff} ORDER BY e."createdAt" LIMIT 500
    )`;
  }

  private async delay(order: WorkOrder, status: FulfillmentStatus, reason: string, ms: number, alert?: string) {
    await this.db.$transaction(async tx => {
      const current = await lockOrder(tx, order.id);
      if (current.status !== order.status || current.paymentStatus !== 'PAID') return;
      const dueAt = new Date(Date.now() + ms);
      if (current.status === status) await tx.order.update({ where: { id: order.id }, data: { dueAt } });
      else await transition(tx, order.id, status, reason, { dueAt });
      if (status === 'WAITING_SUPPLIER_FUNDS' && current.status !== status) {
        await tx.notification.createMany({ data: {
          key: 'customer:waiting-funds:' + order.id, chatId: order.userId,
          body: '✅ Thanh toán thành công!\n🧾 Mã đơn hàng: ' + order.publicCode + '\n📦 Đơn hàng của bạn đang được xử lý.\n⏳ Thời gian giao hàng dự kiến: trong vòng 5 phút.\nCảm ơn bạn đã kiên nhẫn chờ đợi!',
        }, skipDuplicates: true });
      }
      if (status === 'WAITING_SUPPLIER_FUNDS' && current.status === status) {
        const first = await tx.notification.findUnique({ where: { key: 'customer:waiting-funds:' + order.id } });
        if (first && Date.now() - first.dueAt.getTime() >= 300_000) {
          await tx.notification.createMany({ data: { key: 'customer:delay:' + order.id, chatId: order.userId,
            body: 'Đơn ' + order.publicCode + ' đang xử lý lâu hơn 5 phút dự kiến. Bot sẽ cập nhật khi có hàng.' }, skipDuplicates: true });
        }
      }
      if (alert) {
        const window = Math.floor(Date.now() / 3_600_000);
        await notifyAdmins(tx, this.config.ADMIN_IDS, (status === 'WAITING_SUPPLIER_FUNDS' ? 'funds:' : 'review:') + order.id + ':' + window, alert);
      }
    });
  }

  private async process(order: WorkOrder) {
    try {
      if (order.delivery) return await this.deliver(order);
      if (order.purchase?.supplierOrderCode) return await this.follow(order);
      if (order.purchase) return await this.purchase(order);
      return await this.prepare(order);
    } catch (error) {
      this.report(error instanceof SupplierError ? 'supplier_' + error.status : 'order_processing');
      const retryAt = error instanceof SupplierError ? error.retryAt ?? 0 : 0;
      await this.delay(order, order.status, 'Lỗi tạm thời', Math.max(20_000, retryAt - Date.now()));
    }
  }

  private async prepare(order: WorkOrder) {
    const item = order.items[0];
    if (!item?.input) return this.delay(order, 'MANUAL_REVIEW', 'Thiếu dữ liệu đơn', 0, 'Đối soát đơn ' + order.publicCode);
    const payload = purchasePayload.parse(this.crypto.open(item.input, order.id));
    const current = (await this.supplier.products()).find(x => x.productId === payload.product_id);
    if (!current || (current.availability.available != null && current.availability.available < item.quantity)) {
      return this.delay(order, 'WAITING_STOCK', 'Chờ tồn kho Canboso', 60_000);
    }
    const cost = new Prisma.Decimal(current.price.amount.toString()).mul(item.quantity);
    const sale = new Prisma.Decimal(order.valuedVnd.toString());
    if (current.price.currency !== 'VND' || cost.gte(sale)) {
      return this.delay(order, 'MANUAL_REVIEW', 'Giá nhập vượt ngưỡng hoặc khác đơn vị tiền',
        0, 'Kiểm tra giá nhập cho đơn ' + order.publicCode);
    }
    const balance = await this.supplier.balance();
    const available = new Prisma.Decimal(balance.balance.toString());
    if (balance.currency !== current.price.currency) {
      return this.delay(order, 'MANUAL_REVIEW', 'Số dư khác đơn vị tiền', 0, 'Kiểm tra đơn vị tiền cho đơn ' + order.publicCode);
    }
    if (available.lt(cost)) {
      const waiting = await this.db.order.count({ where: { paymentStatus: 'PAID', status: { in: pendingStatuses } } });
      const body = [
        'Canboso thiếu số dư', 'Đơn ' + order.publicCode, item.name + ' × ' + item.quantity,
        'Khách đã trả ' + order.amount + ' ' + order.currency, 'Giá nhập ' + cost + ' VND',
        'Lợi nhuận dự kiến ' + sale.sub(cost) + ' VND', 'Số dư Canboso ' + available + ' VND',
        'Còn thiếu ' + cost.sub(available) + ' VND', 'Đơn đang chờ ' + waiting,
      ].join('\n');
      return this.delay(order, 'WAITING_SUPPLIER_FUNDS', 'Chờ nạp ví Canboso',
        this.config.SUPPLIER_BALANCE_POLL_INTERVAL * 1000, body);
    }
    const processing = await this.db.$transaction(async tx => {
      const locked = await lockOrder(tx, order.id);
      if (locked.status !== order.status || locked.paymentStatus !== 'PAID') return null;
      const key = randomUUID();
      await tx.supplierPurchase.create({ data: { orderId: order.id, key, payload: this.crypto.seal(payload, key) } });
      await transition(tx, order.id, 'PROCESSING', 'Khóa yêu cầu nhập hàng', { cost, costCurrency: current.price.currency });
      return tx.order.findUniqueOrThrow({ where: { id: order.id }, include });
    });
    if (processing) await this.purchase(processing);
  }

  private async purchase(order: WorkOrder) {
    const purchase = order.purchase;
    if (!purchase?.payload) return this.delay(order, 'MANUAL_REVIEW', 'Thiếu dữ liệu nhập hàng', 0, 'Đối soát đơn ' + order.publicCode);
    const payload = purchasePayload.parse(this.crypto.open(purchase.payload, purchase.key));
    const attempt = await this.db.supplierPurchase.update({ where: { orderId: order.id }, data: { attempts: { increment: 1 } } });
    let result: Awaited<ReturnType<SupplierAdapter['purchase']>>;
    try {
      result = await this.supplier.purchase(payload, purchase.key);
    } catch (error) {
      if (error instanceof SupplierError && error.status === 429) {
        await this.db.supplierPurchase.update({ where: { orderId: order.id }, data: { attempts: { decrement: 1 } } });
        return this.delay(order, 'PROCESSING', 'Canboso giới hạn tần suất', Math.max(1000, (error.retryAt ?? Date.now() + 60_000) - Date.now()));
      }
      if (attempt.attempts >= 4 || (error instanceof SupplierError && [400, 401, 403, 404, 409].includes(error.status))) {
        return this.delay(order, 'MANUAL_REVIEW', 'Cần xác minh kết quả nhập hàng', 0, 'Đối soát Canboso trước khi hoàn tiền cho đơn ' + order.publicCode);
      }
      return this.delay(order, 'PROCESSING', 'Chờ gửi lại cùng mã nhập', 5000 * 2 ** attempt.attempts);
    }
    await this.db.$transaction(async tx => {
      await lockOrder(tx, order.id);
      await tx.supplierPurchase.update({ where: { orderId: order.id }, data: { supplierOrderCode: result.order.orderCode } });
      const accounts = result.delivery?.accounts;
      const complete = finished(result.order.status) && (result.order.productType !== 'account' || accounts?.length);
      const next = complete ? 'WAITING_FULFILLMENT' : rejected(result.order.status) ? 'MANUAL_REVIEW' : 'WAITING_FULFILLMENT';
      await transition(tx, order.id, next, 'Canboso đã trả kết quả', {
        cost: new Prisma.Decimal(result.payment.amount.toString()), costCurrency: result.payment.currency,
        dueAt: new Date(),
      });
      if (complete) {
        await tx.delivery.create({ data: { orderId: order.id, ciphertext: accounts?.length
          ? this.crypto.seal(accounts, 'delivery:' + order.id) : null, expiresAt: this.deliveryExpiry() } });
      } else if (next === 'MANUAL_REVIEW') {
        await notifyAdmins(tx, this.config.ADMIN_IDS, 'supplier-rejected:' + order.id, 'Đối soát đơn ' + order.publicCode);
      }
    });
  }

  private deliveryExpiry() {
    return new Date(Date.now() + this.config.DELIVERY_RETENTION_DAYS * 86_400_000);
  }

  private async follow(order: WorkOrder) {
    const code = order.purchase?.supplierOrderCode;
    if (!code) return;
    const record = (await this.supplier.orders(code))[0];
    if (rejected(record?.status ?? null)) return this.delay(order, 'MANUAL_REVIEW', 'Canboso báo đơn lỗi', 0, 'Đối soát đơn ' + order.publicCode);
    if (!finished(record?.status ?? null) && !record?.deliveredAt) {
      if (Date.now() - (order.purchase?.createdAt.getTime() ?? Date.now()) >= 7 * 86_400_000) {
        return this.delay(order, 'MANUAL_REVIEW', 'Canboso chưa xác nhận sau 7 ngày', 0, 'Đối soát đơn ' + order.publicCode);
      }
      return this.delay(order, 'WAITING_FULFILLMENT', 'Canboso đang xử lý', 60_000);
    }
    if (order.items[0].product.supplierProduct.kind === 'account') {
      return this.delay(order, 'MANUAL_REVIEW', 'Lịch sử Canboso không trả tài khoản', 0, 'Kiểm tra dữ liệu giao đơn ' + order.publicCode);
    }
    await this.db.delivery.upsert({ where: { orderId: order.id }, update: {}, create: { orderId: order.id, expiresAt: this.deliveryExpiry() } });
  }

  private async deliver(order: WorkOrder) {
    if (order.items[0].product.supplierProduct.kind === 'account') {
      if (!order.delivery?.ciphertext) return this.delay(order, 'MANUAL_REVIEW', 'Thiếu dữ liệu giao hàng', 0, 'Kiểm tra đơn ' + order.publicCode);
      const accounts = this.crypto.open(order.delivery.ciphertext, 'delivery:' + order.id);
      await this.messenger.send(order.userId, 'Đơn ' + order.publicCode + '\n' + JSON.stringify(accounts, null, 2), { delivery: true });
    } else {
      await this.messenger.send(order.userId, '✅ Nhà cung cấp đã hoàn tất đơn ' + order.publicCode);
    }
    await this.db.$transaction(async tx => {
      const locked = await lockOrder(tx, order.id);
      if (locked.status !== 'WAITING_FULFILLMENT') return;
      await tx.delivery.update({ where: { orderId: order.id }, data: { deliveredAt: new Date() } });
      await transition(tx, order.id, 'COMPLETED', 'Đã giao sản phẩm qua Telegram');
    });
  }
}
