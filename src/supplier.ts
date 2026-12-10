import { z } from 'zod';
import type { Redis } from 'ioredis';

const currency = z.enum(['VND', 'USD']);
const money = z.object({ amount: z.number().nonnegative(), currency }).refine(
  x => x.currency !== 'VND' || Number.isSafeInteger(x.amount),
);
export const requirements = z.strictObject({
  customerEmail: z.boolean().optional(), customerAccounts: z.boolean().optional(),
  slotMonths: z.boolean().optional(), quantityFixed: z.number().int().positive().optional(),
  allowedMonths: z.array(z.number().int().positive()).optional(),
});
const catalog = z.object({
  success: z.literal(true),
  products: z.array(z.object({
    productId: z.string().min(1), name: z.string().min(1), description: z.string().optional(),
    productType: z.enum(['account', 'slot', 'upgrade_account']), price: money,
    availability: z.object({ available: z.number().int().nonnegative().nullable().optional() }),
    purchaseRequirements: requirements,
  })),
});
const balance = z.object({ success: z.literal(true), currency, balance: z.number().nonnegative() });
const orders = z.object({ success: z.literal(true), orders: z.array(z.object({
  orderCode: z.string().nullable(), status: z.string().nullable(), deliveredAt: z.string().nullable(),
})) });
const response = z.object({
  success: z.literal(true),
  order: z.object({
    orderCode: z.string().min(1), status: z.string(), productType: z.enum(['account', 'slot', 'upgrade_account']),
  }),
  payment: money,
  delivery: z.object({ accounts: z.array(z.object({
    user: z.string().optional(), password: z.string().optional(),
    verifyEmail: z.string().nullish(), expiryText: z.string().nullish(), otherInfo: z.string().nullish(),
  })).optional() }).optional(),
});

export const purchasePayload = z.strictObject({
  product_id: z.string().min(1), quantity: z.number().int().positive(),
  customer_email: z.email().optional(), slot_months: z.number().int().positive().optional(),
  customer_accounts: z.array(z.string().trim().min(1).max(500)).optional(),
});
export type PurchasePayload = z.infer<typeof purchasePayload>;

export interface SupplierAdapter {
  products(): Promise<z.infer<typeof catalog>['products']>;
  balance(): Promise<z.infer<typeof balance>>;
  orders(code?: string): Promise<z.infer<typeof orders>['orders']>;
  purchase(payload: PurchasePayload, key: string): Promise<z.infer<typeof response>>;
}

export class SupplierError extends Error {
  constructor(readonly status: number, readonly retryAt?: number) {
    super('Canboso HTTP ' + status);
  }
}

// Redis server time and an atomic sliding window keep all processes on the same quota.
const reserve = `
local nowParts = redis.call('TIME')
local now = nowParts[1]*1000 + math.floor(nowParts[2]/1000)
local cooldown = redis.call('PTTL', KEYS[1])
if cooldown > 0 then return now + cooldown end
local suspended = redis.call('EXISTS', KEYS[4])
if suspended == 1 then return -1 end
for i=2,3 do
  redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now - 60000)
  if redis.call('ZCARD', KEYS[i]) >= tonumber(ARGV[i]) then
    local first = redis.call('ZRANGE', KEYS[i], 0, 0, 'WITHSCORES')
    return tonumber(first[2]) + 60025
  end
end
for i=2,3 do
  redis.call('ZADD', KEYS[i], now, ARGV[1])
  redis.call('PEXPIRE', KEYS[i], 61000)
end
return 0
`;
const extendCooldown = `
if redis.call('PTTL', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('PSETEX', KEYS[1], ARGV[1], '1')
end
return 1
`;

export function retryDelay(value: string | null, now = Date.now()) {
  if (value === null) return 60_000;
  if (/^\d+$/.test(value)) return Math.max(1000, Number(value) * 1000);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(1000, timestamp - now) : 60_000;
}

export class Canboso implements SupplierAdapter {
  constructor(private redis: Redis, private base: string, private key: string, private timeoutMs = 8000) {}

  private async request<T>(endpoint: 'products' | 'balance' | 'orders' | 'purchase', schema: z.ZodType<T>,
    data?: PurchasePayload, idempotencyKey?: string, orderCode?: string): Promise<T> {
    const prefix = 'canboso:buyer:';
    const reserved = await this.redis.eval(reserve, 4, prefix + 'cooldown', prefix + 'all',
      prefix + endpoint, prefix + 'invalid', crypto.randomUUID(), 60, endpoint === 'purchase' ? 60 : 30);
    if (reserved === -1) throw new SupplierError(401);
    if (typeof reserved === 'number' && reserved > 0) throw new SupplierError(429, reserved);
    const url = new URL('/api/v2/telegram-buyer/' + endpoint, this.base);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (endpoint === 'orders') {
      headers['x-buyer-key'] = this.key;
      if (orderCode) url.searchParams.set('orderCode', orderCode);
    } else if (!data) {
      url.searchParams.set('key', this.key);
    }
    if (data && idempotencyKey) {
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = idempotencyKey;
    }
    let result: Response;
    try {
      result = await fetch(url, {
        method: data ? 'POST' : 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        body: data ? JSON.stringify({ key: this.key, ...data }) : undefined,
      });
    } catch {
      throw new SupplierError(0);
    }
    if (result.status === 429) {
      const delay = retryDelay(result.headers.get('Retry-After'));
      await this.redis.eval(extendCooldown, 1, prefix + 'cooldown', delay);
      throw new SupplierError(429, Date.now() + delay);
    }
    if ([401, 403].includes(result.status)) await this.redis.set(prefix + 'invalid', '1', 'EX', 60);
    if (!result.ok) throw new SupplierError(result.status);
    try {
      return schema.parse(await result.json());
    } catch {
      throw new SupplierError(502);
    }
  }
  async products() { return (await this.request('products', catalog)).products; }
  balance() { return this.request('balance', balance); }
  async orders(code?: string) { return (await this.request('orders', orders, undefined, undefined, code)).orders; }
  purchase(data: PurchasePayload, key: string) { return this.request('purchase', response, data, key); }
}
