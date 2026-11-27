import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export interface CaptionWord { text: string; start: number; end: number }

const input = z.array(z.object({
  text: z.string().trim().min(1).max(100),
  start: z.number().finite().min(0),
  end: z.number().finite().min(0),
})).max(1000);

export function captionWords(value: unknown, transcript: string, duration: number): CaptionWord[] {
  if (value === undefined) return [];
  const result = input.safeParse(value);
  if (!result.success) throw new BadRequestException('Invalid caption timing.');
  const words = result.data;
  if (!words.length) return [];
  if (words.map((word) => word.text).join(' ') !== transcript.trim().replace(/\s+/g, ' ') ||
      words.some((word, i) => word.end <= word.start || word.end > duration ||
        (i > 0 && word.start < words[i - 1].end))) {
    throw new BadRequestException('Caption timing must match the transcript and fit the source clip.');
  }
  return words;
}
