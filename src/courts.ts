import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { CallError, type ParamValue } from './client.ts';
import { render } from './render.ts';
import { answer, answerWith, day, defined, fetchData, fold, id, named, otherwise, READ, type Row, skipRowsInput, Steps, type Toolkit, WRITE } from './toolkit.ts';
import { opens } from './views.ts';

/** 200 is the most the API gives in one page. */
const PAGE = 200;
const MAX_PAGES = 5;
const MAX_REASON = 200;

interface Award {
  kingdom_award_id: number;
  name: string;
  is_ladder: boolean;
}

const agendaItem = z.object({
  kind: z.enum(['award', 'note']).describe('note: an announcement or reminder between awards'),
  recommendation_id: id('Recommendation').optional().describe('award: the recommendation it grants. It supplies the recipient, award and rank'),
  recipient_id: id('Player').optional().describe('award without a recommendation: who receives it'),
  award: z.string().optional().describe('award without a recommendation: its name in this kingdom'),
  rank: z.number().int().min(1).max(100).optional().describe('award without a recommendation: the rank, for a ladder award'),
  citation: z.string().max(2000).optional().describe('award: the text to publish. Without it the recommendation\'s reason is used'),
  planning_notes: z.string().max(5000).optional().describe('award: private notes for the officers'),
  title: z.string().max(150).optional().describe('note: its title'),
  details: z.string().max(20000).optional().describe('note: longer text'),
});

type Item = z.infer<typeof agendaItem>;

export function registerCourts(server: McpServer, kit: Toolkit): void {
  server.registerTool(
    'ork_list_recommendations',
    {
      title: 'List award recommendations',
      description:
        'The open award recommendations of a kingdom or park, one row per player, award and rank: how many people support it beside the first, since when it has waited, the reasons given, and whether it is on a court already. The starting point for a court plan. Leaves out what the player already holds and what the Crown has snoozed. monarchy_only recommendations are confidential: never quote them in a citation.',
      inputSchema: z.object({
        kingdom_id: id('Kingdom').optional(),
        park_id: id('Park').optional(),
        award: z.string().optional().describe('Only awards with this in their name'),
        skip_rows: skipRowsInput(),
      }),
      annotations: READ,
    },
    ({ kingdom_id, park_id, award, skip_rows }) =>
      answer(async () => {
        if ((kingdom_id === undefined) === (park_id === undefined)) throw new CallError('Give either kingdom_id or park_id.');
        const { groups, more } = await readRecommendations(kit, defined({ kingdom_id, park_id }));
        const open = groups.filter(isOpen);
        const rows = open.filter((g) => !award || fold(g.award_name ?? '').includes(fold(award)));
        return render(
          {
            meta: {
              columns: ['recommendation_id', 'player_id', 'persona', 'award', 'rank', 'others_in_support', 'waiting_since', 'on_court', 'passed_to_local', 'monarchy_only', 'reasons'],
              open: open.length,
              left_out: groups.length - open.length,
              ...(more ? { incomplete: `Only the first ${groups.length} were read. Ask for one park at a time.` } : {}),
            },
            data: rows.map((g) => [
              g.recommendation_ids[0],
              g.player_id,
              g.persona,
              g.award_name,
              g.rank,
              g.support_count,
              g.oldest_date,
              g.members.some((m: Row) => m.is_on_court),
              g.passed_to_local,
              g.monarchy_only !== 'public',
              g.members.map((m: Row) => clip(m.reason ?? '')).filter(Boolean),
            ]),
          },
          kit.config.maxChars,
          skip_rows,
        );
      }),
  );

  server.registerTool(
    'ork_get_court',
    {
      title: 'Open a court',
      description:
        'One court and its running order: awards and notes with their ids, citations and status. Opens it as a list in which the user can reorder, reword and remove items. To find its court_id, use ork_read with listCourts. Only for those who manage courts there.',
      inputSchema: z.object({ court_id: id('Court') }),
      annotations: READ,
      _meta: opens('court'),
    },
    ({ court_id }) => answerWith(() => court(kit, court_id)),
  );

  if (!kit.config.writes) return;
  server.registerTool(
    'ork_plan_court',
    {
      title: 'Plan a court',
      description:
        'Create a draft court with its whole running order, or add to the end of a court that exists (court_id). Awards and notes keep the order given. It grants nothing: awards are recorded only when the court is run. Agree the plan with the user first. It opens the court as a list the user can reorder and edit.',
      inputSchema: z.object({
        court_id: id('Court').optional().describe('Add to this court. Otherwise give a name and a kingdom or park'),
        kingdom_id: id('Kingdom').optional().describe('For a kingdom court'),
        park_id: id('Park').optional().describe('For a park court'),
        name: z.string().trim().min(1).max(100).optional(),
        court_date: day('Date of the court').optional(),
        occurrence_id: id('Event occurrence').optional().describe('The event it is held at'),
        agenda: z.array(agendaItem).min(1).max(100).describe('Top to bottom'),
      }),
      annotations: WRITE,
      _meta: opens('court'),
    },
    ({ court_id, agenda, ...header }) =>
      answerWith(async () => {
        const { kingdom_id, park_id, name } = header;
        if (court_id ? Object.values(header).some((v) => v !== undefined) : !name || (kingdom_id === undefined) === (park_id === undefined)) {
          throw new CallError('Give court_id alone, or for a new court a name and either kingdom_id or park_id.');
        }
        const existing = court_id ? await fetchData(kit, 'getCourt', { params: { court_id } }) : undefined;
        const kingdom: number =
          existing?.kingdom_id ?? kingdom_id ?? (await fetchData(kit, 'getPark', { params: { park_id: park_id! } })).kingdom_id;
        const groups = agenda.some((item) => item.award)
          ? await fetchData<{ items: Award[] }[]>(kit, 'listKingdomAwardOptions', { params: { kingdom_id: kingdom } })
          : [];
        const awards = groups.flatMap((group) => group.items);

        const problems: string[] = [];
        const bodies: Record<string, unknown>[] = [];
        for (const [i, item] of agenda.entries()) {
          const body = await resolve(kit, item, awards);
          if (typeof body === 'string') problems.push(`${i + 1}. ${body}`);
          else bodies.push(body);
        }
        if (problems.length) throw new CallError(`Nothing was saved. Fix these first:\n${problems.join('\n')}`);

        const court: Row = existing ?? (await fetchData(kit, 'createCourt', { body: { ...defined(header), mode: 'plan' } }));
        const params = { court_id: court.court_id };
        const steps = new Steps();
        const outline: string[] = [];
        for (const [i, item] of agenda.entries()) {
          const row = await steps.run(`Item ${i + 1}`, () =>
            fetchData(kit, item.kind === 'note' ? 'createCourtNote' : 'createCourtLine', { params, body: bodies[i] }),
          );
          if (!row) continue;
          outline.push(
            item.kind === 'note'
              ? `${i + 1}. ${row.title} [note ${row.court_note_id}]`
              : `${i + 1}. ${row.recipient_persona}: ${row.award_name}${row.rank ? ` ${row.rank}` : ''} [line ${row.line_id}]`,
          );
        }
        const site = kit.config.baseUrl.replace(/\/api$/, '');
        const text = [
          `${existing ? 'Added to' : 'Draft'} court "${court.name}", court_id ${court.court_id}. No award has been granted.`,
          `Review and edit it: ${site}/orkui/index.php?Route=Court/detail/${court.court_id}`,
          outline.join('\n'),
          steps.failures.length
            ? `These are missing. Add only them, with court_id ${court.court_id}:\n${steps.failures.map((f) => `- ${f}`).join('\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        return { text, data: { court_id: court.court_id } };
      }),
  );

  registerCourtChanges(server, kit);
}

/** The recommendations of a kingdom or park, up to MAX_PAGES pages of them. */
export async function readRecommendations(kit: Toolkit, scope: Record<string, ParamValue>): Promise<{ groups: Row[]; more: boolean }> {
  const groups: Row[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { body } = await kit.client.call(kit.catalog.get('listRecommendations'), { params: defined({ ...scope, limit: PAGE, cursor }) });
    const { data, meta } = body as { data: Row[]; meta: { next_cursor: string | null } };
    groups.push(...data);
    cursor = meta.next_cursor ?? undefined;
    if (!cursor) break;
  }
  return { groups, more: cursor !== undefined };
}

/** Neither held already nor put aside by the Crown. */
export const isOpen = (g: Row) => !g.already_has && !g.covered_by_master && !g.is_legend && !g.is_snoozed && !g.is_dismissed;

/** The API body of an agenda item, or what is wrong with it. */
async function resolve(kit: Toolkit, item: Item, awards: Award[]): Promise<Record<string, unknown> | string> {
  if (item.kind === 'note') {
    return item.title?.trim() ? defined({ title: item.title, details: item.details }) : 'A note needs a title.';
  }
  const texts = defined({ public_comment: item.citation, notes: item.planning_notes });
  if (item.recommendation_id) {
    if (item.recipient_id || item.award || item.rank) return 'Give recommendation_id alone, or recipient_id with award and rank.';
    try {
      const rec = await fetchData(kit, 'getRecommendation', { params: { recommendation_id: item.recommendation_id } });
      if (rec.already_has) return `${rec.persona} already holds ${rec.award_name}${rec.rank ? ` ${rec.rank}` : ''}.`;
      return {
        recipient_id: rec.player_id,
        kingdom_award_id: rec.kingdom_award_id,
        rank: rec.rank ?? 0,
        recommendation_id: item.recommendation_id,
        ...texts,
      };
    } catch (error) {
      if (error instanceof CallError && error.status === 404) return `There is no recommendation ${item.recommendation_id} that you may see.`;
      throw error;
    }
  }
  if (!item.recipient_id || !item.award) return 'An award needs a recommendation_id, or a recipient_id and an award.';
  const [award, ...others] = named(awards, item.award);
  if (!award) {
    const near = awards.filter((a) => fold(a.name).includes(fold(item.award!))).map((a) => a.name);
    return `This kingdom has no award "${item.award}".${near.length ? ` Close: ${near.slice(0, 10).join(', ')}.` : ' listKingdomAwardOptions lists them.'}`;
  }
  if (others.length) return `This kingdom has ${others.length + 1} awards named "${award.name}". To choose one, ${otherwise(kit, 'createCourtLine and a kingdom_award_id')}.`;
  if (award.is_ladder && !item.rank) return `${award.name} is a ladder award: say which rank.`;
  return { recipient_id: item.recipient_id, kingdom_award_id: award.kingdom_award_id, rank: item.rank ?? 0, ...texts };
}

/** A court as its screen shows it. Scroll and regalia makers, and the reasons of confidential recommendations, stay on the website. */
async function court(kit: Toolkit, court_id: number): Promise<{ text: string; data: Row }> {
  const found = await fetchData(kit, 'getCourt', { params: { court_id } });
  const items: Row[] = [
    ...(found.lines as Row[]).map((l) => ({
      type: 'line',
      id: l.line_id,
      sort: l.sort_order,
      title: l.recipient_persona ?? 'Nobody yet',
      award: `${l.award_name ?? 'Award'}${l.rank ? ` ${l.rank}` : ''}`,
      citation: l.public_comment ?? '',
      reason: l.rec_monarchy_only || l.public_comment || l.public_comment_cleared ? '' : (l.rec_reason ?? ''),
      status: l.status,
    })),
    ...(found.notes as Row[]).map((n) => ({ type: 'note', id: n.court_note_id, sort: n.sort_order, title: n.title, details: n.details ?? '' })),
  ].sort((a, b) => a.sort - b.sort);
  const data = {
    court_id,
    name: found.name,
    date: found.court_date,
    status: found.status,
    place: found.park_name ?? found.kingdom_name,
    can_write: kit.config.writes && found.status !== 'complete',
    items: items.map(({ sort: _sort, ...item }) => item),
  };
  const lines = items.map((item, i) =>
    item.type === 'note'
      ? `${i + 1}. ${item.title} [note ${item.id}]`
      : `${i + 1}. ${item.title}: ${item.award} [line ${item.id}, ${item.status}]${item.citation ? ` "${clip(item.citation)}"` : ''}`,
  );
  return {
    text: `${found.name}, court_id ${court_id}, ${found.court_date ?? 'no date'}, ${found.status}\n${lines.join('\n') || 'Nothing on it yet.'}`,
    data,
  };
}

function registerCourtChanges(server: McpServer, kit: Toolkit): void {
  /** A line's version changes with each edit, so it is read just before. */
  const etag = async (court_id: number, line_id: number): Promise<string> => {
    const lines = await fetchData<Row[]>(kit, 'listCourtLines', { params: { court_id } });
    const line = lines.find((l) => l.line_id === line_id);
    if (!line) throw new CallError(`Court ${court_id} has no line ${line_id}.`);
    return line.etag;
  };

  server.registerTool(
    'ork_reorder_court',
    {
      title: 'Reorder a court',
      description: 'Set the running order of a court. List every line and note of it, top to bottom, with the ids from ork_get_court.',
      inputSchema: z.object({
        court_id: id('Court'),
        order: z.array(z.object({ type: z.enum(['line', 'note']), id: id('Line or note') })).min(1).max(1000),
      }),
      annotations: WRITE,
    },
    ({ court_id, order }) =>
      answerWith(async () => {
        await fetchData(kit, 'reorderCourtLines', { params: { court_id }, body: { order } });
        return court(kit, court_id);
      }),
  );

  server.registerTool(
    'ork_edit_court_line',
    {
      title: 'Edit an award on a court',
      description: 'Change the citation or the officers\' private notes of one award on a court. An empty text clears it. The citation is published, so agree it with the user.',
      inputSchema: z.object({
        court_id: id('Court'),
        line_id: id('Court line'),
        citation: z.string().max(2000).optional(),
        planning_notes: z.string().max(5000).optional(),
      }),
      annotations: WRITE,
    },
    ({ court_id, line_id, citation, planning_notes }) =>
      answerWith(async () => {
        if (citation === undefined && planning_notes === undefined) throw new CallError('Give a citation or planning_notes.');
        await fetchData(kit, 'updateCourtLine', {
          params: { court_id, line_id },
          ifMatch: await etag(court_id, line_id),
          body: {
            ...defined({ public_comment: citation, notes: planning_notes }),
            // Otherwise a cleared citation would be filled in from the recommendation again.
            ...(citation !== undefined ? { public_comment_cleared: citation === '' } : {}),
          },
        });
        return court(kit, court_id);
      }),
  );

  server.registerTool(
    'ork_remove_from_court',
    {
      title: 'Remove an item from a court',
      description: 'Take one award or note off a court. The recommendation behind an award stays open. An award already given cannot be removed.',
      inputSchema: z.object({ court_id: id('Court'), type: z.enum(['line', 'note']), id: id('Line or note') }),
      annotations: WRITE,
    },
    ({ court_id, type, id: item }) =>
      answerWith(async () => {
        if (type === 'note') await kit.client.call(kit.catalog.get('deleteCourtNote'), { params: { court_id, court_note_id: item } });
        else await kit.client.call(kit.catalog.get('deleteCourtLine'), { params: { court_id, line_id: item }, ifMatch: await etag(court_id, item) });
        return court(kit, court_id);
      }),
  );
}

function clip(reason: string): string {
  return reason.length <= MAX_REASON ? reason : `${reason.slice(0, MAX_REASON)}…`;
}
