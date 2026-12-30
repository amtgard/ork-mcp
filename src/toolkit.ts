import type { CallToolResult } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Catalog } from './catalog.ts';
import { type Call, CallError, NO_ANSWER, type OrkClient, type ParamValue } from './client.ts';
import type { Config } from './config.ts';

export const READ = { readOnlyHint: true, openWorldHint: true };
export const WRITE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

export const id = (what: string) => z.number().int().positive().describe(`${what} id`);
export const day = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${what}, YYYY-MM-DD`);
export const skipRowsInput = () =>
  z.number().int().min(0).optional().describe('Rows to leave out, when an earlier answer was cut and named this number');

/** What a tool needs to do its work. */
export interface Toolkit {
  catalog: Catalog;
  client: OrkClient;
  config: Config;
}

export type Row = Record<string, any>;

/** The `data` of an answer. */
export async function fetchData<T = Row>({ catalog, client }: Toolkit, operationId: string, call: Call = {}): Promise<T> {
  return ((await client.call(catalog.get(operationId), call)).body as { data: T }).data;
}

export async function answer(run: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: await run() }] };
  } catch (error) {
    if (!(error instanceof CallError)) throw error;
    return refuse(error.message);
  }
}

/** For a tool with a screen: the text is for the model, the data for the screen. */
export async function answerWith(run: () => Promise<{ text: string; data: Row }>): Promise<CallToolResult> {
  let data: Row | undefined;
  const result = await answer(async () => {
    const made = await run();
    data = made.data;
    return made.text;
  });
  return data ? { ...result, structuredContent: data } : result;
}

/** Headed lists, fetched side by side. One that is refused says so in its place, and the rest still arrive. */
export async function sections(parts: Record<string, () => Promise<string[]>>): Promise<string> {
  const texts = await Promise.all(
    Object.entries(parts).map(async ([title, run]) => {
      try {
        const lines = await run();
        return lines.length ? `${title}:\n${lines.map((line) => `- ${line}`).join('\n')}` : `${title}: none`;
      } catch (error) {
        if (!(error instanceof CallError)) throw error;
        return { failed: `${title}: not available. ${error.message}`, error };
      }
    }),
  );
  const refused = texts.filter((t) => typeof t !== 'string');
  if (refused.length === texts.length) throw refused[0]!.error;
  return texts.map((t) => (typeof t === 'string' ? t : t.failed)).join('\n\n');
}

/** Where to do what no tool here does: the general tool, or the website for players of a hosted server, who lack it. */
export const otherwise = ({ config }: Toolkit, operation: string) => (config.hosted ? 'do it on the ORK website' : `use ork_write with ${operation}`);

export function refuse(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export function defined(params: Record<string, ParamValue | undefined>): Record<string, ParamValue> {
  return Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)) as Record<string, ParamValue>;
}

/** Text without case, accents and punctuation, so that "Æthé-ris" and "aethe ris" are the same. */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}|['’`]/gu, '')
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/ø/g, 'o')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The entries whose name is `wanted`, whatever its case, accents, spaces and hyphens. */
export function named<T extends { name: string }>(list: T[], wanted: string): T[] {
  const key = fold(wanted).replaceAll(' ', '');
  return list.filter((item) => fold(item.name).replaceAll(' ', '') === key);
}

/**
 * Runs the steps of a change that takes several calls. A refused step is noted and the rest go on, except after a
 * refusal that every later step would meet too, or an answer that never came.
 */
export class Steps {
  readonly failures: string[] = [];
  #stopped = false;

  async run<T>(what: string, step: () => Promise<T>): Promise<T | undefined> {
    if (this.#stopped) {
      this.failures.push(`${what}: not tried`);
      return undefined;
    }
    try {
      return await step();
    } catch (error) {
      if (!(error instanceof CallError)) throw error;
      this.failures.push(`${what}: ${error.message.replaceAll('\n', ' ')}`);
      this.#stopped = [NO_ANSWER, 401, 403, 429].includes(error.status) || error.status >= 500;
      return undefined;
    }
  }
}
