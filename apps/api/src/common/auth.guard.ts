import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { config } from '../config';
import { Role, ROLE_RANK, WorkspaceMember } from '../entities';

export interface AuthUser { id: string; email: string }
export interface Ctx { user: AuthUser; workspaceId: string; role: Role }

export const Public = () => SetMetadata('public', true);
export const WorkspaceOptional = () => SetMetadata('workspaceOptional', true);
/** Minimum workspace role required for a route. Default (no decorator) = viewer. */
export const MinRole = (role: Role) => SetMetadata('minRole', role);
export const Ctx = createParamDecorator((_: unknown, c: ExecutionContext): Ctx => c.switchToHttp().getRequest().ctx);

/**
 * Global guard: verifies the bearer JWT, then resolves workspace membership from the
 * `x-workspace-id` header. Every workspace-scoped query downstream uses ctx.workspaceId,
 * which is what enforces tenant isolation.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private jwt: JwtService,
    private reflector: Reflector,
    @InjectRepository(WorkspaceMember) private members: Repository<WorkspaceMember>,
  ) {}

  async canActivate(c: ExecutionContext) {
    if (c.getType() !== 'http') return true;
    if (this.reflector.getAllAndOverride<boolean>('public', [c.getHandler(), c.getClass()])) return true;
    const req = c.switchToHttp().getRequest();
    const header: string = req.headers.authorization ?? '';
    // <video>/<audio>/<a download> cannot set headers, so a short-lived token is also accepted in ?token= for GET file routes
    const token = header.startsWith('Bearer ') ? header.slice(7) : (req.method === 'GET' && req.path.startsWith('/files/')) ? (req.query?.token as string) : undefined;
    if (!token) throw new UnauthorizedException('Missing token');
    let payload: any;
    try { payload = await this.jwt.verifyAsync(token, { secret: config.jwtAccess }); }
    catch { throw new UnauthorizedException('Invalid or expired token'); }
    req.user = { id: payload.sub, email: payload.email } as AuthUser;

    const wsId = (req.headers['x-workspace-id'] as string) || (req.query?.workspace as string);
    if (wsId) {
      if (!/^[0-9a-f-]{36}$/i.test(wsId)) throw new ForbiddenException('Invalid workspace');
      const m = await this.members.findOneBy({ workspaceId: wsId, userId: payload.sub });
      if (!m) throw new ForbiddenException('Not a member of this workspace');
      const min = this.reflector.getAllAndOverride<Role>('minRole', [c.getHandler(), c.getClass()]) ?? 'viewer';
      if (ROLE_RANK[m.role] < ROLE_RANK[min]) throw new ForbiddenException(`Requires ${min} role`);
      req.ctx = { user: req.user, workspaceId: wsId, role: m.role } as Ctx;
    } else {
      if (!this.reflector.getAllAndOverride<boolean>('workspaceOptional', [c.getHandler(), c.getClass()])) throw new ForbiddenException('Workspace is required');
      req.ctx = { user: req.user, workspaceId: '', role: 'viewer' } as Ctx;
    }
    return true;
  }
}
