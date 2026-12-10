import fsp from 'fs/promises';
import path from 'path';
import type { S3Client } from '@aws-sdk/client-s3';
import { RescifyStore } from '../../shared/types';

export type StorageBackend = 'memory' | 'file' | 's3' | 'blob';

const IS_TEST = process.env.NODE_ENV === 'test';
const IS_VERCEL = Boolean(process.env.VERCEL);

const FILE_PATH =
  process.env.STORE_FILE?.trim() || path.resolve(process.cwd(), 'data', 'store.json');
const S3_BUCKET = process.env.STORE_S3_BUCKET?.trim() || '';
const S3_KEY = process.env.STORE_S3_KEY?.trim() || 'rescify/store.json';
const BLOB_KEY = process.env.STORE_BLOB_PATH?.trim() || 'rescify/store.json';
// Connecting a Vercel Blob store to the project injects BLOB_STORE_ID
// (plus an auto-rotating OIDC token). A read-write token also works.
const BLOB_ENABLED = Boolean(
  process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN
);
const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;

// Priority: Blob > S3 > local file > memory. Vercel functions have a read-only
// filesystem, so without remote storage they run in memory only.
let backend: StorageBackend = IS_TEST
  ? 'memory'
  : BLOB_ENABLED
    ? 'blob'
    : S3_BUCKET
      ? 's3'
      : IS_VERCEL
        ? 'memory'
        : 'file';

let s3Client: S3Client | null = null;
let writeChain: Promise<void> = Promise.resolve();
let warnedAboutMemoryFallback = false;

export function getStorageBackend(): StorageBackend {
  return backend;
}

/** True when data lives outside this process and other instances can read it. */
export function isSharedStorage(): boolean {
  return backend === 's3' || backend === 'blob';
}

export function describeStorage(): string {
  if (backend === 'blob') return `vercel-blob:${BLOB_KEY}`;
  if (backend === 's3') return `s3://${S3_BUCKET}/${S3_KEY}`;
  if (backend === 'file') return FILE_PATH;
  return 'in-memory only';
}

/** Returns the last persisted snapshot, or null when none exists yet. */
export async function loadSnapshot(): Promise<RescifyStore | null> {
  if (backend === 'memory') return null;
  if (backend === 'blob') return readBlobSnapshot();
  if (backend === 's3') return readS3Snapshot();
  return readFileSnapshot();
}

/**
 * Writes a snapshot and resolves when it has been persisted (or when the write
 * failed and was logged). Writes are serialized so they never interleave.
 */
export function saveSnapshot(snapshot: RescifyStore): Promise<void> {
  if (backend === 'memory') return Promise.resolve();

  writeChain = writeChain.then(async () => {
    try {
      if (backend === 'blob') {
        await writeBlobSnapshot(snapshot);
      } else if (backend === 's3') {
        await writeS3Snapshot(snapshot);
      } else if (backend === 'file') {
        await writeFileSnapshot(snapshot);
      }
    } catch (error) {
      if (backend === 'file' && isUnwritableError(error)) {
        backend = 'memory';
        if (!warnedAboutMemoryFallback) {
          warnedAboutMemoryFallback = true;
          console.warn(
            `[store] Cannot write ${FILE_PATH} (${describeError(error)}). ` +
              'Falling back to in-memory storage; data will not survive a restart.'
          );
        }
        return;
      }
      console.error(`[store] Failed to persist to ${describeStorage()}:`, error);
    }
  });

  return writeChain;
}

async function readFileSnapshot(): Promise<RescifyStore | null> {
  try {
    const text = await fsp.readFile(FILE_PATH, 'utf8');
    return parseSnapshot(text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writeFileSnapshot(snapshot: RescifyStore): Promise<void> {
  await fsp.mkdir(path.dirname(FILE_PATH), { recursive: true });
  const tempPath = `${FILE_PATH}.${process.pid}.tmp`;
  await fsp.writeFile(tempPath, JSON.stringify(snapshot), 'utf8');
  await fsp.rename(tempPath, FILE_PATH);
}

async function getS3Client(): Promise<S3Client> {
  if (!s3Client) {
    const { S3Client: Client } = await import('@aws-sdk/client-s3');
    s3Client = new Client({ region: REGION });
  }
  return s3Client;
}

async function readS3Snapshot(): Promise<RescifyStore | null> {
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await getS3Client();

  try {
    const result = await client.send(
      new GetObjectCommand({ Bucket: S3_BUCKET, Key: S3_KEY })
    );
    if (!result.Body) return null;
    return parseSnapshot(await result.Body.transformToString());
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

async function writeS3Snapshot(snapshot: RescifyStore): Promise<void> {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await getS3Client();

  await client.send(
    new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: S3_KEY,
      Body: JSON.stringify(snapshot),
      ContentType: 'application/json',
    })
  );
}

async function readBlobSnapshot(): Promise<RescifyStore | null> {
  const { get } = await import('@vercel/blob');

  // useCache:false bypasses the CDN cache so a write made by another instance
  // is visible immediately instead of up to 60 seconds later.
  const result = await get(BLOB_KEY, { access: 'private', useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;

  return parseSnapshot(await new Response(result.stream).text());
}

async function writeBlobSnapshot(snapshot: RescifyStore): Promise<void> {
  const { put } = await import('@vercel/blob');

  await put(BLOB_KEY, JSON.stringify(snapshot), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });
}

function parseSnapshot(text: string): RescifyStore | null {
  try {
    const parsed = JSON.parse(text) as Partial<RescifyStore>;
    if (
      !parsed ||
      !Array.isArray(parsed.shelters) ||
      !Array.isArray(parsed.response_teams) ||
      !Array.isArray(parsed.emergency_dispatches)
    ) {
      return null;
    }
    return {
      shelters: parsed.shelters,
      response_teams: parsed.response_teams,
      emergency_dispatches: parsed.emergency_dispatches,
    };
  } catch {
    return null;
  }
}

function isUnwritableError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return (
    code === 'EROFS' ||
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'ENOTDIR'
  );
}

function isNotFoundError(error: unknown): boolean {
  const err = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    err?.name === 'NoSuchKey' ||
    err?.name === 'NotFound' ||
    err?.$metadata?.httpStatusCode === 404
  );
}

function describeError(error: unknown): string {
  const err = error as NodeJS.ErrnoException;
  return err?.code ? `${err.code}: ${err.message}` : String(error);
}
