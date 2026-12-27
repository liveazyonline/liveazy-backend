import { z } from 'zod';

// Every setting the server reads, validated once at startup: a missing or malformed value stops the
// process with a clear message instead of failing later on the first request that needs it.

const e164 = /^\+[1-9]\d{7,14}$/;

// Providers that don't really deliver codes (`log` prints them).
const developmentOnlyOtpProviders: string[] = ['log'];
const developmentOnlyGateways: string[] = ['mock'];

const schema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TRUST_PROXY: z.stringbool().default(false),
    // Requests per minute per client IP. Raised only for load tests (`pnpm loadtest`).
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(600),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(12),

    OTP_SECRET: z.string().min(32, 'OTP_SECRET must be at least 32 characters'),
    OTP_PROVIDER: z.enum(['log']).default('log'),
    OTP_TEST_PHONES: z
      .string()
      .default('')
      .transform(value =>
        value
          .split(',')
          .map(phone => phone.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().regex(e164, 'OTP_TEST_PHONES must be E.164'))),
    OTP_TEST_CODE: z
      .string()
      .regex(/^\d{6}$/, 'OTP_TEST_CODE must be 6 digits')
      .default('123456'),

    // Where the API is reached from the apps: file links (photos, receipts) are built on it.
    PUBLIC_URL: z.url().default('http://localhost:3000'),
    // Uploaded photos. A folder on disk until object storage is chosen.
    FILES_DIR: z.string().default('./storage'),
    // Private Cloudflare R2 bucket for every uploaded file (lib/storage.ts): the apps upload and
    // view through links the API signs. Required in production; unset in development = no files.
    R2_ACCOUNT_ID: z.string().min(1).optional(),
    R2_ACCESS_KEY_ID: z.string().min(1).optional(),
    R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    R2_BUCKET: z.string().min(1).optional(),
    // Push notifications. `log` prints them (development only).
    PUSH_PROVIDER: z.enum(['log']).default('log'),
    // Payments. `mock` accepts a fake confirmation from the app (development only).
    PAYMENT_GATEWAY: z.enum(['mock']).default('mock'),
    // The mock gateway's charge to refund a payment, as a percent of it (testing the deduction).
    MOCK_REFUND_FEE_PERCENT: z.coerce.number().min(0).max(100).default(2),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    ACCESS_TOKEN_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(1440),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(365),
    // The web dashboard keeps people signed in for less: browsers are easier to attack than phones.
    ADMIN_REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    // Web addresses allowed to call the API from a browser (the dashboard), comma-separated.
    ADMIN_WEB_ORIGINS: z
      .string()
      .default('')
      .transform(value =>
        value
          .split(',')
          .map(origin => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url())),
  })
  .superRefine((env, ctx) => {
    const r2 = [
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_BUCKET',
    ] as const;
    const r2Set = r2.filter(key => env[key]);
    if (
      (r2Set.length > 0 || env.NODE_ENV === 'production') &&
      r2Set.length < r2.length
    ) {
      ctx.addIssue({
        code: 'custom',
        path: [r2.find(key => !env[key]) ?? 'R2_BUCKET'],
        message: `Set all of ${r2.join(', ')} (required in production)`,
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      developmentOnlyOtpProviders.includes(env.OTP_PROVIDER)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_PROVIDER'],
        message: `OTP_PROVIDER=${env.OTP_PROVIDER} is for development only and not allowed in production`,
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      developmentOnlyGateways.includes(env.PAYMENT_GATEWAY)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_GATEWAY'],
        message: `PAYMENT_GATEWAY=${env.PAYMENT_GATEWAY} is for development only and not allowed in production`,
      });
    }
  });

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map(issue => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment:\n${problems}`);
  }
  return result.data;
}
