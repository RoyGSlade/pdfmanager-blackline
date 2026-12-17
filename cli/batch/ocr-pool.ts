/**
 * Reads pages in several threads. Each thread prepares and reads one page at a time with its own OCR readers; results are
 * the same as the single-thread path (same functions, same settings), only sooner. A page over its time budget is given
 * up: its thread is stopped (readers included) and a new one starts when needed.
 */
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { EnhancedOcrOptions, EnhancedOcrResult } from '../../src/engine/imaging/ocr';
import { BudgetExceeded } from './common';

const entry = fileURLToPath(new URL('./ocr-thread.mjs', import.meta.url));

interface Job { page: number; options: EnhancedOcrOptions; resolve(r: EnhancedOcrResult): void; reject(e: Error): void; id: number }
interface Slot { worker?: Worker; busy?: Job }

export class OcrPagePool {
  private readonly slots: Slot[];
  private readonly queue: Job[] = [];
  private nextId = 1;
  private closed = false;

  constructor(private readonly bytes: Uint8Array, threads: number, private readonly tessWorkers: number, private readonly seconds: number) {
    this.slots = Array.from({ length: threads }, () => ({}));
  }

  /** Options with a function inside (a custom column finder) cannot be sent to a thread. */
  static canRun(options: EnhancedOcrOptions): boolean {
    return options.columns === undefined || options.columns === false;
  }

  page(page: number, options: EnhancedOcrOptions): Promise<EnhancedOcrResult> {
    return new Promise((resolve, reject) => {
      this.queue.push({ page, options, resolve, reject, id: this.nextId++ });
      this.pump();
    });
  }

  private pump(): void {
    if (this.closed) return;
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const job = this.queue.shift();
      if (!job) return;
      this.start(slot, job);
    }
  }

  private start(slot: Slot, job: Job): void {
    slot.busy = job;
    const worker = (slot.worker ??= this.spawn(slot));
    let timer: NodeJS.Timeout | undefined;
    const finish = () => { if (timer) clearTimeout(timer); slot.busy = undefined; this.pump(); };
    const onMessage = (m: { id: number; result?: EnhancedOcrResult; error?: string }) => {
      if (m.id !== job.id) return;
      worker.off('message', onMessage);
      worker.off('error', onError);
      finish();
      if (m.error !== undefined) job.reject(new Error(m.error)); else job.resolve(m.result!);
    };
    const onError = (e: Error) => {
      worker.off('message', onMessage);
      slot.worker = undefined;
      finish();
      job.reject(e);
    };
    worker.on('message', onMessage);
    worker.once('error', onError);
    if (this.seconds > 0) {
      timer = setTimeout(() => {
        worker.off('message', onMessage);
        worker.off('error', onError);
        slot.worker = undefined;
        void worker.terminate();
        finish();
        job.reject(new BudgetExceeded(this.seconds));
      }, this.seconds * 1000);
    }
    worker.postMessage({ id: job.id, page: job.page, options: job.options });
  }

  private spawn(slot: Slot): Worker {
    const w = new Worker(entry, { workerData: { bytes: this.bytes, tessWorkers: this.tessWorkers } });
    w.once('exit', () => { if (slot.worker === w) slot.worker = undefined; });
    return w;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue.splice(0)) job.reject(new Error('closed'));
    await Promise.all(this.slots.map(async s => { const w = s.worker; s.worker = undefined; if (w) await Promise.race([w.terminate(), new Promise(r => setTimeout(r, 10_000))]); }));
  }
}
