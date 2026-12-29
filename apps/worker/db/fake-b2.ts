import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Enough of Backblaze B2 to back up to and restore from: versions that stay when a name is hidden or uploaded again, a key
 * that may only write, uploads refused when the hash is wrong, and a lock nothing gets past.
 */
/** Versions a listing gives at a time: few, so that every test reads more than one page. */
const PAGE = 2;
interface Version {
  fileId: string;
  fileName: string;
  uploadTimestamp: number;
  contentLength: number;
  action: 'upload' | 'hide';
  data: Buffer;
}

export async function fakeB2() {
  const versions: Version[] = [];
  /** What the next uploads do instead of working. */
  const trouble: ('busy' | 'garbled')[] = [];
  /** The bucket as deploy/RECOVERY.md sets it up; a test may spoil it. */
  const bucket = {
    bucketId: 'bucket',
    fileLockConfiguration: {
      value: { isFileLockEnabled: true, defaultRetention: { mode: 'compliance', period: { duration: 30, unit: 'days' } } },
    },
    lifecycleRules: [
      { fileNamePrefix: 'nightly/', daysFromUploadingToHiding: 34, daysFromHidingToDeleting: 1 },
      { fileNamePrefix: 'deletions/', daysFromUploadingToHiding: 39, daysFromHidingToDeleting: 1 },
    ],
  };
  let clock = Date.now();
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url ?? '/', base());
      const operation = url.pathname.split('/').at(-1);
      const send = (status: number, value: object) =>
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      const mayRead = request.headers.authorization === 'reader';
      if (operation === 'b2_authorize_account') {
        const [keyId] = Buffer.from((request.headers.authorization ?? '').replace('Basic ', ''), 'base64')
          .toString()
          .split(':');
        const capabilities = {
          writer: ['listBuckets', 'readBucketRetentions', 'writeFiles'],
          reader: ['listBuckets', 'listFiles', 'readFiles'],
        }[keyId ?? ''] ?? ['deleteFiles', 'writeFiles'];
        return send(200, {
          accountId: 'a',
          authorizationToken: keyId,
          apiInfo: { storageApi: { apiUrl: base(), downloadUrl: base(), capabilities } },
        });
      }
      if (operation === 'b2_list_buckets') return send(200, { buckets: [bucket] });
      if (operation === 'b2_get_upload_url') return send(200, { uploadUrl: `${base()}/put`, authorizationToken: 'put' });
      if (operation === 'put') {
        const problem = trouble.shift();
        if (problem === 'busy') return send(503, { code: 'service_unavailable', message: 'no tomes available' });
        const data = problem === 'garbled' ? Buffer.from('something else') : body;
        const hash = createHash('sha1').update(data).digest('hex');
        if (hash !== request.headers['x-bz-content-sha1'])
          return send(400, { code: 'bad_request', message: 'Sha1 did not match data received' });
        const fileName = decodeURIComponent(String(request.headers['x-bz-file-name']));
        const version: Version = {
          fileId: randomUUID(),
          fileName,
          uploadTimestamp: clock++,
          contentLength: data.length,
          action: 'upload',
          data,
        };
        versions.push(version);
        return send(200, { ...version, data: undefined, contentSha1: hash });
      }
      if (!mayRead) return send(401, { code: 'unauthorized', message: `this key may not ${operation}` });
      if (operation === 'b2_list_file_versions') {
        const { prefix, startFileId } = JSON.parse(body.toString()) as { prefix: string; startFileId?: string };
        const all = versions.filter((v) => v.fileName.startsWith(prefix)).map((v) => ({ ...v, data: undefined }));
        const at = startFileId ? all.findIndex((v) => v.fileId === startFileId) : 0;
        const next = all[at + PAGE];
        return send(200, { files: all.slice(at, at + PAGE), nextFileName: next?.fileName ?? null, nextFileId: next?.fileId ?? null });
      }
      if (operation === 'b2_download_file_by_id') {
        const version = versions.find((v) => v.fileId === url.searchParams.get('fileId'));
        if (!version) return send(404, { code: 'not_found', message: 'no such file' });
        return response.writeHead(200, { 'x-bz-content-sha1': createHash('sha1').update(version.data).digest('hex') }).end(version.data);
      }
      return send(400, { code: 'bad_request', message: operation });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    versions,
    trouble,
    bucket,
    settings: (keyId: 'writer' | 'reader' | 'master') => ({ keyId, key: 'k', bucket: 'b', apiUrl: base(), retryDelayMs: 1 }),
    /** What somebody with the worker's key could do to a file: hide its name, or upload it again. */
    hide: (fileName: string) =>
      versions.push({ fileId: randomUUID(), fileName, uploadTimestamp: clock++, contentLength: 0, action: 'hide', data: Buffer.alloc(0) }),
    replace: (fileName: string, data: Buffer) =>
      versions.push({ fileId: randomUUID(), fileName, uploadTimestamp: clock++, contentLength: data.length, action: 'upload', data }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
