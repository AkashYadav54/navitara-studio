import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { decrypt, encrypt } from '../common/crypto';
import { ApiCredential } from '../entities';
import { ProviderError } from './errors';

export interface Creds { key: string; plan: string | null; revision?: string }

/** Server-side credential vault. Keys are encrypted at rest and never leave the server. */
@Injectable()
export class CredentialsService {
  constructor(@InjectRepository(ApiCredential) private repo: Repository<ApiCredential>) {}

  async set(workspaceId: string, provider: string, key: string, plan?: string) {
    const existing = await this.repo.findOneBy({ workspaceId, provider });
    const row = existing ?? this.repo.create({ workspaceId, provider });
    row.encrypted = encrypt(key.trim());
    row.last4 = key.trim().slice(-4);
    row.plan = plan ?? null;
    row.status = 'untested';
    row.statusMessage = null;
    row.lastTestedAt = null;
    row.quota = null;
    return this.repo.save(row);
  }

  async remove(workspaceId: string, provider: string) { await this.repo.delete({ workspaceId, provider }); }

  async recordTest(workspaceId: string, provider: string, revision: string | undefined, result: {
    status: string; testedAt: Date; quota?: ApiCredential['quota']; plan?: string;
  }) {
    if (!revision) return;
    const { status, testedAt, quota, plan } = result;
    await this.repo.update({ workspaceId, provider, encrypted: revision }, {
      status, statusMessage: null, lastTestedAt: testedAt,
      ...(quota !== undefined && { quota }), ...(plan !== undefined && { plan }),
    });
  }

  /** Returns the decrypted key or throws a typed not_configured error. Only providers call this. */
  async get(workspaceId: string, provider: string): Promise<Creds> {
    const row = await this.repo.findOneBy({ workspaceId, provider });
    const envKey = process.env[`${provider.toUpperCase()}_API_KEY`];
    if (row) return { key: decrypt(row.encrypted), plan: row.plan, revision: row.encrypted };
    if (envKey) return { key: envKey, plan: process.env[`${provider.toUpperCase()}_PLAN`] ?? null };
    throw new ProviderError(provider, 'not_configured', `${provider} is not configured. Add its API key in API Integrations.`);
  }

  async has(workspaceId: string, provider: string) {
    return !!(await this.repo.findOneBy({ workspaceId, provider })) || !!process.env[`${provider.toUpperCase()}_API_KEY`];
  }

  /** Safe projection for the UI: never includes the key, only last 4 chars. */
  async list(workspaceId: string) {
    const rows = await this.repo.find({ where: { workspaceId } });
    return rows.map((r) => ({ provider: r.provider, last4: r.last4, plan: r.plan, status: r.status, lastTestedAt: r.lastTestedAt, quota: r.quota }));
  }
}
