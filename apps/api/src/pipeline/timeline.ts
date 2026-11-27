import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

const cropEdge = z.number().finite().min(0).max(0.45).optional();
const start = z.number().finite().min(0).max(7200);
const length = z.number().finite().min(0.1).max(7200);
const schema = z.object({
  overlays: z.array(z.object({ start, duration: length, text: z.string().trim().min(1).max(150), position: z.enum(['top', 'center', 'bottom']) })).max(30),
  visuals: z.array(z.object({ assetId: z.string().uuid(), start, duration: length, sourceIn: start, width: z.number().finite().min(0.15).max(0.8), cropEdges: z.object({ top: cropEdge, right: cropEdge, bottom: cropEdge, left: cropEdge }).optional(), opacity: z.number().finite().min(0).max(1).optional(), monochrome: z.boolean().optional(), cropX: z.number().finite().min(0).max(1).optional(), cropY: z.number().finite().min(0).max(1).optional(), cropZoom: z.number().finite().min(1).max(3).optional(), rotation: z.number().int().min(0).max(359).optional(), corner: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center']), position: z.object({ x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1) }).optional() })).max(8).default([]),
  audio: z.array(z.object({ assetId: z.string().uuid(), start, duration: length, sourceIn: start, volume: z.number().finite().min(0).max(1) })).max(12),
});

export function readTimeline(value: unknown) {
  const parsed = schema.safeParse(value ?? { overlays: [], audio: [] });
  if (!parsed.success) throw new BadRequestException('Timeline tracks contain invalid values.');
  return parsed.data;
}
