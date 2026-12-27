/**
 * EASE inverses off the main thread (T125): a run fits thousands of commander models, each an n³ inverse, about half an
 * hour on one core. The main thread builds each Gram matrix (cheap) and hands it to a pool of workers that invert it in
 * place, the buffer transferred both ways, never copied.
 */
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { easeGram, easeModelOf, invertSpdInPlace, type EaseGram, type EaseModel, type EaseOptions } from '@mtg/core/scoring';

/** Cores left to the main thread (which keeps scoring decks) and the rest of the machine. */
const RESERVED_CORES = 4;
/** At least this many workers, even on a small machine. */
const MIN_WORKERS = 1;

// The worker runs the very function the tests cover, as its source: an eval'd worker needs no loader for TypeScript.
const WORKER_SOURCE = `
const { parentPort } = process.getBuiltinModule('node:worker_threads');
const invertSpdInPlace = ${invertSpdInPlace.toString()};
parentPort.on('message', ({ id, buffer, n }) => {
  invertSpdInPlace(new Float64Array(buffer), n);
  parentPort.postMessage({ id, buffer }, [buffer]);
});
`;

interface Job {
  buffer: ArrayBuffer;
  n: number;
  resolve: (inverse: Float64Array) => void;
  reject: (error: unknown) => void;
}

export class EasePool {
  private readonly idle: Worker[] = [];
  private readonly queue: (Job & { id: number })[] = [];
  private readonly running = new Map<number, Job>();
  private readonly workers: Worker[];
  private next = 0;
  private failure: Error | null = null;
  /** Time the workers spent inverting, summed over workers, for the report. */
  busyMs = 0;

  static recommendedSize(): number {
    return Math.max(MIN_WORKERS, os.availableParallelism() - RESERVED_CORES);
  }

  constructor(size = EasePool.recommendedSize()) {
    this.workers = Array.from({ length: size }, () => {
      const worker = new Worker(WORKER_SOURCE, { eval: true });
      worker.unref();
      worker.on('message', ({ id, buffer }: { id: number; buffer: ArrayBuffer }) => {
        if (this.failure) return;
        const job = this.running.get(id);
        this.running.delete(id);
        this.idle.push(worker);
        this.pump();
        job?.resolve(new Float64Array(buffer));
      });
      worker.on('error', (error) => this.fail(error));
      worker.on('exit', (code) => this.fail(new Error(`EASE worker stopped unexpectedly (exit ${code})`)));
      return worker;
    });
    this.idle.push(...this.workers);
  }

  get size(): number {
    return this.workers.length;
  }

  /** The inverse of an SPD matrix; the matrix's buffer moves to the worker, so `g` is unusable after the call. */
  invert(g: Float64Array, n: number): Promise<Float64Array> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const started = performance.now();
      this.queue.push({
        id: this.next++,
        buffer: g.buffer as ArrayBuffer,
        n,
        resolve: (inverse) => {
          this.busyMs += performance.now() - started;
          resolve(inverse);
        },
        reject,
      });
      this.pump();
    });
  }

  /** Fits an EASE model on these decks, or null without two cards of vocabulary. */
  async fit(decks: readonly (readonly number[])[], options: EaseOptions): Promise<EaseModel | null> {
    return this.fitGram(easeGram(decks, options));
  }

  /** The model of a Gram matrix the caller built, whose buffer moves to a worker; null without one. */
  async fitGram(gram: EaseGram | null): Promise<EaseModel | null> {
    if (!gram) return null;
    const inverse = await this.invert(gram.g, gram.n);
    return easeModelOf(gram, inverse);
  }

  private pump(): void {
    while (this.idle.length > 0 && this.queue.length > 0) {
      const worker = this.idle.pop()!;
      const job = this.queue.shift()!;
      this.running.set(job.id, job);
      worker.postMessage({ id: job.id, buffer: job.buffer, n: job.n }, [job.buffer]);
    }
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const job of this.running.values()) job.reject(error);
    for (const job of this.queue) job.reject(error);
    this.running.clear();
    this.queue.length = 0;
  }

  async close(): Promise<void> {
    this.fail(new Error('EASE worker pool closed'));
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
