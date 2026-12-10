import { createHash, randomBytes } from 'node:crypto';
import { Prisma, PriceMode, type PrismaClient, type Product, type SupplierProduct } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import { UserError } from './security.js';
import { price } from './store.js';
import { adminHtml, adminCss, adminJs } from './admin-page.js';

const token = () => randomBytes(24).toString('hex');
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const credentials = z.object({ actor: z.string().regex(/^\d+$/).transform(BigInt), expires: z.number().int() });
const lifetime = 8 * 60 * 60;
const codePattern = z.string().regex(/^[a-f0-9]{48}$/);
const scope = '/admin-store';

export async function issueAdminCode(db: PrismaClient, actor: bigint) {
  const secret = token();
  await db.$transaction(async tx => {
    await tx.$executeRaw`DELETE FROM settings WHERE CASE WHEN key LIKE 'store-admin:%'
      THEN (value::jsonb->>'expires')::bigint <= ${BigInt(Date.now())} ELSE false END`;
    await tx.setting.create({ data: { key: 'store-admin:code:' + digest(secret),
      value: JSON.stringify({ actor: String(actor), expires: Date.now() + 10 * 60_000 }) } });
  });
  return secret;
}

function describe(product: Product & { supplierProduct: SupplierProduct }) {
  const source = product.supplierProduct;
  const sale = price(product, source);
  return {
    id: product.id, name: product.name, description: product.description, visible: product.visible,
    paused: product.paused, active: source.active, priceMode: product.priceMode, priceValue: String(product.priceValue),
    cost: source.cost.toString(), currency: source.currency, sale: sale?.toString() ?? null,
    profit: sale === null ? null : new Prisma.Decimal(sale.toString()).minus(source.cost).toFixed(0),
    stock: source.stock, syncedAt: source.syncedAt,
  };
}

const editProduct = z.strictObject({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2500),
  visible: z.boolean(),
  priceMode: z.enum(PriceMode),
  priceValue: z.string().regex(/^\d{1,10}$/).transform(BigInt).refine(x => x <= 1_000_000_000n),
}).superRefine((fields, ctx) => {
  if (fields.priceMode === 'PERCENT' && fields.priceValue > 1_000_000n) {
    ctx.addIssue({ code: 'custom', path: ['priceValue'], message: 'Tỷ lệ lãi tối đa 10.000%.' });
  }
});
const productId = z.object({ id: z.coerce.number().int().positive().max(2147483647) });

export async function adminRoutes(app: FastifyInstance, db: PrismaClient, config: Config) {
  if (!config.PUBLIC_BASE_URL) return;
  const origin = new URL(config.PUBLIC_BASE_URL).origin;
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  const cookie = 'bottele_admin';
  const sessionKey = (secret: string) => 'store-admin:session:' + digest(secret);
  function sessionSecret(req: FastifyRequest) {
    return new RegExp('(?:^|; *)' + cookie + '=([a-f0-9]{48})(?:;|$)').exec(req.headers.cookie ?? '')?.[1];
  }
  function readRecord(record: { value: string } | null) {
    if (!record) return null;
    const parsed = credentials.parse(JSON.parse(record.value));
    return parsed.expires > Date.now() && config.ADMIN_IDS.includes(parsed.actor) ? parsed.actor : null;
  }

  await app.register(async routes => {
    routes.get('/', async (_req, reply) => reply
      .header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
      .header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .type('text/html; charset=utf-8').send(adminHtml));
    routes.get('/style.css', async (_req, reply) => reply.type('text/css; charset=utf-8').send(adminCss));
    routes.get('/app.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').send(adminJs));

    await routes.register(async api => {
      api.addHook('onRequest', async (req, reply) => {
        if (req.method !== 'GET' && req.headers.origin !== origin) {
          return reply.code(403).send({ error: 'Yêu cầu phải đến từ trang quản trị.' });
        }
      });
      api.post('/login', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async (req, reply) => {
        const { code } = z.object({ code: codePattern }).parse(req.body);
        const session = token();
        const actor = await db.$transaction(async tx => {
          const key = 'store-admin:code:' + digest(code);
          const admin = readRecord(await tx.setting.findUnique({ where: { key } }));
          if (admin === null || !(await tx.setting.deleteMany({ where: { key } })).count) return null;
          const previous = sessionSecret(req);
          if (previous) await tx.setting.deleteMany({ where: { key: sessionKey(previous) } });
          await tx.setting.create({ data: { key: sessionKey(session),
            value: JSON.stringify({ actor: String(admin), expires: Date.now() + lifetime * 1000 }) } });
          return admin;
        });
        if (actor === null) return reply.code(401).send({ error: 'Mã không hợp lệ, đã hết hạn hoặc đã dùng.' });
        return reply.header('Set-Cookie', cookie + '=' + session + '; HttpOnly; SameSite=Strict; Path=' + scope +
          '; Max-Age=' + lifetime + secure).send({ ok: true });
      });

      await api.register(async authorized => {
        async function actor(req: FastifyRequest) {
          const secret = sessionSecret(req);
          return secret ? readRecord(await db.setting.findUnique({ where: { key: sessionKey(secret) } })) : null;
        }
        authorized.addHook('onRequest', async (req, reply) => {
          if (await actor(req) === null) return reply.code(401).send({ error: 'Mở bot Telegram để lấy mã quản trị.' });
        });
        authorized.get('/session', async () => ({ name: config.APP_NAME }));
        authorized.post('/logout', async (req, reply) => {
          const secret = sessionSecret(req);
          if (secret) await db.setting.deleteMany({ where: { key: sessionKey(secret) } });
          return reply.header('Set-Cookie', cookie + '=; HttpOnly; SameSite=Strict; Path=' + scope + '; Max-Age=0' + secure)
            .send({ ok: true });
        });
        authorized.get('/products', async req => {
          const { q, status, page } = z.object({
            q: z.string().trim().max(120).default(''),
            status: z.enum(['all', 'live', 'hidden', 'paused']).default('all'),
            page: z.coerce.number().int().min(1).max(10000).default(1),
          }).parse(req.query);
          const search: Prisma.ProductWhereInput = q ? { OR: [
            { name: { contains: q, mode: 'insensitive' } },
            ...(/^\d{1,9}$/.test(q) ? [{ id: Number(q) }] : []),
          ] } : {};
          const live: Prisma.ProductWhereInput = { visible: true, paused: false, supplierProduct: { active: true } };
          const filters = { all: {}, live, hidden: { visible: false },
            paused: { visible: true, OR: [{ paused: true }, { supplierProduct: { active: false } }] } };
          const where: Prisma.ProductWhereInput = { AND: [search, filters[status]] };
          const [rows, total] = await db.$transaction([
            db.product.findMany({ where, include: { supplierProduct: true }, orderBy: { id: 'asc' }, skip: (page - 1) * 16, take: 16 }),
            db.product.count({ where }),
          ]);
          return { rows: rows.map(describe), total, page, pageSize: 16 };
        });
        authorized.get('/products/:id', async (req, reply) => {
          const { id } = productId.parse(req.params);
          const row = await db.product.findUnique({ where: { id }, include: { supplierProduct: true } });
          return row ? describe(row) : reply.code(404).send({ error: 'Không tìm thấy sản phẩm.' });
        });
        authorized.patch('/products/:id', async (req, reply) => {
          const admin = await actor(req);
          if (admin === null) return reply.code(401).send({ error: 'Phiên đã hết hạn.' });
          const { id } = productId.parse(req.params);
          const fields = editProduct.parse(req.body);
          return db.$transaction(async tx => {
            // Catalog sync also locks the supplier row before touching the local product.
            await tx.$queryRaw`SELECT s.id FROM supplier_products s JOIN products p
              ON p."supplierProductId" = s.id WHERE p.id = ${id} FOR UPDATE OF s`;
            await tx.$queryRaw`SELECT id FROM products WHERE id = ${id} FOR UPDATE`;
            const current = await tx.product.findUnique({ where: { id }, include: { supplierProduct: true } });
            if (!current) throw new UserError('Không tìm thấy sản phẩm.');
            const cost = current.supplierProduct.cost;
            const sale = price({ ...current, ...fields }, current.supplierProduct);
            const paused = sale === null || new Prisma.Decimal(sale.toString()).lte(cost);
            const row = await tx.product.update({ where: { id }, data: { ...fields, paused }, include: { supplierProduct: true } });
            await tx.auditLog.create({ data: { actor: admin, action: 'admin_web_product', target: String(id),
              reason: JSON.stringify({ visible: fields.visible, mode: fields.priceMode, value: String(fields.priceValue) }) } });
            return describe(row);
          });
        });
      });
    }, { prefix: '/api' });
  }, { prefix: scope });
}
