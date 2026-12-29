import { createHash } from 'node:crypto';

/**
 * Backblaze B2 over its native API: what a backup needs and no more. The worker's key may only add files (`writeFiles`,
 * `listBuckets`), so nothing here can read or delete a backup with it. A restore uses another key, made for the occasion,
 * that may list and read.
 */

const API_URL = 'https://api.backblazeb2.com';
const REQUEST_TIMEOUT_MS = 120_000;
/** B2 hands out upload addresses that may be busy: its documentation says to ask for another one and try again. */
const UPLOAD_ATTEMPTS = 5;
const RETRY_DELAY_MS = 2_000;
const LIST_PAGE = 1_000;

export interface B2Settings {
  keyId: string;
  key: string;
  bucket: string;
  /** Another server, for the tests. */
  apiUrl?: string;
  retryDelayMs?: number;
}

/** One stored version of a file. B2 keeps every version: a name uploaded again, or hidden, leaves the earlier ones. */
export interface FileVersion {
  fileId: string;
  name: string;
  uploadedAt: Date;
  bytes: number;
  /** `upload` holds data; `hide` only makes the name look gone. */
  action: 'upload' | 'hide';
}

interface Session {
  apiUrl: string;
  downloadUrl: string;
  token: string;
  bucketId: string;
}

const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest('hex');

async function answer<T>(what: string, response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
  throw new Error(`B2 ${what}: HTTP ${response.status} ${body.code ?? ''} ${body.message ?? ''}`.trim());
}

export function b2(settings: B2Settings) {
  let opened: Promise<Session> | null = null;

  async function open(): Promise<Session> {
    const auth = await answer<{
      accountId: string;
      authorizationToken: string;
      apiInfo: { storageApi: { apiUrl: string; downloadUrl: string } };
    }>(
      'sign-in',
      await fetch(`${settings.apiUrl ?? API_URL}/b2api/v3/b2_authorize_account`, {
        headers: { authorization: `Basic ${Buffer.from(`${settings.keyId}:${settings.key}`).toString('base64')}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
    const { apiUrl, downloadUrl } = auth.apiInfo.storageApi;
    const session = { apiUrl, downloadUrl, token: auth.authorizationToken, bucketId: '' };
    const { buckets } = await call<{ buckets: { bucketId: string }[] }>(session, 'b2_list_buckets', {
      accountId: auth.accountId,
      bucketName: settings.bucket,
    });
    if (!buckets[0]) throw new Error(`B2: no bucket ${settings.bucket} for this key`);
    return { ...session, bucketId: buckets[0].bucketId };
  }
  const session = () => (opened ??= open());

  async function call<T>(at: Pick<Session, 'apiUrl' | 'token'>, operation: string, body: object): Promise<T> {
    return answer<T>(
      operation,
      await fetch(`${at.apiUrl}/b2api/v3/${operation}`, {
        method: 'POST',
        headers: { authorization: at.token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  }

  return {
    /** Stores a file. B2 refuses it unless what arrived has the hash that was sent, and its answer is checked too. */
    async upload(name: string, data: Uint8Array): Promise<{ fileId: string }> {
      const hash = sha1(data);
      let last: unknown = null;
      for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
        try {
          const at = await session();
          const target = await call<{ uploadUrl: string; authorizationToken: string }>(at, 'b2_get_upload_url', { bucketId: at.bucketId });
          const stored = await answer<{ fileId: string; contentSha1: string; contentLength: number }>(
            'upload',
            await fetch(target.uploadUrl, {
              method: 'POST',
              headers: {
                authorization: target.authorizationToken,
                'x-bz-file-name': encodeURIComponent(name).replaceAll('%2F', '/'),
                'content-type': 'application/octet-stream',
                'x-bz-content-sha1': hash,
              },
              body: Buffer.from(data),
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            }),
          );
          if (stored.contentSha1 !== hash || stored.contentLength !== data.length)
            throw new Error(`B2 stored ${name} differently from what was sent`);
          return { fileId: stored.fileId };
        } catch (err) {
          last = err;
          // A session lasts a day, less than the worker does.
          opened = null;
          if (attempt < UPLOAD_ATTEMPTS)
            await new Promise((resolve) => setTimeout(resolve, (settings.retryDelayMs ?? RETRY_DELAY_MS) * attempt));
        }
      }
      throw last;
    },

    /** Every version under a prefix, hidden and superseded ones included, newest first. */
    async versions(prefix: string): Promise<FileVersion[]> {
      const at = await session();
      const found: FileVersion[] = [];
      let next: { startFileName?: string; startFileId?: string } | null = {};
      while (next) {
        const page: {
          files: { fileId: string; fileName: string; uploadTimestamp: number; contentLength: number; action: string }[];
          nextFileName: string | null;
          nextFileId: string | null;
        } = await call(at, 'b2_list_file_versions', { bucketId: at.bucketId, prefix, maxFileCount: LIST_PAGE, ...next });
        for (const file of page.files)
          if (file.action === 'upload' || file.action === 'hide')
            found.push({
              fileId: file.fileId,
              name: file.fileName,
              uploadedAt: new Date(file.uploadTimestamp),
              bytes: file.contentLength,
              action: file.action,
            });
        next = page.nextFileName
          ? { startFileName: page.nextFileName, ...(page.nextFileId ? { startFileId: page.nextFileId } : {}) }
          : null;
      }
      return found.sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime());
    },

    /** One version by its id, whatever has happened to its name since. */
    async download(fileId: string): Promise<Uint8Array> {
      const at = await session();
      const response = await fetch(`${at.downloadUrl}/b2api/v3/b2_download_file_by_id?fileId=${encodeURIComponent(fileId)}`, {
        headers: { authorization: at.token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) await answer('download', response);
      const data = new Uint8Array(await response.arrayBuffer());
      const expected = response.headers.get('x-bz-content-sha1');
      if (expected && /^[0-9a-f]{40}$/.test(expected) && expected !== sha1(data)) throw new Error(`B2: ${fileId} arrived damaged`);
      return data;
    },
  };
}

export type B2 = ReturnType<typeof b2>;
