import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { contentDisposition } from './content-disposition.ts';
import type { ObjectStore } from './types.ts';

const PART_URL_SECONDS = 15 * 60;
const DOWNLOAD_URL_SECONDS = 5 * 60;
/** クライアントが指定する種類は使わない。ブラウザーに中身を解釈させない */
const CONTENT_TYPE = 'application/octet-stream';

export interface S3ObjectStoreOptions {
  region: string;
  endpoint?: string | undefined;
  /** 署名付き URL に使う endpoint。local では、ブラウザーから届く address が API と違う */
  publicEndpoint?: string | undefined;
  bucket: string;
}

const errorOf = (error: unknown) => {
  const { name, $metadata } = (error ?? {}) as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return { name, status: $metadata?.httpStatusCode };
};

export function createS3ObjectStore(options: S3ObjectStoreOptions): ObjectStore {
  const { region, endpoint, publicEndpoint, bucket: Bucket } = options;
  const createClient = (url: string | undefined) =>
    new S3Client({
      region,
      // 指定した endpoint は、AWS_ENDPOINT_URL_S3 より優先される
      ...(url === undefined ? {} : { endpoint: url, forcePathStyle: true }),
      // 署名付き URL に、送る側が計算できない checksum を入れない
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: {
        connectionTimeout: 5_000,
        requestTimeout: 30_000,
        // 指定しないと、超えても警告を出すだけで待ち続ける
        throwOnRequestTimeout: true,
      },
    });
  const client = createClient(endpoint);
  const signer = createClient(publicEndpoint ?? endpoint);
  const uploadOrigin =
    endpoint === undefined
      ? `https://${Bucket}.s3.${region}.amazonaws.com`
      : new URL(publicEndpoint ?? endpoint).origin;
  const abortable = (signal: AbortSignal | undefined) =>
    signal === undefined ? {} : { abortSignal: signal };

  return {
    uploadOrigin,
    async createUpload(Key) {
      const { UploadId } = await client.send(
        new CreateMultipartUploadCommand({
          Bucket,
          Key,
          StorageClass: 'INTELLIGENT_TIERING',
          ContentType: CONTENT_TYPE,
        }),
      );
      if (UploadId === undefined) throw new Error('分割送信を開始できません');
      return UploadId;
    },
    async listParts(Key, UploadId, signal) {
      try {
        // part の番号は 128 までなので、1 回の応答(1,000 件)に収まる
        const { Parts = [] } = await client.send(
          new ListPartsCommand({ Bucket, Key, UploadId }),
          abortable(signal),
        );
        return Parts.map(({ PartNumber = 0, ETag = '', Size = 0 }) => ({
          partNumber: PartNumber,
          etag: ETag,
          size: Size,
        }));
      } catch (error) {
        if (errorOf(error).name === 'NoSuchUpload') return undefined;
        throw error;
      }
    },
    async completeUpload(Key, UploadId, parts, signal) {
      try {
        await client.send(
          new CompleteMultipartUploadCommand({
            Bucket,
            Key,
            UploadId,
            // 完成した object は上書きしない(IAM もこの header を求める)
            IfNoneMatch: '*',
            MultipartUpload: {
              Parts: parts.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag })),
            },
          }),
          abortable(signal),
        );
        return true;
      } catch (error) {
        const { name, status } = errorOf(error);
        if (name === 'NoSuchUpload' || name === 'InvalidPart' || status === 412 || status === 409) {
          return false;
        }
        throw error;
      }
    },
    async abortUpload(Key, UploadId, signal) {
      try {
        await client.send(
          new AbortMultipartUploadCommand({ Bucket, Key, UploadId }),
          abortable(signal),
        );
      } catch (error) {
        if (errorOf(error).name !== 'NoSuchUpload') throw error;
      }
    },
    async head(Key, signal) {
      try {
        const { ContentLength, VersionId } = await client.send(
          new HeadObjectCommand({ Bucket, Key }),
          abortable(signal),
        );
        if (ContentLength === undefined || VersionId === undefined) {
          throw new Error('object の大きさか版が分かりません(bucket の versioning が必要です)');
        }
        return { size: ContentLength, versionId: VersionId };
      } catch (error) {
        // 一覧の権限がないので、存在しない object は 403 になる
        const { status } = errorOf(error);
        if (status === 404 || status === 403) return undefined;
        throw error;
      }
    },
    async deleteObject(Key, signal) {
      await client.send(new DeleteObjectCommand({ Bucket, Key }), abortable(signal));
    },
    signPart({ key, uploadId, partNumber, size }) {
      const command = new UploadPartCommand({
        Bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: size,
      });
      return getSignedUrl(signer, command, {
        expiresIn: PART_URL_SECONDS,
        signableHeaders: new Set(['host', 'content-length']),
      });
    },
    signDownload({ key, versionId, fileName }) {
      const command = new GetObjectCommand({
        Bucket,
        Key: key,
        // 照合した版だけを渡す
        VersionId: versionId,
        ResponseContentType: CONTENT_TYPE,
        ResponseCacheControl: 'no-store',
        ResponseContentDisposition: contentDisposition(fileName),
      });
      return getSignedUrl(signer, command, { expiresIn: DOWNLOAD_URL_SECONDS });
    },
  };
}
