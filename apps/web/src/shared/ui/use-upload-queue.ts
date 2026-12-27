import { fileErrorMessages } from '@groupware-lab/contract/common/file';
import { useEffect, useRef, useState } from 'react';
import { ApiError, describeError } from '../api/error.ts';
import { discardUpload } from '../upload/api.ts';
import { PartUploadError } from '../upload/put-part.ts';
import type { UploadFile } from '../upload/uploader.ts';

export interface UploadFailure {
  message: string;
  requestId: string | null;
}

export interface UploadItem {
  key: number;
  file: File;
  status: 'waiting' | 'uploading' | 'done' | 'failed';
  sent: number;
  fileId: string | null;
  failure: UploadFailure | null;
}

const parallelFiles = 2;

function describeFailure(error: unknown): UploadFailure {
  if (error instanceof ApiError && error.status === 413) {
    return {
      message: 'ファイルが大きすぎるか、保存できる容量の上限に達しています',
      requestId: error.requestId,
    };
  }
  if (error instanceof PartUploadError) {
    return {
      message: '送信できませんでした。接続を確認して、もう一度お試しください',
      requestId: null,
    };
  }
  return describeError(error, fileErrorMessages);
}

/** 選んだファイルを、順に送信する。外れるときは送信中のものを中止する */
export function useUploadQueue({
  upload,
  onDone,
  onFailed,
}: {
  upload: UploadFile;
  onDone: (fileId: string, item: UploadItem, items: readonly UploadItem[]) => void;
  onFailed: (item: UploadItem) => void;
}) {
  const [items, setItems] = useState<readonly UploadItem[]>([]);
  // 非同期の処理から、描画を待たずに最新の状態を読む
  const list = useRef<readonly UploadItem[]>([]);
  const running = useRef(new Map<number, AbortController>());
  const nextKey = useRef(0);
  const latest = useRef({ upload, onDone, onFailed });
  useEffect(() => {
    latest.current = { upload, onDone, onFailed };
  });
  useEffect(() => {
    const controllers = running.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, []);

  const commit = (change: (current: readonly UploadItem[]) => readonly UploadItem[]) => {
    list.current = change(list.current);
    setItems(list.current);
  };
  const patch = (key: number, values: Partial<UploadItem>) => {
    commit((current) => current.map((item) => (item.key === key ? { ...item, ...values } : item)));
  };

  const send = async (item: UploadItem, controller: AbortController) => {
    const { signal } = controller;
    try {
      const summary = await latest.current.upload(item.file, {
        signal,
        onProgress: (sent) => {
          if (!signal.aborted) patch(item.key, { sent });
        },
      });
      if (signal.aborted) {
        discardUpload(summary.id);
        return;
      }
      patch(item.key, { status: 'done', fileId: summary.id, sent: item.file.size });
      latest.current.onDone(summary.id, item, list.current);
    } catch (error) {
      if (signal.aborted) return;
      patch(item.key, { status: 'failed', failure: describeFailure(error) });
      latest.current.onFailed(item);
    }
    running.current.delete(item.key);
    pump();
  };

  const pump = () => {
    while (running.current.size < parallelFiles) {
      const item = list.current.find(({ status }) => status === 'waiting');
      if (!item) return;
      const controller = new AbortController();
      running.current.set(item.key, controller);
      patch(item.key, { status: 'uploading' });
      void send(item, controller);
    }
  };

  const abort = (key: number) => {
    running.current.get(key)?.abort();
    running.current.delete(key);
  };

  const waiting = { status: 'waiting', sent: 0, fileId: null, failure: null } as const;

  return {
    items,
    add: (files: readonly File[]) => {
      const added = files.map((file) => ({ key: (nextKey.current += 1), file, ...waiting }));
      commit((current) => [...current, ...added]);
      pump();
    },
    retry: (key: number) => {
      patch(key, waiting);
      pump();
    },
    /** 画面の描画より後に完了していることがあるので、最新の状態を返す */
    remove: (key: number) => {
      const removed = list.current.find((item) => item.key === key);
      abort(key);
      commit((current) => current.filter((item) => item.key !== key));
      pump();
      return removed;
    },
    /** すべて中止して空にし、それまでの一覧を返す */
    clear: () => {
      const cleared = list.current;
      for (const key of [...running.current.keys()]) abort(key);
      commit(() => []);
      return cleared;
    },
  };
}
