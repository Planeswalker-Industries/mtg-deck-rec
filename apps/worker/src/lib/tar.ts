/** One file of a tar archive. */
export interface TarFile {
  name: string;
  body: Buffer;
}

const BLOCK = 512;
const text = (block: Buffer, start: number, length: number) => {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.toString('utf8', 0, end === -1 ? length : end);
};
/** Long names travel as the body of an entry of their own, ahead of the file they name: GNU's 'L', or pax's `path`. */
const paxPath = (body: Buffer) => /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1];

/**
 * The files of an unpacked tar stream, one at a time, so an archive bigger than memory can be read. Folders and links
 * are passed over. An archive that ends inside a file throws: half a download must not read as a short list.
 */
export async function* tarFiles(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<TarFile> {
  const source = chunks[Symbol.asyncIterator]();
  let held: Buffer[] = [];
  let size = 0;
  /** The next `n` bytes; null at a clean end of the stream. */
  const take = async (n: number): Promise<Buffer | null> => {
    while (size < n) {
      const { done, value } = await source.next();
      if (done) {
        if (size === 0) return null;
        throw new Error(`The tar archive ends early: ${size} of ${n} bytes.`);
      }
      held.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      size += value.byteLength;
    }
    const all = held.length === 1 ? held[0]! : Buffer.concat(held);
    held = all.length > n ? [all.subarray(n)] : [];
    size = all.length - n;
    return all.subarray(0, n);
  };

  let longName: string | undefined;
  for (;;) {
    const header = await take(BLOCK);
    // Two empty blocks close an archive; the first is enough to stop at.
    if (header === null || header.every((byte) => byte === 0)) return;
    const length = Number.parseInt(text(header, 124, 12).trim() || '0', 8);
    if (!Number.isInteger(length) || length < 0) throw new Error('The tar archive has a header without a size.');
    const padded = Math.ceil(length / BLOCK) * BLOCK;
    const data = padded === 0 ? Buffer.alloc(0) : await take(padded);
    if (data === null) throw new Error('The tar archive ends early: a file has no body.');
    const body = data.subarray(0, length);
    const type = String.fromCharCode(header[156]!);
    if (type === 'L') longName = text(body, 0, body.length);
    else if (type === 'x') longName = paxPath(body) ?? longName;
    else if (type === '0' || type === '\0') {
      const prefix = text(header, 257, 5) === 'ustar' ? text(header, 345, 155) : '';
      const short = text(header, 0, 100);
      yield { name: longName ?? (prefix ? `${prefix}/${short}` : short), body };
      longName = undefined;
    } else longName = undefined;
  }
}
