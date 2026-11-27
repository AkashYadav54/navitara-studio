import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Patch, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { config } from '../config';
import { sha256 } from '../common/crypto';
import { AuthUser, Public, WorkspaceOptional } from '../common/auth.guard';
import { RefreshToken, User, Workspace, WorkspaceMember } from '../entities';

class UpdateProfileDto {
  @IsString() @MaxLength(80) name: string;
}

export class RegisterDto {
  @IsEmail() email: string;
  @IsString() @MinLength(8) @MaxLength(128) password: string;
  @IsString() @MinLength(1) @MaxLength(80) name: string;
}
export class LoginDto {
  @IsEmail() email: string;
  @IsString() @MaxLength(128) password: string;
}
export class RefreshDto {
  @IsString() refreshToken: string;
}

const REFRESH_DAYS = 14;
/** Per-IP attempts per minute on register/login. Default 10; raise only for automated tests (AUTH_RATE_LIMIT). */
const AUTH_LIMIT = Number(process.env.AUTH_RATE_LIMIT ?? 10);

@Injectable()
export class AuthService {
  constructor(
    private jwt: JwtService,
    private ds: DataSource,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(RefreshToken) private tokens: Repository<RefreshToken>,
    @InjectRepository(WorkspaceMember) private members: Repository<WorkspaceMember>,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    if (await this.users.findOneBy({ email })) throw new ConflictException('Email already registered');
    const user = await this.ds.transaction(async (m) => {
      const u = await m.save(User, m.create(User, { email, name: dto.name, passwordHash: await bcrypt.hash(dto.password, 11) }));
      const ws = await m.save(Workspace, m.create(Workspace, { name: `${dto.name}'s Studio`, ownerId: u.id, settings: { dailyGenerationLimit: 10, monthlyBudgetCredits: 100000 } }));
      await m.save(WorkspaceMember, m.create(WorkspaceMember, { workspaceId: ws.id, userId: u.id, role: 'owner' }));
      return u;
    });
    return this.issue(user);
  }

  async login(dto: LoginDto) {
    const user = await this.users.findOneBy({ email: dto.email.toLowerCase() });
    // compare against a dummy hash when the user is unknown to keep timing roughly constant
    const ok = await bcrypt.compare(dto.password, user?.passwordHash ?? '$2a$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
    if (!user || !ok) throw new UnauthorizedException('Invalid email or password');
    return this.issue(user);
  }

  /** Rotation: each refresh token is single-use. Replaying a revoked one revokes the whole family. */
  async refresh(raw: string) {
    const row = await this.tokens.findOneBy({ tokenHash: sha256(raw) });
    if (!row) throw new UnauthorizedException('Invalid refresh token');
    if (row.revokedAt) {
      await this.tokens.update({ familyId: row.familyId }, { revokedAt: new Date() });
      throw new UnauthorizedException('Refresh token reuse detected; please sign in again');
    }
    if (row.expiresAt < new Date()) throw new UnauthorizedException('Refresh token expired');
    const user = await this.users.findOneByOrFail({ id: row.userId });
    row.revokedAt = new Date();
    await this.tokens.save(row);
    return this.issue(user, row.familyId);
  }

  async logout(raw: string) {
    const row = await this.tokens.findOneBy({ tokenHash: sha256(raw) });
    if (row) await this.tokens.update({ familyId: row.familyId }, { revokedAt: new Date() });
    return { ok: true };
  }

  private async issue(user: User, familyId: string = randomUUID()) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, email: user.email }, { secret: config.jwtAccess, expiresIn: '15m' });
    const refreshToken = randomBytes(48).toString('base64url');
    await this.tokens.save(this.tokens.create({
      userId: user.id, familyId, tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_DAYS * 864e5), revokedAt: null,
    }));
    const memberships = await this.members.find({ where: { userId: user.id }, relations: { workspace: true } });
    return {
      accessToken, refreshToken, expiresIn: 900,
      user: { id: user.id, email: user.email, name: user.name },
      workspaces: memberships.map((m) => ({ id: m.workspaceId, name: m.workspace.name, role: m.role })),
    };
  }
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private svc: AuthService, @InjectRepository(User) private users: Repository<User>) {}

  @Public() @Throttle({ default: { limit: AUTH_LIMIT, ttl: 60_000 } }) @Post('register')
  register(@Body() dto: RegisterDto) { return this.svc.register(dto); }

  @Public() @Throttle({ default: { limit: AUTH_LIMIT, ttl: 60_000 } }) @Post('login')
  login(@Body() dto: LoginDto) { return this.svc.login(dto); }

  @Public() @Throttle({ default: { limit: 30, ttl: 60_000 } }) @Post('refresh')
  refresh(@Body() dto: RefreshDto) { return this.svc.refresh(dto.refreshToken); }

  @Public() @Post('logout')
  logout(@Body() dto: RefreshDto) { return this.svc.logout(dto.refreshToken); }

  @WorkspaceOptional() @Patch('me')
  async updateProfile(@Req() req: { user: AuthUser }, @Body() dto: UpdateProfileDto) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Enter a display name.');
    await this.users.update(req.user.id, { name });
    return this.me(req);
  }

  @WorkspaceOptional() @Get('me')
  async me(@Req() req: { user: AuthUser }) {
    const u = await this.users.findOneByOrFail({ id: req.user.id });
    return { id: u.id, email: u.email, name: u.name };
  }
}
