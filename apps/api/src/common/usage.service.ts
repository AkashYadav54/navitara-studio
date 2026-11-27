import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProviderError } from '../providers/errors';
import { Notification, UsageRecord, AuditLog, Workspace } from '../entities';

/** Records provider usage (units + estimated credits) and audit events. */
@Injectable()
export class UsageService {
  private log = new Logger('Usage');
  private readonly workflow = new AsyncLocalStorage<{ id: string; limit: number }>();

  withWorkflowBudget<T>(policy: { id: string; limit: number }, operation: () => Promise<T>) {
    return this.workflow.run(policy, operation);
  }
  constructor(
    @InjectRepository(UsageRecord) private usage: Repository<UsageRecord>,
    @InjectRepository(AuditLog) private audit: Repository<AuditLog>,
    @InjectRepository(Notification) private notes: Repository<Notification>,
  ) {}

  record(workspaceId: string, provider: string, action: string, units: number, unit: string, credits: number, cached = false, meta: Record<string, any> = {}) {
    return this.usage.save(this.usage.create({ workspaceId, provider, action, units, unit, estimatedCredits: credits, cached, meta }));
  }

  async withCredits<T>(workspaceId: string, provider: string, action: string, units: number, unit: string, credits: number, operation: () => Promise<T>): Promise<T> {
    if (credits === 0) {
      const result = await operation();
      await this.record(workspaceId, provider, action, units, unit, 0);
      return result;
    }
    const workflow = this.workflow.getStore();
    const charge = await this.usage.manager.transaction(async (manager) => {
      const workspace = await manager.findOneOrFail(Workspace, {
        where: { id: workspaceId }, lock: { mode: 'pessimistic_write' },
      });
      const ledger = manager.getRepository(UsageRecord);
      const limit = Number(workspace.settings?.monthlyBudgetCredits ?? 0);
      if (limit > 0) {
        const start = this.monthStart();
        const { credits: sum } = await ledger.createQueryBuilder('u')
          .select('COALESCE(SUM(u.estimated_credits),0)', 'credits')
          .where('u.workspace_id = :workspaceId AND u.created_at >= :start AND NOT u.cached', { workspaceId, start })
          .getRawOne<{ credits: string }>() ?? { credits: '0' };
        if (Number(sum) + credits > limit) {
          throw new ProviderError(provider, 'payment_required', 'Workspace monthly credit budget would be exceeded. Raise it in Settings or use a lower-cost option.');
        }
      }
      if (workflow && workflow.limit > 0) {
        const { credits: sum } = await ledger.createQueryBuilder('u')
          .select('COALESCE(SUM(u.estimated_credits),0)', 'credits')
          .where("u.workspace_id = :workspaceId AND u.created_at >= :start AND NOT u.cached AND u.meta ->> 'workflowId' = :workflowId",
            { workspaceId, start: this.monthStart(), workflowId: workflow.id })
          .getRawOne<{ credits: string }>() ?? { credits: '0' };
        if (Number(sum) + credits > workflow.limit) {
          throw new ProviderError(provider, 'payment_required', 'This workflow would exceed its monthly estimated credit budget.');
        }
      }
      return ledger.save(ledger.create({ workspaceId, provider, action, units, unit, estimatedCredits: credits, cached: false,
        meta: { charge: 'reserved', ...(workflow && { workflowId: workflow.id }) } }));

    });

    let result: T;
    try {
      result = await operation();
    } catch (error) {
      // A timed-out request may have been accepted upstream. Keep its estimated charge.
      if (error instanceof ProviderError && error.kind !== 'unavailable') await this.usage.delete(charge.id);
      else await this.usage.save({ id: charge.id, meta: { ...charge.meta, charge: 'unconfirmed' } });
      throw error;
    }
    await this.usage.save({ id: charge.id, meta: { ...charge.meta, charge: 'confirmed' } });
    return result;
  }

  private monthStart() {
    const start = new Date();
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
    return start;
  }

  async monthlyCredits(workspaceId: string, provider?: string) {
    const start = this.monthStart();
    const qb = this.usage.createQueryBuilder('u')
      .select('COALESCE(SUM(u.estimated_credits),0)', 'credits')
      .addSelect('COALESCE(SUM(u.units),0)', 'units')
      .where('u.workspace_id = :workspaceId AND u.created_at >= :start AND u.cached = false', { workspaceId, start });
    if (provider) qb.andWhere('u.provider = :provider', { provider });
    const r = await qb.getRawOne();
    return { credits: Number(r.credits), units: Number(r.units) };
  }

  async byProvider(workspaceId: string) {
    const start = this.monthStart();
    const rows = await this.usage.createQueryBuilder('u')
      .select('u.provider', 'provider')
      .addSelect('COALESCE(SUM(u.units) FILTER (WHERE u.cached = false),0)', 'units')
      .addSelect('COALESCE(SUM(u.estimated_credits) FILTER (WHERE u.cached = false),0)', 'credits')
      .addSelect('COUNT(*) FILTER (WHERE u.cached = true)', 'cacheHits')
      .addSelect('COUNT(*)', 'calls')
      .where('u.workspace_id = :workspaceId AND u.created_at >= :start', { workspaceId, start })
      .groupBy('u.provider').getRawMany();
    return rows.map((r) => ({ provider: r.provider, units: Number(r.units), credits: Number(r.credits), cacheHits: Number(r.cacheHits), calls: Number(r.calls) }));
  }

  auditLog(workspaceId: string | null, userId: string | null, action: string, entity?: string, entityId?: string, meta: Record<string, any> = {}, ip?: string) {
    return this.audit.save(this.audit.create({ workspaceId, userId, action, entity: entity ?? null, entityId: entityId ?? null, meta, ip: ip ?? null }))
      .catch((e) => this.log.warn(`audit failed: ${e.message}`));
  }

  notify(workspaceId: string, type: 'success' | 'error' | 'info', title: string, body = '', link?: string, userId?: string) {
    return this.notes.save(this.notes.create({ workspaceId, userId: userId ?? null, type, title, body, link: link ?? null }));
  }
}
