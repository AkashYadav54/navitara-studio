import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { THUMBNAIL_FONTS, THUMBNAIL_THEMES } from '@navitara/shared';
import { EntityManager, Repository } from 'typeorm';
import { z } from 'zod';
import { Ctx, MinRole } from '../common/auth.guard';
import { MediaAsset, Project, ThumbnailDesign } from '../entities';

const designBody = z.object({
  name: z.string().trim().min(1).max(80),
  design: z.object({
    theme: z.enum(THUMBNAIL_THEMES),
    backgroundAssetId: z.string().uuid().nullable(),
    backgroundPlacement: z.object({
      horizontal: z.number().int().min(0).max(100),
      vertical: z.number().int().min(0).max(100),
      zoom: z.number().int().min(100).max(300),
    }).optional(),
    layers: z.array(z.object({
      text: z.string().max(160),
      font: z.enum(THUMBNAIL_FONTS),
      size: z.number().int().min(20).max(150),
      color: z.string().regex(/^#[a-f0-9]{6}$/i),
      x: z.number().int().min(0).max(1240),
      y: z.number().int().min(24).max(704),
    })).min(1).max(8),
  }),
});

@Controller('projects/:projectId/thumbnail-designs')
export class ThumbnailDesignsController {
  constructor(@InjectRepository(ThumbnailDesign) private designs: Repository<ThumbnailDesign>) {}

  @Get()
  async list(@Ctx() ctx: Ctx, @Param('projectId', ParseUUIDPipe) projectId: string) {
    await this.project(this.designs.manager, ctx, projectId);
    return this.designs.find({ where: { projectId }, order: { updatedAt: 'DESC' }, take: 30 });
  }

  @Post() @MinRole('editor')
  create(@Ctx() ctx: Ctx, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() body: unknown) {
    return this.save(ctx, projectId, body);
  }

  @Put(':id') @MinRole('editor')
  update(@Ctx() ctx: Ctx, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.save(ctx, projectId, body, id);
  }

  private async project(manager: EntityManager, ctx: Ctx, id: string, lock = false) {
    const project = await manager.findOne(Project, {
      where: { id, workspaceId: ctx.workspaceId },
      ...(lock && { lock: { mode: 'pessimistic_write' } }),
    });
    if (!project) throw new NotFoundException('Project not found.');
  }

  private async save(ctx: Ctx, projectId: string, body: unknown, id?: string) {
    const parsed = designBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Enter a design name and valid thumbnail layers.');
    const { name, design } = parsed.data;
    return this.designs.manager.transaction(async (manager) => {
      await this.project(manager, ctx, projectId, true);
      if (design.backgroundAssetId && !await manager.existsBy(MediaAsset, {
        id: design.backgroundAssetId, workspaceId: ctx.workspaceId, kind: 'image',
      })) throw new BadRequestException('Choose a background image from this workspace.');
      if (id) {
        const row = await manager.findOneBy(ThumbnailDesign, { id, projectId });
        if (!row) throw new NotFoundException('Thumbnail design not found.');
        return manager.save(ThumbnailDesign, Object.assign(row, { name, design }));
      }
      if (await manager.countBy(ThumbnailDesign, { projectId }) >= 30) {
        throw new BadRequestException('This project already has 30 thumbnail designs.');
      }
      return manager.save(ThumbnailDesign, manager.create(ThumbnailDesign, { projectId, name, design }));
    });
  }
}
