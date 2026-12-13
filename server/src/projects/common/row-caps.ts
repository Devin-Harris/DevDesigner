import { ForbiddenException } from '@nestjs/common';

/**
 * Refuse a create that would take a parent past `max` children (security round 2,
 * DS-3). The caps match what a project file may import (PROJECT_FILE_LIMITS), so
 * whatever exports also imports. Counted outside the write: an abuse cap, not billing.
 */
export async function assertRowCap(count: number | Promise<number>, max: number, what: string): Promise<void> {
  if ((await count) >= max) {
    throw new ForbiddenException(`Limit reached: at most ${max.toLocaleString('en-US')} ${what}.`);
  }
}
