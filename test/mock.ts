import Fastify from 'fastify';
import type { PurchasePayload } from '../src/supplier.js';

export function mockServices() {
  const app = Fastify({ logger: false });
  app.addContentTypeParser(/^multipart\/form-data/, { parseAs: 'buffer' }, (_req, _body, done) => done(null, {}));
  const state = {
    balance: 500_000, amount: 20_000, stock: 60, kind: 'account', pending: false,
    ordersStatus: 'completed', throttle: false, disconnect: false, stallMs: 0, telegramFails: false,
    telegramUpdates: [] as unknown[], messages: [] as string[], keys: [] as string[],
    payloads: [] as unknown[], purchases: new Map<string, object>(),
  };
  const prefix = '/api/v2/telegram-buyer';
  app.get(prefix + '/products', async (req, reply) => {
    if ((req.query as { key?: string }).key !== 'mock-key') return reply.code(401).send();
    if (state.stallMs) await new Promise(resolve => setTimeout(resolve, state.stallMs));
    if (state.throttle) {
      state.throttle = false;
      return reply.header('Retry-After', '2').code(429).send({});
    }
    return { success: true, products: [{ productId: 'catalog-1', name: 'Mock product', description: 'Kiểm thử',
      productType: state.kind, price: { amount: state.amount, currency: 'VND' }, availability: { available: state.stock },
      purchaseRequirements: state.kind === 'slot' ? { customerEmail: true, quantityFixed: 1 } : {} }] };
  });
  app.get(prefix + '/balance', async (req, reply) => {
    if ((req.query as { key?: string }).key !== 'mock-key') return reply.code(401).send();
    return { success: true, currency: 'VND', balance: state.balance };
  });
  app.get(prefix + '/orders', async (req, reply) => {
    if (req.headers['x-buyer-key'] !== 'mock-key') return reply.code(401).send();
    const query = req.query as { orderCode?: string };
    return { success: true, orders: (query.orderCode ? [query.orderCode] : []).map(orderCode => ({
      orderCode, status: state.ordersStatus, deliveredAt: state.ordersStatus === 'completed' ? new Date().toISOString() : null,
    })) };
  });
  app.post(prefix + '/purchase', async (req, reply) => {
    const key = String(req.headers['idempotency-key'] ?? '');
    const body = req.body as PurchasePayload & { key: string };
    if (body.key !== 'mock-key' || !key) return reply.code(401).send();
    state.keys.push(key);
    state.payloads.push(body);
    let result = state.purchases.get(key);
    if (!result) {
      state.balance -= state.amount * body.quantity;
      result = { success: true, order: { orderCode: 'MOCK' + state.purchases.size, status: state.pending ? 'paid' : 'completed',
        productType: state.kind }, payment: { currency: 'VND', amount: state.amount * body.quantity },
      delivery: state.kind === 'account' ? { accounts: [{ user: 'testuser', password: 'mock-only-password' }] } : undefined };
      state.purchases.set(key, result);
    }
    if (state.disconnect) {
      state.disconnect = false;
      reply.hijack();
      req.raw.socket.destroy();
      return;
    }
    return result;
  });
  app.post('/bot1234:testtoken/:method', async (req, reply) => {
    const method = (req.params as { method: string }).method;
    const body = (req.body ?? {}) as { text?: string };
    if (method.toLowerCase() === 'getme') return { ok: true, result: { id: 1234, is_bot: true, first_name: 'Mock', username: 'mock_bot' } };
    if (method.toLowerCase() === 'getupdates') {
      await new Promise(resolve => setTimeout(resolve, 500));
      return { ok: true, result: state.telegramUpdates.splice(0) };
    }
    if (['sendmessage', 'senddocument'].includes(method.toLowerCase())) {
      if (state.telegramFails) return reply.code(503).send({ ok: false, error_code: 503, description: 'Mock outage' });
      if (body.text) state.messages.push(body.text);
      return { ok: true, result: { message_id: 1 } };
    }
    return { ok: true, result: true };
  });
  return { app, state };
}

if (process.argv.includes('--serve')) {
  const { app } = mockServices();
  await app.listen({ port: 8181, host: '0.0.0.0' });
}
