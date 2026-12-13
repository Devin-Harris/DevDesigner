import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Bounds export work (security round 2, DS-5): an export reads and base64-encodes
 * every media file in memory. Requests for the same project and level while one is
 * running share its result; at most `maxGlobal` distinct exports run at once, and
 * the rest get 503 to retry.
 */
export class ExportLimiter<T> {
  private readonly running = new Map<string, Promise<T>>();

  constructor(private readonly maxGlobal = 2) {}

  run(key: string, work: () => Promise<T>): Promise<T> {
    const shared = this.running.get(key);
    if (shared) return shared;
    if (this.running.size >= this.maxGlobal) {
      throw new ServiceUnavailableException('The server is busy with other exports. Try again in a moment.');
    }
    const p = work().finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }
}
