import { CallError } from './client.ts';
import type { Config } from './config.ts';

const DAY_MS = 86_400_000;

/**
 * Today for the user. A local server runs where they are. A hosted one does not, so it goes by the sun at the place
 * meant: fifteen degrees of longitude to the hour. That can be an hour or two off the clock there, which matters only
 * around midnight.
 */
export function today(config: Config, longitude?: number | null, now = new Date()): string {
  if (!config.hosted) {
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  }
  if (typeof longitude !== 'number') throw new CallError('Which day? Give the date: this server cannot tell what day it is there.');
  return new Date(now.getTime() + (longitude / 15) * 3_600_000).toISOString().slice(0, 10);
}

/** `days` after an ISO date, or before it. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
