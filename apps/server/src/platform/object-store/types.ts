/** 分割送信で送り終えた part */
export interface UploadedPart {
  readonly partNumber: number;
  readonly etag: string;
  readonly size: number;
}

export interface SignPartInput {
  readonly uploadId: string;
  readonly partNumber: number;
  /** この大きさの body だけを受け付ける */
  readonly size: number;
}

export interface SignDownloadInput {
  readonly versionId: string;
  readonly fileName: string;
}

/**
 * object の保存先。key を受け取る低い層で、機能と storage は TenantObjects を使う。
 * S3 版と、テスト用の memory 版がある
 */
export interface ObjectStore {
  /** ブラウザーが送信する URL の origin。CSP の connect-src に使う */
  readonly uploadOrigin: string;
  createUpload(key: string): Promise<string>;
  /** 分割送信がなければ undefined */
  listParts(
    key: string,
    uploadId: string,
    signal?: AbortSignal,
  ): Promise<UploadedPart[] | undefined>;
  /** 完成できなければ false(分割送信がない、同じ key がある、part が合わない) */
  completeUpload(
    key: string,
    uploadId: string,
    parts: readonly UploadedPart[],
    signal?: AbortSignal,
  ): Promise<boolean>;
  /** 分割送信がなくても成功にする */
  abortUpload(key: string, uploadId: string, signal?: AbortSignal): Promise<void>;
  head(key: string, signal?: AbortSignal): Promise<{ size: number; versionId: string } | undefined>;
  deleteObject(key: string, signal?: AbortSignal): Promise<void>;
  signPart(input: SignPartInput & { readonly key: string }): Promise<string>;
  signDownload(input: SignDownloadInput & { readonly key: string }): Promise<string>;
}
