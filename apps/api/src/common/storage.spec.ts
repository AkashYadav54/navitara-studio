import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

jest.mock('@aws-sdk/client-s3', () => {
  const actual = jest.requireActual('@aws-sdk/client-s3');
  return { ...actual, S3Client: jest.fn() };
});

it('stores media by relative key and restores a missing local file for concurrent callers', async () => {
  const previous = process.env.S3_BUCKET;
  const objects = new Map<string, Buffer>();
  const send = jest.fn(async (command: PutObjectCommand | GetObjectCommand) => {
    const key = command.input.Key!;
    if (command instanceof PutObjectCommand) {
      objects.set(key, Buffer.from(command.input.Body as Buffer));
      return {};
    }
    const bytes = objects.get(key);
    if (!bytes) throw Object.assign(new Error('Missing object'), { name: 'NoSuchKey' });
    return { Body: { transformToWebStream: () => Readable.toWeb(Readable.from([bytes])) } };
  });
  jest.mocked(S3Client).mockImplementation(() => ({ send }) as unknown as S3Client);
  process.env.S3_BUCKET = 'local-mock';
  const storage = await import('./storage');
  const folder = 'test-storage/' + randomUUID();
  const path = folder + '/sample.mp4';
  try {
    const sample = Buffer.from('fixture bytes');
    await storage.putFile(path, sample);
    expect(objects.get(path)).toEqual(sample);
    await storage.removeFile(path);
    await expect(Promise.all([storage.getFile(path), storage.getFile(path)])).resolves.toEqual([sample, sample]);
    expect(send.mock.calls.filter(([command]) => command instanceof GetObjectCommand)).toHaveLength(1);
    await expect(storage.fileExists(folder + '/missing.mp4')).resolves.toBe(false);
  } finally {
    await storage.removeFile(folder);
    if (previous === undefined) delete process.env.S3_BUCKET;
    else process.env.S3_BUCKET = previous;
  }
});
