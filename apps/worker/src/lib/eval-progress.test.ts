import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeHash, inputHashes, openProgress, PROGRESS_KEEP_DAYS, resumedNote, type ProgressInput } from './eval-progress';
import { claimFinalRead, finishFinalRead } from './final-reads';

let dir: string;
let logged: string[];
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'eval-progress-'));
  logged = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const COMMAND = ['eval:ranker', '--rebuild'];
const open = (over: Partial<ProgressInput> = {}) =>
  openProgress({ command: COMMAND, inputs: { code: 'a', '--from': 'b' }, dir, log: (line) => logged.push(line), ...over });
const progressFile = () => path.join(dir, readdirSync(dir)[0]!);
/** The parts a run has to work out, of `names`. */
const workedOut = (progress: ReturnType<typeof open>, names: readonly string[]) => {
  const worked: string[] = [];
  for (const name of names) expect(progress.unit(name, () => (worked.push(name), valueOf(name)))).toEqual(valueOf(name));
  return worked;
};
/** Values JSON would lose: a saved part comes back exactly. */
const valueOf = (name: string) => ({ name, gap: undefined, none: Number.NaN, third: 1 / 3, byArm: new Map([[name, new Set([2, 1])]]) });
const NAMES = ['a', 'b', 'c', 'd'];

describe('saved progress', () => {
  it('hands a second run the finished parts, exactly, and nothing once finished', () => {
    expect(workedOut(open(), NAMES.slice(0, 2))).toEqual(['a', 'b']);
    const again = open();
    expect(again.resumed?.units).toBe(2);
    expect(logged.at(-1)).toContain('2 finished parts reused');
    expect(NAMES.filter((name) => again.has(name))).toEqual(['a', 'b']);
    expect(resumedNote(again)).toContain('**Resumed:** 2 finished parts');
    expect(workedOut(again, NAMES)).toEqual(['c', 'd']);
    again.finish();
    expect(readdirSync(dir)).toEqual([]);
    const fresh = open();
    expect(resumedNote(fresh)).toBe('');
    expect(workedOut(fresh, NAMES)).toEqual(NAMES);
  });

  it('starts over when an input changed, and says which', () => {
    workedOut(open(), NAMES);
    expect(workedOut(open({ inputs: { code: 'edited', '--from': 'b' } }), NAMES)).toEqual(NAMES);
    expect(logged.join('\n')).toContain('starting over (changed since: code)');
    // An input the earlier run didn't have, or no longer has, is a change too.
    expect(workedOut(open({ inputs: { code: 'edited', '--from': 'b', '--row': 'c' } }), NAMES)).toEqual(NAMES);
    expect(logged.join('\n')).toContain('starting over (changed since: --row)');
  });

  it("never reads another command's parts", () => {
    workedOut(open(), NAMES);
    expect(workedOut(open({ command: [...COMMAND, '--live'] }), NAMES)).toEqual(NAMES);
    expect(workedOut(open(), NAMES)).toEqual([]);
  });

  it('keeps the earlier parts when a changed run is refused before it saves one', () => {
    workedOut(open(), NAMES);
    open({ inputs: { code: 'edited', '--from': 'b' } });
    expect(logged.join('\n')).toContain('starting over (changed since: code)');
    open({ startOver: true });
    expect(workedOut(open(), NAMES)).toEqual([]);
  });

  it('starts over when told to', () => {
    workedOut(open(), NAMES);
    expect(workedOut(open({ startOver: true }), NAMES)).toEqual(NAMES);
    expect(logged.join('\n')).toContain('starting over (--start-over)');
  });

  it('survives a file cut off at any byte: whole parts are kept, the cut one is worked out again', () => {
    workedOut(open(), NAMES);
    const whole = readFileSync(progressFile());
    const ends = [...whole].flatMap((byte, at) => (byte === 10 ? [at] : []));
    for (let size = 0; size <= whole.length; size += 7) {
      const file = progressFile();
      writeFileSync(file, whole);
      truncateSync(file, size);
      // A line whose content is all there counts, its line break or not.
      const kept = Math.max(0, ends.filter((end) => end <= size).length - 1);
      expect(workedOut(open(), NAMES)).toEqual(NAMES.slice(kept));
      // And the run after it reads every part, the ones written behind the cut included.
      expect(workedOut(open(), NAMES)).toEqual([]);
    }
  });

  it('ignores a damaged line and one of another run, and keeps the others', () => {
    workedOut(open(), NAMES);
    const file = progressFile();
    const lines = readFileSync(file, 'utf8').split('\n');
    const other = open({ command: ['other'] });
    other.unit('b', () => 'not this run');
    const foreign = readFileSync(
      path.join(
        dir,
        readdirSync(dir).find((name) => path.join(dir, name) !== file)!,
      ),
      'utf8',
    ).split('\n')[1]!;
    lines[2] = foreign;
    lines[3] = `${lines[3]!.slice(0, -5)}AAAAA`;
    writeFileSync(file, lines.join('\n'));
    expect(workedOut(open(), NAMES)).toEqual(['b', 'c']);
    expect(logged.join('\n')).toContain('2 damaged line(s)');
  });

  it('goes on without saving when it cannot write', () => {
    const progress = open();
    rmSync(dir, { recursive: true, force: true });
    expect(workedOut(progress, NAMES)).toEqual(NAMES);
    expect(logged.filter((line) => line.includes('no longer saved'))).toHaveLength(1);
  });

  it('drops progress nobody continued, and only that', () => {
    workedOut(open({ command: ['old'] }), NAMES);
    const day = 86_400;
    const old = Date.now() / 1000 - (PROGRESS_KEEP_DAYS + 1) * day;
    utimesSync(progressFile(), old, old);
    writeFileSync(path.join(dir, 'other.json'), '');
    utimesSync(path.join(dir, 'other.json'), old, old);
    open();
    expect(readdirSync(dir)).toEqual(['other.json']);
  });
});

describe('input files', () => {
  it('keeps the hash of each file, two of one name in different folders included', () => {
    const files = ['one', 'two'].map((folder) => {
      mkdirSync(path.join(dir, folder));
      writeFileSync(path.join(dir, folder, 'row.json'), folder);
      return ['--grade-rows', path.join(dir, folder, 'row.json')] as const;
    });
    const before = inputHashes([...files, ['--row', undefined]]);
    expect(Object.keys(before)).toHaveLength(2);
    for (const [, file] of files) {
      const was = inputHashes(files);
      appendFileSync(file, 'edited');
      expect(inputHashes(files)).not.toEqual(was);
    }
  });
});

describe('the evaluation code as an input', () => {
  it('changes with any source file, new, edited or renamed, and not with a test', () => {
    const src = path.join(dir, 'src');
    mkdirSync(path.join(src, 'jobs'), { recursive: true });
    const lock = path.join(dir, 'yarn.lock');
    writeFileSync(lock, 'one');
    writeFileSync(path.join(src, 'jobs', 'a.ts'), 'a');
    const seen = [codeHash([src, lock])];
    const changed = () => {
      const hash = codeHash([src, lock]);
      expect(seen).not.toContain(hash);
      seen.push(hash);
    };
    writeFileSync(path.join(src, 'jobs', 'a.test.ts'), 'test');
    expect(codeHash([src, lock])).toBe(seen[0]);
    appendFileSync(path.join(src, 'jobs', 'a.ts'), 'b');
    changed();
    writeFileSync(path.join(src, 'b.ts'), 'b');
    changed();
    writeFileSync(lock, 'two');
    changed();
  });

  it('reads the real sources', () => expect(codeHash()).toMatch(/^[0-9a-f]{64}$/));
});

describe("the final half's reads", () => {
  const claim = (run: string | null, again = false) =>
    claimFinalRead({ key: 'half', note: 'note', again, run }, path.join(dir, 'final-reads.json'));
  const finish = (run: string | null) => finishFinalRead(run, path.join(dir, 'final-reads.json'));
  const reads = () => JSON.parse(readFileSync(path.join(dir, 'final-reads.json'), 'utf8')) as { at: string; run?: string }[];

  it('lets a stopped run continue the read it recorded, once on the record', () => {
    expect(claim('one')).toBeNull();
    expect(claim('one')).toBeNull();
    expect(reads()).toHaveLength(1);
    finish('one');
    expect(reads()).toHaveLength(1);
    expect(reads()[0]).not.toHaveProperty('run');
    // Its report is written: the same command again is a second read.
    expect(() => claim('one')).toThrow('it is read once');
  });

  it('refuses a run with anything changed, stopped or not', () => {
    claim('one');
    expect(() => claim('two')).toThrow('it is read once');
    expect(() => claim(null)).toThrow('it is read once');
  });

  it('--again: a stopped second read continues as the second, naming the first', () => {
    claim('one');
    finish('one');
    const first = reads()[0]!.at;
    expect(claim('two', true)).toBe(first);
    expect(claim('two', true)).toBe(first);
    expect(reads()).toHaveLength(2);
  });

  it('refuses a stopped first read once another run has read the half since', () => {
    claim('one');
    claim('two', true);
    finish('two');
    expect(() => claim('one')).toThrow('it is read once');
  });
});
