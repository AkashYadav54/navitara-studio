import {
  Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique, UpdateDateColumn,
} from 'typeorm';

abstract class Base {
  @PrimaryGeneratedColumn('uuid') id: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };

@Entity('users')
export class User extends Base {
  @Index({ unique: true }) @Column() email: string;
  @Column() passwordHash: string;
  @Column() name: string;
  @Column({ default: 'user' }) systemRole: string;
}

@Entity('workspaces')
export class Workspace extends Base {
  @Column() name: string;
  @Column('uuid') ownerId: string;
  /** Workspace settings: monthlyBudgetCredits, dailyGenerationLimit, default providers, branding. */
  @Column({ type: 'jsonb', default: {} }) settings: Record<string, any>;
}

@Entity('workspace_members')
@Unique(['workspaceId', 'userId'])
export class WorkspaceMember extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'workspace_id' }) workspace: Workspace;
  @Index() @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user: User;
  @Column({ default: 'editor' }) role: Role;
}

/** Refresh-token rotation with reuse detection: replaying a revoked token revokes the whole family. */
@Entity('refresh_tokens')
export class RefreshToken extends Base {
  @Index() @Column('uuid') userId: string;
  @Index() @Column('uuid') familyId: string;
  @Index({ unique: true }) @Column() tokenHash: string;
  @Column({ type: 'timestamptz' }) expiresAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) revokedAt: Date | null;
}

@Entity('projects')
export class Project extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'workspace_id' }) workspace: Workspace;
  @Column('uuid') createdBy: string;
  @Column() title: string;
  @Column({ type: 'text' }) topic: string;
  @Column({ type: 'text', nullable: true }) referenceArticle: string | null;
  @Column({ type: 'text', nullable: true }) customScript: string | null;
  @Column({ default: 'General audience' }) audience: string;
  @Column({ default: 'Educational content' }) category: string;
  @Column({ default: 'English' }) language: string;
  @Column({ default: 'youtube_long' }) format: string;
  @Column({ default: '16:9' }) aspect: string;
  @Column({ default: '720p' }) resolution: string;
  @Column({ type: 'int', default: 60 }) targetDuration: number;
  /** narrationStyle, ttsProvider, voiceId, voiceSettings, captionStyle, transition, theme, music, watermark... */
  @Column({ type: 'jsonb', default: {} }) config: Record<string, any>;
  @Index() @Column({ default: 'draft' }) status: string;
  @Column({ type: 'float', default: 0 }) progress: number;
  @Column({ type: 'text', nullable: true }) statusMessage: string | null;
  @Column({ type: 'text', nullable: true }) error: string | null;
  @Column({ type: 'varchar', nullable: true }) activeJobId: string | null;
  @Column({ default: false }) activeFinalRender: boolean;
  @Column({ type: 'boolean', default: false }) cancelRequested: boolean;
}

@Entity('video_scripts')
export class VideoScript extends Base {
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project: Project;
  @Column({ type: 'int', default: 1 }) version: number;
  @Column() provider: string;
  @Column({ type: 'text' }) hook: string;
  @Column({ type: 'text', default: '' }) callToAction: string;
  @Column({ type: 'jsonb', default: [] }) facts: string[];
  @Column({ type: 'jsonb', default: {} }) raw: Record<string, any>;
}

@Entity('scenes')
export class Scene extends Base {
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project: Project;
  @Column('uuid', { nullable: true }) scriptId: string | null;
  @Column({ type: 'int' }) position: number;
  @Column({ default: '' }) title: string;
  @Column({ type: 'text' }) narration: string;
  @Column({ type: 'text', default: '' }) visual: string;
  @Column({ type: 'jsonb', default: [] }) keywords: string[];
  @Column({ type: 'float', default: 6 }) duration: number;
  @Column({ default: 'fade' }) transition: string;
  @Column({ default: '' }) onScreenText: string;
  @Column({ type: 'text', default: '' }) audioNote: string;
  @Column({ type: 'boolean', default: false }) needsVerification: boolean;
  @Column({ type: 'jsonb', default: [] }) sources: string[];
  @Column('uuid', { nullable: true }) mediaAssetId: string | null;
  @Column({ type: 'jsonb', default: [] }) captionWords: { text: string; start: number; end: number }[];
  @Column({ type: 'float', default: 0 }) mediaIn: number;
  @Column({ default: false }) sourceAudio: boolean;
  @Column({ type: 'float', default: 1 }) narrationVolume: number;
  @Column('uuid', { nullable: true }) voiceGenerationId: string | null;
}

@Entity('media_assets')
@Index(['workspaceId', 'provider', 'externalId'])
export class MediaAsset extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'workspace_id' }) workspace: Workspace;
  @Column() provider: string;
  @Column({ type: 'varchar', nullable: true }) externalId: string | null;
  @Column() kind: string;
  @Column({ type: 'text' }) path: string;
  @Column({ type: 'text', nullable: true }) thumbUrl: string | null;
  @Column({ type: 'text', nullable: true }) sourceUrl: string | null;
  @Column({ type: 'varchar', nullable: true }) author: string | null;
  @Column({ default: 'unknown' }) license: string;
  @Column({ type: 'text', nullable: true }) licenseUrl: string | null;
  @Column({ default: true }) commercialUse: boolean;
  @Column({ type: 'int', nullable: true }) width: number | null;
  @Column({ type: 'int', nullable: true }) height: number | null;
  @Column({ type: 'float', nullable: true }) duration: number | null;
  @Column({ type: 'varchar', nullable: true }) orientation: string | null;
  @Index() @Column({ type: 'varchar', nullable: true }) sha256: string | null;
  @Column({ type: 'int', default: 0 }) sizeBytes: number;
  @Column({ default: false }) favorite: boolean;
}

@Entity('voice_generations')
export class VoiceGeneration extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @Index() @Column('uuid', { nullable: true }) projectId: string | null;
  @Column('uuid', { nullable: true }) sceneId: string | null;
  @Column() provider: string;
  @Column() voiceId: string;
  @Index() @Column() cacheKey: string;
  @Column({ type: 'text' }) path: string;
  @Column({ type: 'float', default: 0 }) duration: number;
  @Column({ type: 'int', default: 0 }) characters: number;
  @Column({ type: 'jsonb', default: {} }) settings: Record<string, any>;
  @Column({ default: false }) commercialUse: boolean;
  @Column({ type: 'text', default: '' }) licenseNote: string;
}

@Entity('video_generations')
export class VideoGeneration extends Base {
  @Column({ type: 'uuid', nullable: true }) pipelineJobId: string | null;
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project: Project;
  @Column({ default: false }) preview: boolean;
  @Column({ default: 'rendering' }) state: string;
  @Column({ type: 'varchar', nullable: true }) workerJobId: string | null;
  @Column({ type: 'text', nullable: true }) path: string | null;
  @Column({ type: 'text', nullable: true }) thumbPath: string | null;
  @Column({ type: 'float', nullable: true }) duration: number | null;
  @Column({ type: 'bigint', nullable: true }) sizeBytes: string | null;
  @Column({ type: 'varchar', nullable: true }) resolution: string | null;
  @Column({ type: 'boolean', default: false }) commercialCleared: boolean;
  @Column({ type: 'jsonb', default: [] }) clearanceIssues: string[];
  @Column({ type: 'text', nullable: true }) error: string | null;
}

@Entity('subtitles')
export class Subtitle extends Base {
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project: Project;
  @Column({ default: 'srt' }) format: string;
  @Column({ default: 'en' }) language: string;
  @Column({ type: 'text' }) content: string;
  @Column({ default: 'estimated' }) timing: string;
}

@Entity('thumbnails')
export class Thumbnail extends Base {
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project: Project;
  @Column({ type: 'text' }) path: string;
  @Column({ type: 'jsonb', default: {} }) design: Record<string, any>;
  @Column({ default: false }) selected: boolean;
}

@Entity('thumbnail_designs')
export class ThumbnailDesign extends Base {
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'project_id' }) project: Project;
  @Column({ length: 80 }) name: string;
  @Column('jsonb') design: import('@navitara/shared').ThumbnailDesignData;
}

@Entity('youtube_channels')
export class YoutubeChannel extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'workspace_id' }) workspace: Workspace;
  @Column() channelId: string;
  @Column() title: string;
  @Column({ type: 'text', nullable: true }) encryptedRefreshToken: string | null;
  @Column({ type: 'jsonb', default: {} }) stats: Record<string, any>;
}

@Entity('scheduled_posts')
export class ScheduledPost extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @Column('uuid') projectId: string;
  @Column('uuid', { nullable: true }) channelId: string | null;
  @Index() @Column({ type: 'timestamptz', nullable: true }) publishAt: Date | null;
  @Column({ default: 'draft' }) status: string;
  @Column({ default: 'private' }) privacy: string;
  @Column({ type: 'jsonb', default: {} }) metadata: Record<string, any>;
  @Column({ default: false }) approved: boolean;
}

@Entity('automation_workflows')
export class AutomationWorkflow extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @Column() name: string;
  @Column({ type: 'jsonb', default: {} }) graph: Record<string, any>;
  @Column({ type: 'jsonb', default: {} }) settings: Record<string, any>;
  @Column({ default: false }) enabled: boolean;
}

@Entity('workflow_executions')
export class WorkflowExecution extends Base {
  @Index() @Column('uuid') workflowId: string;
  @ManyToOne(() => AutomationWorkflow, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'workflow_id' }) workflow: AutomationWorkflow;
  @Column({ default: 'pending' }) status: string;
  @Column({ type: 'jsonb', default: [] }) log: any[];
  @Column({ type: 'text', nullable: true }) error: string | null;
}

@Entity('api_credentials')
@Unique(['workspaceId', 'provider'])
export class ApiCredential extends Base {
  @Column({ type: 'jsonb', nullable: true })
  quota: { used: number; limit: number; unit: 'characters' | 'requests'; observedAt: string } | null;
  @Index() @Column('uuid') workspaceId: string;
  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'workspace_id' }) workspace: Workspace;
  @Column() provider: string;
  /** base64(iv|tag|ciphertext), AES-256-GCM. Never returned by any endpoint. */
  @Column({ type: 'text' }) encrypted: string;
  @Column() last4: string;
  /** Plan the user attests to ('free' | 'paid'); drives commercial-use gating. */
  @Column({ type: 'varchar', nullable: true }) plan: string | null;
  @Column({ default: 'untested' }) status: string;
  @Column({ type: 'text', nullable: true }) statusMessage: string | null;
  @Column({ type: 'timestamptz', nullable: true }) lastTestedAt: Date | null;
}

@Entity('usage_records')
export class UsageRecord extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @Index() @Column() provider: string;
  @Column() action: string;
  @Column({ type: 'int', default: 0 }) units: number;
  @Column({ default: 'requests' }) unit: string;
  @Column({ type: 'float', default: 0 }) estimatedCredits: number;
  @Column({ default: false }) cached: boolean;
  @Column({ type: 'jsonb', default: {} }) meta: Record<string, any>;
}

@Entity('notifications')
export class Notification extends Base {
  @Index() @Column('uuid') workspaceId: string;
  @Column('uuid', { nullable: true }) userId: string | null;
  @Column() type: string;
  @Column() title: string;
  @Column({ type: 'text', default: '' }) body: string;
  @Column({ type: 'varchar', nullable: true }) link: string | null;
  @Column({ default: false }) read: boolean;
}

@Entity('audit_logs')
export class AuditLog extends Base {
  @Index() @Column('uuid', { nullable: true }) workspaceId: string | null;
  @Column('uuid', { nullable: true }) userId: string | null;
  @Column() action: string;
  @Column({ type: 'varchar', nullable: true }) entity: string | null;
  @Column({ type: 'varchar', nullable: true }) entityId: string | null;
  @Column({ type: 'jsonb', default: {} }) meta: Record<string, any>;
  @Column({ type: 'varchar', nullable: true }) ip: string | null;
}
