import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { readTimeline } from './timeline';
import { MediaAsset, Project, Scene, VideoGeneration, VoiceGeneration } from '../entities';

export interface Clearance { cleared: boolean; issues: string[] }

/**
 * Commercial-rights gate. A video is "commercially cleared" only if every voice track and every media asset
 * it uses carries commercial rights. Monetized renders/publishing are blocked otherwise. We never override
 * a provider's licence terms; we only report them.
 */
@Injectable()
export class ClearanceService {
  constructor(
    @InjectRepository(Scene) private scenes: Repository<Scene>,
    @InjectRepository(VoiceGeneration) private voices: Repository<VoiceGeneration>,
    @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>,
    @InjectRepository(VideoGeneration) private videos: Repository<VideoGeneration>,
  ) {}

  async evaluate(p: Project): Promise<Clearance> {
    const scenes = await this.scenes.find({ where: { projectId: p.id }, order: { position: 'ASC' } });
    const voices = await this.voices.findBy({ id: In(scenes.map((s) => s.voiceGenerationId).filter(Boolean) as string[]) });
    const timeline = readTimeline(p.config?.timeline);
    const assets = await this.assets.findBy({ workspaceId: p.workspaceId, id: In([...scenes.map((s) => s.mediaAssetId), p.config?.musicAssetId, ...[...timeline.audio, ...timeline.visuals].map((track) => track.assetId)].filter(Boolean) as string[]) });
    const issues: string[] = [];
    for (const s of scenes) {
      const v = voices.find((x) => x.id === s.voiceGenerationId);
      if (!v) issues.push(`Scene ${s.position + 1}: no narration audio yet`);
      else if (!v.commercialUse) issues.push(`Scene ${s.position + 1} narration (${v.provider}): ${v.licenseNote}`);
    }
    for (const a of assets) if (!a.commercialUse) issues.push(`Asset ${a.provider}/${a.externalId ?? a.id} is not licensed for commercial use`);
    return { cleared: issues.length === 0, issues };
  }

  /** Used by the publishing flow (Phase 2) and the UI: can this render be monetized/published? */
  async canPublishMonetized(projectId: string) {
    const latest = await this.videos.findOne({ where: { projectId, state: 'completed', preview: false }, order: { createdAt: 'DESC' } });
    if (!latest) return { allowed: false, issues: ['No completed full-quality render yet'] };
    return { allowed: latest.commercialCleared, issues: latest.clearanceIssues };
  }
}
