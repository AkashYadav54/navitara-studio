import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as dotenv from 'dotenv';

/** Walk up from cwd to find the monorepo root so it works from the root or apps/api. */
function findRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'infrastructure')) && existsSync(join(dir, 'apps'))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return process.cwd();
}
export const ROOT = findRoot();
dotenv.config({ path: join(ROOT, '.env') });

export const config = {
  port: Number(process.env.PORT ?? 4100),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://navitara:navitara@localhost:5433/navitara',
  redis: { host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6380), db: Number(process.env.REDIS_DB ?? 0) },
  jwtAccess: process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret',
  jwtRefresh: process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-secret',
  credentialsKey: process.env.CREDENTIALS_KEY ?? '0'.repeat(64),
  storage: resolve(ROOT, process.env.STORAGE_DIR ?? 'storage'),
  workerUrl: process.env.MEDIA_WORKER_URL ?? 'http://localhost:8100',
  workerToken: process.env.WORKER_TOKEN ?? '',
  piperBin: process.env.PIPER_BIN ?? '',
  piperModel: process.env.PIPER_MODEL ?? '',
  piperLicense: process.env.PIPER_MODEL_LICENSE ?? '',
  isProd: process.env.NODE_ENV === 'production',
};

if (config.isProd && (config.jwtAccess.startsWith('dev-') || /^0+$/.test(config.credentialsKey))) {
  throw new Error('Refusing to start in production with default secrets. Run "npm run setup" / set real secrets.');
}
