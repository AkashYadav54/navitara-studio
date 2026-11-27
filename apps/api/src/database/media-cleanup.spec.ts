import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOrphanMedia } from './media-cleanup';

it('reports old unreferenced files only inside managed storage directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'navitara-media-'));
  try {
    for (const directory of ['media', 'renders', 'logs', '.quarantine']) await mkdir(join(root, directory));
    const old = new Date('2026-11-01T00:00:00Z');
    for (const path of ['media/in-use.jpg', 'renders/orphan.mp4', 'logs/old.txt', '.quarantine/old.mp4']) {
      await writeFile(join(root, path), 'sample');
      await utimes(join(root, path), old, old);
    }
    await writeFile(join(root, 'media/current.jpg'), 'recent');
    const candidates = await findOrphanMedia(root, ['media\\in-use.jpg'], old.getTime() + 60_000);
    expect(candidates).toEqual([{ path: 'renders/orphan.mp4', bytes: 6, modifiedAt: +old }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
