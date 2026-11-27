import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { config } from '../config';
import { WorkspaceMember } from '../entities';

/** Real-time progress. Clients authenticate with a short-lived workspace ticket and only join rooms of workspaces they belong to. */
@WebSocketGateway({ cors: { origin: config.webOrigin, credentials: true } })
export class ProgressGateway implements OnGatewayConnection {
  @WebSocketServer() server: Server;
  private log = new Logger('WS');

  constructor(private jwt: JwtService, @InjectRepository(WorkspaceMember) private members: Repository<WorkspaceMember>) {}

  async handleConnection(client: Socket) {
    try {
      const { token, workspaceId } = client.handshake.auth as { token?: string; workspaceId?: string };
      const p = await this.jwt.verifyAsync(token ?? '', { secret: config.jwtAccess + ':studio-progress', audience: 'studio-progress' });
      if (p.scope !== 'project-progress' || p.workspaceId !== workspaceId) throw new Error('invalid progress ticket');
      if (!workspaceId || !(await this.members.findOneBy({ workspaceId, userId: p.sub }))) throw new Error('not a member');
      await client.join(`ws:${workspaceId}`);
    } catch (e) {
      this.log.debug(`rejected socket: ${(e as Error).message}`);
      client.disconnect(true);
    }
  }

  emit(workspaceId: string, event: string, payload: unknown) {
    this.server?.to(`ws:${workspaceId}`).emit(event, payload);
  }
}
