import { describe, expect, it } from 'vitest';
import { tarFiles } from './tar';

const entry = (name: string, body: string, type = '0') => {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(Buffer.byteLength(body).toString(8).padStart(11, '0'), 124);
  header.write(type, 156);
  header.write('ustar', 257);
  return Buffer.concat([header, Buffer.from(body), Buffer.alloc((512 - (Buffer.byteLength(body) % 512)) % 512)]);
};
async function* inPieces(bytes: Buffer, size: number) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
const read = async (bytes: Buffer, size = 700) => {
  const out: [string, string][] = [];
  for await (const file of tarFiles(inPieces(bytes, size))) out.push([file.name, file.body.toString('utf8')]);
  return out;
};
const END = Buffer.alloc(1024);

describe('tarFiles', () => {
  it('reads each file whole, however the stream is cut', async () => {
    const long = 'x'.repeat(1500);
    const archive = Buffer.concat([entry('AllDeckFiles', '', '5'), entry('a.json', '{"a":1}'), entry('b.json', long), END]);
    for (const size of [1, 511, 512, 4096]) {
      expect(await read(archive, size)).toEqual([
        ['a.json', '{"a":1}'],
        ['b.json', long],
      ]);
    }
  });
  it('takes long names from the entry ahead of the file', async () => {
    const name = `${'deep/'.repeat(30)}deck.json`;
    const pax = (() => {
      const rest = ` path=${name}\n`;
      const length = rest.length + String(rest.length + 3).length;
      return `${length}${rest}`;
    })();
    expect(await read(Buffer.concat([entry('././@LongLink', `${name}\0`, 'L'), entry('cut', '1'), END]))).toEqual([[name, '1']]);
    expect(await read(Buffer.concat([entry('pax', pax, 'x'), entry('cut', '1'), entry('next', '2'), END]))).toEqual([
      [name, '1'],
      ['next', '2'],
    ]);
  });
  it('throws on an archive that ends inside a file', async () => {
    const archive = entry('a.json', 'y'.repeat(2000));
    await expect(read(archive.subarray(0, 1200))).rejects.toThrow('ends early');
  });
});
