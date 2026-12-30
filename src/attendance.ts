import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { CallError } from './client.ts';
import { today } from './dates.ts';
import type { Identity } from './identity.ts';
import { type Player, regulars, resolvePlayer } from './players.ts';
import { answer, answerWith, day, fetchData, id, named, READ, type Row, Steps, type Toolkit, WRITE } from './toolkit.ts';
import { opens } from './views.ts';

interface Entry {
  said: string;
  player?: Player;
  classId?: number;
  className: string;
  credits: number;
  problem?: string;
}

interface Class {
  class_id: number;
  name: string;
}

const MAX_REGULARS = 400;

export function registerAttendance(server: McpServer, kit: Toolkit, identity: Identity): void {
  registerSheet(server, kit, identity);
  if (!kit.config.writes) return;

  server.registerTool(
    'ork_sign_in',
    {
      title: 'Take attendance',
      description:
        'Sign players in at a park day or an event, several at once, by persona and class: "sign in Andy as Barbarian and Tobi as Warrior". Pass the names as heard. Nothing is recorded until every name and class is certain; otherwise the answer lists who each name may be. Read that list to the user, then call again with the player_id of those they confirm. A player already signed in that day is skipped. The answer opens the sign-in sheet, where the user can correct it.',
      inputSchema: z.object({
        park_id: id('Park').optional().describe('The park whose day it is. If left out, the park the user is an officer of; tell them which one was used. For an event, give event_id and occurrence_id instead'),
        event_id: id('Event').optional(),
        occurrence_id: id('Event occurrence').optional(),
        date: day('The day').optional().describe('YYYY-MM-DD. Today if left out'),
        credits: z.number().positive().max(99.99).default(1).describe('Credits for each player; an ordinary day is 1'),
        sign_ins: z
          .array(
            z.object({
              player: z.string().min(1).max(100).describe('Persona, as heard'),
              player_id: id('Player').optional().describe('Only once the user has confirmed who is meant'),
              class: z.string().min(1).describe('Class played, such as Warrior or Color'),
              credits: z.number().positive().max(99.99).optional().describe('Only if this player earns a different amount'),
            }),
          )
          .min(1)
          .max(100),
        allow_second: z.boolean().default(false).describe('Also record players who already have a sign-in that day'),
      }),
      annotations: WRITE,
      _meta: opens('sheet'),
    },
    (input) =>
      answerWith(async () => {
        const where = await venue(kit, input, () => identity.workplace());
        const { place, date, hostPark, target } = where;
        const [classes, known, present] = await Promise.all([
          fetchData<Class[]>(kit, 'listAttendanceClasses'),
          hostPark ? regulars(kit, hostPark) : [],
          signIns(kit, where),
        ]);
        const data = { ...target, date };

        const entries: Entry[] = [];
        for (const item of input.sign_ins) {
          const [found, ...others] = named(classes, item.class);
          const entry: Entry = {
            said: item.player,
            className: found?.name ?? item.class,
            classId: others.length ? undefined : found?.class_id,
            credits: item.credits ?? input.credits,
          };
          Object.assign(entry, await resolvePlayer(kit, item, known, hostPark));
          entries.push(entry);
        }

        const twice = entries.filter((e) => e.player && entries.some((o) => o !== e && o.player?.player_id === e.player!.player_id));
        for (const entry of twice) entry.problem = `${entry.player!.persona} is named more than once`;
        if (entries.some((entry) => entry.problem || !entry.classId)) {
          return { text: unsettled(`${place} on ${date}`, entries, classes.map((c) => c.name)), data };
        }

        const steps = new Steps();
        const done: string[] = [];
        const skipped: string[] = [];
        for (const { player, classId, className, credits } of entries) {
          const who = `${player!.persona} (player_id ${player!.player_id})`;
          const before = present.find((row) => row.player_id === player!.player_id && row.date === date);
          if (before && !input.allow_second) {
            skipped.push(`${who}: already signed in as ${before.class_name}, ${creditText(before.credits)}, attendance_id ${before.attendance_id}`);
            continue;
          }
          const row = await steps.run(who, () =>
            fetchData(kit, 'createAttendance', {
              body: { ...('park_id' in target ? target : { occurrence_id: target.occurrence_id }), player_id: player!.player_id, class_id: classId, credits, date },
            }),
          );
          if (row) done.push(`${who}: ${className}, ${creditText(credits)}, attendance_id ${row.attendance_id}`);
        }
        const text = [
          section(`Signed in at ${place} on ${date}`, done),
          section('Skipped', skipped),
          section('Not signed in', steps.failures),
          steps.failures.length ? 'It is safe to repeat the call: whoever is already signed in is skipped.' : '',
        ].filter(Boolean);
        if (!done.length && !skipped.length) throw new CallError(text.join('\n\n'));
        return { text: text.join('\n\n'), data };
      }),
  );

  server.registerTool(
    'ork_correct_sign_in',
    {
      title: 'Correct a sign-in',
      description: 'Change the class or the credits of a sign-in that is already recorded. ork_sign_in_sheet gives its attendance_id.',
      inputSchema: z.object({
        attendance_id: id('Sign-in'),
        class: z.string().min(1).optional().describe('The class played, such as Warrior or Color'),
        credits: z.number().min(0.01).max(99.99).optional(),
      }),
      annotations: WRITE,
    },
    ({ attendance_id, class: className, credits }) =>
      answer(async () => {
        const body: Record<string, number> = {};
        if (credits !== undefined) body.credits = credits;
        if (className !== undefined) {
          const classes = await fetchData<Class[]>(kit, 'listAttendanceClasses');
          const [found, ...others] = named(classes, className);
          if (!found || others.length) throw new CallError(`No class "${className}". Classes: ${classes.map((c) => c.name).join(', ')}.`);
          body.class_id = found.class_id;
        }
        if (!Object.keys(body).length) throw new CallError('Give a class or credits.');
        const row = await fetchData(kit, 'updateAttendance', { params: { attendance_id }, body });
        return `Corrected: ${row.persona}, ${row.class_name}, ${creditText(row.credits)}, on ${row.date}.`;
      }),
  );

  server.registerTool(
    'ork_remove_sign_in',
    {
      title: 'Remove a sign-in',
      description: 'Delete a recorded sign-in, and the credits with it. ork_sign_in_sheet gives its attendance_id. Say whose it is and get the user\'s word first.',
      inputSchema: z.object({ attendance_id: id('Sign-in') }),
      annotations: WRITE,
    },
    ({ attendance_id }) =>
      answer(async () => {
        await kit.client.call(kit.catalog.get('deleteAttendance'), { params: { attendance_id } });
        return `Sign-in ${attendance_id} is removed.`;
      }),
  );
}

/** Where and when people sign in. */
interface Venue {
  place: string;
  date: string;
  /** The park whose regulars are the likeliest to be there. */
  hostPark?: number;
  target: { park_id: number } | { event_id: number; occurrence_id: number };
}

async function venue(
  kit: Toolkit,
  input: { park_id?: number; event_id?: number; occurrence_id?: number; date?: string },
  ownPark: () => Promise<number>,
): Promise<Venue> {
  const { event_id, occurrence_id } = input;
  if (event_id === undefined && occurrence_id === undefined) {
    const park_id = input.park_id ?? (await ownPark());
    const park = await fetchData(kit, 'getPark', { params: { park_id } });
    return { place: park.name, date: input.date ?? today(kit.config, park.longitude), hostPark: park_id, target: { park_id } };
  }
  if (event_id === undefined || occurrence_id === undefined || input.park_id !== undefined) {
    throw new CallError('For an event give both event_id and occurrence_id, and no park_id.');
  }
  const { event, occurrence } = await fetchData(kit, 'getEventOccurrence', { params: { event_id, occurrence_id } });
  const hostPark: number | undefined = occurrence.at_park_id ?? event.park_id ?? undefined;
  const near = !input.date && kit.config.hosted && hostPark ? await fetchData(kit, 'getPark', { params: { park_id: hostPark } }) : undefined;
  return { place: event.name, date: input.date ?? today(kit.config, near?.longitude), hostPark, target: { event_id, occurrence_id } };
}

const signIns = (kit: Toolkit, { target, date }: Venue) =>
  'park_id' in target
    ? fetchData<Row[]>(kit, 'listParkAttendance', { params: { ...target, date } })
    : fetchData<Row[]>(kit, 'listEventOccurrenceAttendance', { params: target });

function registerSheet(server: McpServer, kit: Toolkit, identity: Identity): void {
  server.registerTool(
    'ork_sign_in_sheet',
    {
      title: 'Open the sign-in sheet',
      description:
        'Who is signed in at a park day or an event, with their class, credits and attendance_id. Opens it as a sheet in which an officer can sign in the regulars with a tap and correct what is wrong.',
      inputSchema: z.object({
        park_id: id('Park').optional().describe('If left out, the park the user is an officer of. For an event, give event_id and occurrence_id instead'),
        event_id: id('Event').optional(),
        occurrence_id: id('Event occurrence').optional(),
        date: day('The day').optional().describe('YYYY-MM-DD. Today if left out'),
      }),
      annotations: READ,
      _meta: opens('sheet'),
    },
    (input) =>
      answerWith(async () => {
        const where = await venue(kit, input, () => identity.workplace());
        const { place, date, hostPark, target } = where;
        const [classes, recent, present] = await Promise.all([
          fetchData<Class[]>(kit, 'listAttendanceClasses'),
          // The sheet is of use without them, to whoever may not see them.
          hostPark
            ? fetchData<Row[]>(kit, 'listParkRecentAttendees', { params: { park_id: hostPark } }).catch((error: unknown) => {
                if (error instanceof CallError) return [];
                throw error;
              })
            : [],
          signIns(kit, where),
        ]);
        const here = new Set(present.filter((row) => row.date === date).map((row) => row.player_id));
        const lines = present.map((p) => `- ${p.persona} (player_id ${p.player_id}): ${p.class_name}, ${creditText(p.credits)}${p.date === date ? '' : `, on ${p.date}`}, attendance_id ${p.attendance_id}`);
        return {
          text: `${place} on ${date}: ${present.length} signed in.\n${lines.join('\n')}`.trim(),
          data: {
            ...target,
            place,
            date,
            can_write: kit.config.writes,
            classes: classes.map((c) => c.name),
            present: present.map(({ attendance_id, player_id, persona, class_name, credits, date }) => ({ attendance_id, player_id, persona, class_name, credits, date })),
            regulars: recent
              .filter((p) => p.persona && !here.has(p.player_id))
              .sort((a, b) => String(b.last_sign_in).localeCompare(String(a.last_sign_in)))
              .slice(0, MAX_REGULARS)
              .map((p) => ({ player_id: p.player_id, persona: p.persona, class_name: p.last_class_name })),
          },
        };
      }),
  );
}

function unsettled(where: string, entries: Entry[], classes: string[]): string {
  const lines = entries.map((entry) => {
    const who = entry.problem ? `"${entry.said}": ${entry.problem}` : `"${entry.said}": ${entry.player!.persona}, player_id ${entry.player!.player_id}`;
    return `- ${who}; ${entry.classId ? entry.className : `no class "${entry.className}"`}`;
  });
  const list = entries.some((entry) => !entry.classId) ? `\nClasses: ${classes.join(', ')}.` : '';
  return `Nobody has been signed in yet at ${where}. Settle these with the user, then send the whole list again:\n${lines.join('\n')}${list}`;
}

function section(title: string, lines: string[]): string {
  return lines.length ? `${title}:\n${lines.map((line) => `- ${line}`).join('\n')}` : '';
}

function creditText(credits: number): string {
  return `${credits} ${credits === 1 ? 'credit' : 'credits'}`;
}
