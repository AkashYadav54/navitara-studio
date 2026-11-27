import { mkdir, writeFile, readFile, stat, rm, rename } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { config } from '../config';

/** Resolve a storage-relative path, rejecting traversal and absolute paths. */
export function storagePath(rel: string): string {
  if (!rel || rel.includes('\0') || isAbsolute(rel)) throw new Error('Invalid storage path');
  const abs = resolve(config.storage, rel);
  const r = relative(config.storage, abs);
  if (r.startsWith('..') || isAbsolute(r) || r.split(sep).includes('..')) throw new Error('Path escapes storage');
  return abs;
}

export const toRel = (abs: string) => relative(config.storage, abs).split(sep).join('/');

const bucket = process.env.S3_BUCKET?.trim();
const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
const client = bucket ? new S3Client({
  region: process.env.AWS_REGION ?? 'us-east-1',
  endpoint,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
}) : undefined;
export const usesObjectStorage = Boolean(client);
const restoring = new Map<string, Promise<string>>();

export async function persistExistingFile(rel: string) {
  if (!client || !bucket) return;
  const abs = storagePath(rel);
  const size = (await stat(abs)).size;
  await new Upload({
    client,
    params: { Bucket: bucket, Key: toRel(abs), Body: createReadStream(abs), ContentLength: size },
    leavePartsOnError: false,
  }).done();
}

export async function ensureFile(rel: string): Promise<string> {
  const abs = storagePath(rel);
  if (!client || !bucket || existsSync(abs)) return abs;
  const pending = restoring.get(abs);
  if (pending) return pending;
  const cache = restoreObject(client, bucket, abs);
  restoring.set(abs, cache);
  try { return await cache; }
  finally { restoring.delete(abs); }
}

async function restoreObject(s3: S3Client, name: string, abs: string) {
  const temporary = abs + '.' + randomUUID() + '.partial';
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: name, Key: toRel(abs) }));
    if (!object.Body) throw new Error('Object body is missing');
    await mkdir(dirname(abs), { recursive: true });
    await pipeline(object.Body.transformToWebStream(), createWriteStream(temporary, { flags: 'wx' }));
    await rename(temporary, abs);
    return abs;
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function putFile(rel: string, data: Buffer | string) {
  const abs = storagePath(rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, data);
  if (client && bucket) await client.send(new PutObjectCommand({ Bucket: bucket, Key: toRel(abs), Body: data }));
  return abs;
}

export const getFile = async (rel: string) => readFile(await ensureFile(rel));
export async function fileExists(rel: string) {
  try { return existsSync(await ensureFile(rel)); }
  catch (error) {
    if ((error as Error).name === 'NoSuchKey') return false;
    throw error;
  }
}
export const fileSize = async (rel: string) => (await stat(await ensureFile(rel))).size;
export const removeFile = (rel: string) => rm(storagePath(rel), { force: true, recursive: true });
