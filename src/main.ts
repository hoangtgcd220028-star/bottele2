import { Client } from 'pg';
import { database } from './db.js';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { loadConfig } from './config.js';
import { server } from './http.js';
import { encryption } from './security.js';
import { Canboso } from './supplier.js';
import { telegram } from './bot.js';
import { Engine } from './worker.js';

async function main() {
  const config = loadConfig();
  const logger = pino({ level: config.LOG_LEVEL });
  const report = (code: string) => logger.warn({ code }, 'Tác vụ cần kiểm tra hoặc sẽ được thử lại');
  const db = database(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  redis.on('error', () => report('redis_connection'));
  const crypto = encryption(config.ENCRYPTION_KEY);
  const supplier = new Canboso(redis, config.CANBOSO_BASE_URL, config.CANBOSO_API_KEY);
  const queue = new Queue('fulfillment', { connection: redis, defaultJobOptions: { removeOnComplete: true, removeOnFail: 50 } });
  queue.on('error', () => report('queue_connection'));
  const requestSync = async () => {
    await db.supplier.updateMany({ where: { id: 'canboso' }, data: { syncedAt: null } });
    await queue.add('tick', {}, { jobId: 'admin-sync' });
  };
  const { bot, messenger } = telegram(db, config, crypto, supplier, requestSync, report,
    config.NODE_ENV === 'test' ? process.env.TELEGRAM_TEST_API_ROOT : undefined);
  const engine = new Engine(db, supplier, crypto, config, messenger, report);
  await queue.setGlobalConcurrency(1);
  await queue.upsertJobScheduler('dispatch', { every: 5000 }, { name: 'tick' });
  const worker = new Worker('fulfillment', async () => {
    const lock = new Client({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 4000 });
    lock.on('error', () => report('worker_database_lock'));
    await lock.connect();
    try {
      const result = await lock.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(9810281) AS locked');
      if (result.rows[0]?.locked) await engine.tick();
    } finally {
      await lock.end();
    }
  }, { connection: redis, concurrency: 1, lockDuration: 120_000 });
  worker.on('error', () => report('worker_connection'));
  worker.on('failed', () => report('worker_job'));
  const relay = setInterval(() => {
    void (async () => {
      const events = await db.outboxEvent.findMany({ take: 50, orderBy: { createdAt: 'asc' } });
      for (const event of events) {
        await queue.add('tick', {}, { jobId: 'paid-' + event.key });
        await db.outboxEvent.deleteMany({ where: { key: event.key } });
      }
    })().catch(() => report('outbox_relay'));
  }, 5000);
  relay.unref();
  let polling = false;
  const http = await server(db, crypto, config, async () => {
    await db.$queryRaw`SELECT 1`;
    await redis.ping();
    if (!worker.isRunning() || !polling) throw new Error('Runtime unavailable');
  }, () => logger.info('Đã nhận webhook Gửi thử của SePay'));
  const shutdown = async () => {
    clearInterval(relay);
    if (bot.isRunning()) await bot.stop();
    await http.close();
    await worker.close();
    await queue.close();
    await redis.quit();
    await db.$disconnect();
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => {
    void shutdown().then(() => process.exit(0)).catch(() => process.exit(1));
  });
  await http.listen({ host: '0.0.0.0', port: config.APP_PORT });
  await bot.start({ allowed_updates: ['message', 'callback_query'], onStart: () => {
    polling = true;
    logger.info('Bot, API và worker đã khởi động');
  } });
}

main().catch(error => {
  const message = error instanceof Error ? error.message : '';
  if (message.startsWith('Cấu hình') || message.startsWith('Thiếu cấu hình') || message.startsWith('CANBOSO_BASE_URL') ||
      message.startsWith('PUBLIC_BASE_URL')) process.stderr.write(message + '\n');
  else process.stderr.write('BotTele không thể khởi động. Kiểm tra kết nối và cấu hình.\n');
  process.exit(1);
});
