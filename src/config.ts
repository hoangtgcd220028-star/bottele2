import { z } from 'zod';

const enabled = z.enum(['true', 'false']).default('false').transform(value => value === 'true');
const configSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  APP_NAME: z.string().min(1).max(50),
  APP_PORT: z.coerce.number().int().min(1024).max(65535).default(3000),
  TELEGRAM_BOT_TOKEN: z.string().regex(/^\d+:[a-zA-Z0-9_-]+$/),
  ADMIN_IDS: z.string().regex(/^\d+(,\d+)*$/).transform(value => value.split(',').map(BigInt)),
  SUPPORT_USERNAME: z.string().regex(/^[A-Za-z0-9_]{3,32}$/),
  CANBOSO_BASE_URL: z.url().default('https://canboso.com'),
  CANBOSO_API_KEY: z.string().min(1),
  SEPAY_ENABLED: enabled,
  SEPAY_WEBHOOK_SECRET: z.string().min(24).optional(),
  SEPAY_CHANNEL_KEY: z.string().min(32).optional(),
  SEPAY_BANK_CODE: z.string().min(1).optional(),
  SEPAY_ACCOUNT_MODE: z.enum(['main', 'va']).default('main'),
  SEPAY_MAX_TRANSFER: z.coerce.number().int().min(1).max(1_000_000_000).default(1_000_000_000),
  SEPAY_BANK_ACCOUNT: z.string().min(1).optional(),
  SEPAY_ACCOUNT_NAME: z.string().min(1).optional(),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i),
  PUBLIC_BASE_URL: z.url().optional(),
  SUPPLIER_BALANCE_POLL_INTERVAL: z.coerce.number().int().min(5).default(20),
  PRODUCT_SYNC_INTERVAL: z.coerce.number().int().min(60).default(300),
  DELIVERY_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export function loadConfig() {
  const source = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ''));
  const result = configSchema.safeParse(source);
  if (!result.success) throw new Error('Cấu hình thiếu hoặc sai: ' + result.error.issues.map(x => x.path.join('.')).join(', '));
  const config = result.data;
  if (config.NODE_ENV === 'production' && new URL(config.CANBOSO_BASE_URL).origin !== 'https://canboso.com') {
    throw new Error('CANBOSO_BASE_URL phải trỏ tới https://canboso.com');
  }
  if (config.SEPAY_ENABLED) {
    const required = ['SEPAY_WEBHOOK_SECRET', 'SEPAY_CHANNEL_KEY', 'SEPAY_BANK_CODE', 'SEPAY_BANK_ACCOUNT', 'SEPAY_ACCOUNT_NAME', 'PUBLIC_BASE_URL'] as const;
    const missing = required.filter(key => !config[key]);
    if (missing.length) throw new Error('Thiếu cấu hình SePay: ' + missing.join(', '));
    if (config.NODE_ENV === 'production' && !config.PUBLIC_BASE_URL?.startsWith('https://')) throw new Error('PUBLIC_BASE_URL yêu cầu HTTPS');
  }
  return config;
}
export type Config = ReturnType<typeof loadConfig>;
