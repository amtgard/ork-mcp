import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { CallError } from './client.ts';
import { isOpen, readRecommendations } from './courts.ts';
import { addDays } from './dates.ts';
import type { Identity } from './identity.ts';
import { answer, fetchData, id, READ, type Row, sections, type Toolkit } from './toolkit.ts';

const DUES_DAYS = 30;
const NEW_PLAYER_DAYS = 90;
/** A new player is not missed before this long. */
const GRACE_DAYS = 14;
const NAMED = 15;

export function registerCheckup(server: McpServer, kit: Toolkit, identity: Identity): void {
  server.registerTool(
    'ork_officer_checkup',
    {
      title: 'Officer check-up',
      description:
        'What needs an officer\'s attention in a park or kingdom: new players who have not come back, dues about to end, players whose active mark disagrees with their attendance, courts never recorded or finalized, and award recommendations that wait. For "what should I look at this month?". Needs officer authority there. The names in it are for the officer: do not put them in anything public.',
      inputSchema: z.object({
        park_id: id('Park').optional().describe('If neither is given, the park the user is an officer of'),
        kingdom_id: id('Kingdom').optional(),
      }),
      annotations: READ,
    },
    (input) =>
      answer(async () => {
        if (input.park_id && input.kingdom_id) throw new CallError('Give park_id or kingdom_id, not both.');
        const scope: Record<string, number> = input.kingdom_id ? { kingdom_id: input.kingdom_id } : { park_id: input.park_id ?? (await identity.workplace()) };
        const type = input.kingdom_id ? 'kingdom' : 'park';
        const scoped = { scope_type: type, scope_id: Object.values(scope)[0]! };
        const { name } = await fetchData(kit, type === 'park' ? 'getPark' : 'getKingdom', { params: scope });
        // Windows of weeks: which side of midnight the server is on makes no difference to them.
        const now = new Date().toISOString().slice(0, 10);

        const mismatch = (category: string) => async () => {
          const rows = await fetchData<Row[]>(kit, 'listReportsPlayerStatusReconciliation', { params: { ...scoped, category, limit: 200 } });
          return few(rows, (p) => `${who(p)}, ${p.last_sign_in ? `last here ${p.last_sign_in}` : 'no sign-in on record'}`, rows.length === 200);
        };
        const courts = (reason: string) => async () => {
          const rows = await fetchData<Row[]>(kit, 'listCourtsAttention', { params: { ...scope, reason } });
          return few(rows, (c) => `${c.name} (court_id ${c.court_id}), ${c.court_date ?? 'no date'}`);
        };
        const text = await sections({
          'New players who have not come back': async () => {
            const { players } = await fetchData(kit, 'getReportsNewPlayerAttendance', {
              params: { ...scope, from: addDays(now, -NEW_PLAYER_DAYS), to: now, include_player_details: true },
            });
            const once = (players as Row[]).filter((p) => p.visits_in_period <= 1 && p.first_sign_in && p.first_sign_in <= addDays(now, -GRACE_DAYS));
            return few(once, (p) => `${who(p)}, only visit ${p.first_sign_in}`);
          },
          [`Dues that end within ${DUES_DAYS} days`]: async () => {
            const rows = await fetchData<Row[]>(kit, 'listReportsRostersDuesPaid', { params: scoped });
            const ending = rows.filter((p) => !p.dues_for_life && p.dues_until && p.dues_until <= addDays(now, DUES_DAYS));
            return few(ending.sort((a, b) => a.dues_until.localeCompare(b.dues_until)), (p) => `${who(p)}, ${p.dues_until}`);
          },
          'Marked inactive, but playing': mismatch('inactive_with_attendance'),
          'Marked active, but not seen for two years': mismatch('active_without_attendance'),
          'Courts nobody has recorded': courts('unrecorded'),
          'Courts recorded but not finalized': courts('stalled'),
          'Award recommendations that wait, oldest first': async () => {
            const { groups, more } = await readRecommendations(kit, scope);
            const open = groups.filter(isOpen).filter((g) => !g.members.some((m: Row) => m.is_on_court));
            open.sort((a, b) => String(a.oldest_date).localeCompare(String(b.oldest_date)));
            return few(open, (g) => `${who(g)} for ${g.award_name}${g.rank ? ` ${g.rank}` : ''}, since ${g.oldest_date}`, more);
          },
        });
        return `Check-up of ${name} (${type}_id ${scoped.scope_id}), ${now}\n\n${text}`;
      }),
  );
}

const who = (p: Row) => `${p.persona} (player_id ${p.player_id})`;

function few(rows: Row[], line: (row: Row) => string, more = false): string[] {
  const lines = rows.slice(0, NAMED).map(line);
  if (rows.length > NAMED) lines.push(`and ${rows.length - NAMED}${more ? ' or more' : ''} others`);
  return lines;
}
