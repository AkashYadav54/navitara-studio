import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { config } from '../config';
import { AppDataSource } from './data-source';

const managedDirectories = ['media', 'voice', 'renders'];
const key = (path: string) => {
  const normal = path.split(/[/\\]+/).join('/');
  return process.platform === 'win32' ? normal.toLowerCase() : normal;
};

export async function findOrphanMedia(root: string, references: string[], before: number) {
  const inUse = new Set(references.map(key));
  const candidates: { path: string; bytes: number; modifiedAt: number }[] = [];
  async function scan(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) await scan(absolute);
      if (!entry.isFile()) continue;
      const path = relative(root, absolute).split(sep).join('/');
      if (inUse.has(key(path))) continue;
      const info = await lstat(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (info?.isFile() && info.mtimeMs < before) candidates.push({ path, bytes: info.size, modifiedAt: info.mtimeMs });
    }
  }
  for (const name of managedDirectories) {
    const directory = join(root, name);
    const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info?.isDirectory()) await scan(directory);
  }
  return candidates;
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.some((flag) => flag !== '--quarantine')) throw new Error('Expected --quarantine or no arguments for a dry run.');
  const quarantine = flags.includes('--quarantine');
  const root = resolve(config.storage);
  await AppDataSource.initialize();
  try {
    const references = await AppDataSource.query<{ path: string }[]>(`
      SELECT path FROM media_assets
      UNION SELECT path FROM voice_generations
      UNION SELECT path FROM video_generations WHERE path IS NOT NULL
      UNION SELECT thumb_path FROM video_generations WHERE thumb_path IS NOT NULL
      UNION SELECT path FROM thumbnails
    `);
    const cutoff = Date.now() - 7 * 86_400_000;
    const candidates = await findOrphanMedia(root, references.map(({ path }) => path), cutoff);
    const bytes = candidates.reduce((total, item) => total + item.bytes, 0);
    console.log(JSON.stringify({ mode: quarantine ? 'quarantine' : 'dry run', orphanFiles: candidates.length, bytes }));
    if (!quarantine || !candidates.length) return;
    const [active] = await AppDataSource.query<{ running: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM projects WHERE active_job_id IS NOT NULL) AS running',
    );
    if (active.running) throw new Error('Stop the API and worker and let pending exports finish before quarantine.');
    const base = join(root, '.quarantine');
    await mkdir(base, { recursive: true });
    if (!(await lstat(base)).isDirectory()) throw new Error('The quarantine path must be a local directory.');
    const destination = join(base, randomUUID());
    await mkdir(destination);
    let moved = 0;
    for (const file of candidates) {
      const from = join(root, file.path);
      const info = await lstat(from);
      if (!info.isFile() || info.mtimeMs !== file.modifiedAt || info.size !== file.bytes) continue;
      const to = join(destination, file.path);
      await mkdir(resolve(to, '..'), { recursive: true });
      await rename(from, to);
      moved++;
    }
    console.log(JSON.stringify({ moved, directory: destination }));
  } finally {
    await AppDataSource.destroy();
  }
}

if (require.main === module) {
  main().catch((error: Error) => { console.error(error.message); process.exitCode = 1; });
}
