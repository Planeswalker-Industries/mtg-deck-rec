/** Just enough tar (ustar) for a backup's few flat files, so anybody can open one with the `tar` every system has. */

const BLOCK = 512;
const FIELDS = {
  name: [0, 100],
  mode: [100, 8],
  size: [124, 12],
  mtime: [136, 12],
  checksum: [148, 8],
  type: [156, 1],
  magic: [257, 8],
} as const;
const REGULAR_FILE = '0';

export interface TarFile {
  name: string;
  data: Uint8Array;
}

const checksumOf = (header: Buffer): number => {
  const [at, length] = FIELDS.checksum;
  return header.reduce((sum, byte, i) => sum + (i >= at && i < at + length ? 0x20 : byte), 0);
};
const padded = (size: number) => Math.ceil(size / BLOCK) * BLOCK;

export function packTar(files: readonly TarFile[], mtime: Date): Buffer {
  const parts: Buffer[] = [];
  for (const { name, data } of files) {
    if (Buffer.byteLength(name) >= FIELDS.name[1]) throw new Error(`tar: ${name} is too long a name`);
    const header = Buffer.alloc(BLOCK);
    const octal = (field: keyof typeof FIELDS, value: number) =>
      header.write(`${value.toString(8).padStart(FIELDS[field][1] - 1, '0')}\0`, FIELDS[field][0], 'ascii');
    header.write(name, 0, 'utf8');
    octal('mode', 0o600);
    octal('size', data.length);
    octal('mtime', Math.floor(mtime.getTime() / 1000));
    header.write(REGULAR_FILE, FIELDS.type[0], 'ascii');
    header.write('ustar\x0000', FIELDS.magic[0], 'ascii');
    header.write(`${checksumOf(header).toString(8).padStart(6, '0')}\0 `, FIELDS.checksum[0], 'ascii');
    parts.push(header, Buffer.from(data), Buffer.alloc(padded(data.length) - data.length));
  }
  // Two empty blocks end an archive: one cut short hasn't got them.
  return Buffer.concat([...parts, Buffer.alloc(BLOCK * 2)]);
}

export function unpackTar(archive: Uint8Array): TarFile[] {
  const buffer = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const files: TarFile[] = [];
  for (let at = 0; ;) {
    const header = buffer.subarray(at, at + BLOCK);
    if (header.length < BLOCK) throw new Error('tar: the archive ends early');
    if (header.every((byte) => byte === 0)) return files;
    const text = (field: keyof typeof FIELDS) =>
      header
        .subarray(FIELDS[field][0], FIELDS[field][0] + FIELDS[field][1])
        .toString('utf8')
        .replace(/\0.*$/s, '')
        .trim();
    if (parseInt(text('checksum'), 8) !== checksumOf(header)) throw new Error('tar: a header is damaged');
    const size = parseInt(text('size'), 8);
    const data = buffer.subarray(at + BLOCK, at + BLOCK + size);
    if (data.length < size) throw new Error('tar: the archive ends early');
    files.push({ name: text('name'), data });
    at += BLOCK + padded(size);
  }
}
