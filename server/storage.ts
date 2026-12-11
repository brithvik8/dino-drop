import {
  S3Client,
  CopyObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

let cachedS3: S3Client | null = null;

export function getStorageBucket(): string {
  return process.env.NEON_STORAGE_BUCKET || 'shared-files';
}

export function getS3Client(): S3Client {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const region = process.env.AWS_REGION;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

  if (!endpoint || !region || !accessKeyId || !secretAccessKey) {
    throw new Error('Neon Object Storage credentials are not fully configured.');
  }

  if (!cachedS3) {
    cachedS3 = new S3Client({
      region,
      endpoint,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
      forcePathStyle: true,
    });
  }

  return cachedS3;
}

export async function createPresignedPutUrl(params: {
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds?: number;
}): Promise<string> {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  return getSignedUrl(
    s3,
    new PutObjectCommand({
      Bucket: bucket,
      Key: params.key,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    }),
    { expiresIn: params.expiresInSeconds ?? 300 }
  );
}

export async function copyStorageObject(params: {
  sourceKey: string;
  destKey: string;
  contentType: string;
}): Promise<void> {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  const encodedSource = `${bucket}/${params.sourceKey}`
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  await s3.send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: encodedSource,
      Key: params.destKey,
      ContentType: params.contentType,
      MetadataDirective: 'REPLACE',
    })
  );
}

export function buildContentDispositionAttachment(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()!*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function createPresignedGetUrl(params: {
  key: string;
  fileName: string;
  contentType: string;
  disposition: 'attachment' | 'inline';
  expiresInSeconds?: number;
}): Promise<string> {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  const responseDisposition =
    params.disposition === 'attachment'
      ? buildContentDispositionAttachment(params.fileName)
      : 'inline';

  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: bucket,
      Key: params.key,
      ResponseContentDisposition: responseDisposition,
      ResponseContentType: params.contentType,
    }),
    { expiresIn: params.expiresInSeconds ?? 300 }
  );
}

export async function headStorageObject(key: string) {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  return s3.send(
    new HeadObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
}

export async function readStorageObjectHeadBytes(key: string, maxBytes = 4096): Promise<Uint8Array> {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  const res = await s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      Range: `bytes=0-${Math.max(0, maxBytes - 1)}`,
    })
  );
  if (!res.Body) {
    return new Uint8Array(0);
  }
  return res.Body.transformToByteArray();
}

export async function deleteStorageObject(key: string): Promise<void> {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  await s3.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
}

export async function listObjectsByPrefix(params: {
  prefix: string;
  continuationToken?: string;
  maxKeys?: number;
}) {
  const s3 = getS3Client();
  const bucket = getStorageBucket();
  return s3.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: params.prefix,
      ContinuationToken: params.continuationToken,
      MaxKeys: params.maxKeys ?? 1000,
    })
  );
}

export async function deleteStorageObjects(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const s3 = getS3Client();
  const bucket = getStorageBucket();

  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: chunk.map((Key) => ({ Key })),
          Quiet: true,
        },
      })
    );
  }
}
