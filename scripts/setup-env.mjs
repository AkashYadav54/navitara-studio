import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

// Creates .env (with fresh random secrets) and apps/web/.env.local if missing.
if (!existsSync('.env')) {
  let t = readFileSync('.env.example', 'utf8');
  t = t.replace('JWT_ACCESS_SECRET=change-me-access', `JWT_ACCESS_SECRET=${randomBytes(32).toString('hex')}`)
    .replace('JWT_REFRESH_SECRET=change-me-refresh', `JWT_REFRESH_SECRET=${randomBytes(32).toString('hex')}`)
    .replace(/CREDENTIALS_KEY=0+/, `CREDENTIALS_KEY=${randomBytes(32).toString('hex')}`);
  writeFileSync('.env', t);
  console.log('created .env with random secrets');
} else console.log('.env exists, left untouched');
if (!existsSync('apps/web/.env.local')) {
  writeFileSync('apps/web/.env.local', 'NEXT_PUBLIC_API_URL=http://localhost:4100\n');
  console.log('created apps/web/.env.local');
}
