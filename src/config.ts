export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  /** 32-byte key (base64) used to encrypt endpoint signing secrets at rest. */
  secretEncryptionKey: Buffer;
  /** Local development only: allow http:// endpoint URLs. */
  allowHttpEndpoints: boolean;
  /** Local development only: allow URLs that resolve to private or loopback addresses. */
  allowPrivateEndpoints: boolean;
  logLevel: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

function bool(value: string | undefined): boolean {
  return value === 'true' || value === '1';
}

export function parseEncryptionKey(raw: string): Buffer {
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('SECRET_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
  }
  return key;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const isProduction = env.NODE_ENV === 'production';
  const allowHttpEndpoints = bool(env.ALLOW_HTTP_ENDPOINTS);
  const allowPrivateEndpoints = bool(env.ALLOW_PRIVATE_ENDPOINTS);
  if (isProduction && (allowHttpEndpoints || allowPrivateEndpoints)) {
    throw new Error('ALLOW_HTTP_ENDPOINTS and ALLOW_PRIVATE_ENDPOINTS must be off in production');
  }
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    databaseUrl: required(env, 'DATABASE_URL'),
    secretEncryptionKey: parseEncryptionKey(required(env, 'SECRET_ENCRYPTION_KEY')),
    allowHttpEndpoints,
    allowPrivateEndpoints,
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
