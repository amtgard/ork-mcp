import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { CallError } from './client.ts';
import type { Identity } from './identity.ts';
import { answer, fetchData, id, READ, type Row, sections, type Toolkit, WRITE } from './toolkit.ts';

export function registerMine(server: McpServer, kit: Toolkit, identity: Identity): void {
  server.registerTool(
    'ork_my_amtgard',
    {
      title: 'My Amtgard',
      description:
        'How the signed-in player stands: rank on each ladder award and how far the next one is, credits per class, dues, whether they may vote, and the events they said they would go to. For "how close am I to my next Warrior?", "can I vote?" or "what am I signed up for?".',
      inputSchema: z.object({}),
      annotations: READ,
    },
    () =>
      answer(async () => {
        const me = await identity.me();
        if (!me) throw new CallError('This server does not know whom it acts for, so there is no "my".');
        const params = { player_id: me.player_id };
        const text = await sections({
          'Ladder awards': async () => {
            const rows = await fetchData<Row[]>(kit, 'listPlayerLadderProgress', { params });
            return rows.map((l) => {
              const rank = `${l.name}: ${l.approximate ? 'about ' : ''}${l.rank} of ${l.max_rank}`;
              return l.has_master ? `${l.name}: master` : l.rank < l.max_rank ? `${rank}, next is ${l.rank + 1}` : `${rank}, all ranks held`;
            });
          },
          'Credits per class': async () => {
            const rows = await fetchData<Row[]>(kit, 'listPlayerClasses', { params });
            const total = (c: Row) => c.credits + (c.reconciled_credits ?? 0);
            return rows.filter((c) => total(c) > 0).sort((a, b) => total(b) - total(a)).map((c) => `${c.class_name}: ${total(c)}`);
          },
          Dues: async () => {
            const notice = await fetchData(kit, 'getMyDuesNotice');
            if (notice.for_life) return ['paid for life'];
            // The notice speaks only around the date dues end.
            if (notice.dues_until) return [`${notice.state === 'lapsed' ? 'lapsed on' : 'paid until'} ${notice.dues_until}`];
            const standing = await fetchData(kit, 'getPlayerDuesStanding', { params }).catch((error: unknown) => {
              if (error instanceof CallError) return undefined;
              throw error;
            });
            if (!standing) return ['nothing due within 30 days'];
            if (standing.dues_for_life) return ['paid for life'];
            return [standing.dues_until ? `${standing.paid ? 'paid until' : 'ended'} ${standing.dues_until}` : 'none on record'];
          },
          Voting: async () => {
            const vote = await fetchData(kit, 'getPlayerVotingEligibility', { params });
            return [vote.supported ? `${vote.eligible ? 'may' : 'may not yet'} vote in ${me.kingdom_name}` : `the ORK does not know the voting rules of ${me.kingdom_name ?? 'their kingdom'}`];
          },
          'Coming up': async () => {
            const rows = await fetchData<Row[]>(kit, 'listMyRsvps');
            return rows.map((e) => `${String(e.start ?? 'no date').replace('T', ' ')}: ${e.event_name} (event_id ${e.event_id}, occurrence_id ${e.occurrence_id})`);
          },
        });
        return `${me.persona} (player_id ${me.player_id}), ${[me.park_name, me.kingdom_name].filter(Boolean).join(', ') || 'no home park'}\n\n${text}`;
      }),
  );

  if (!kit.config.writes) return;
  server.registerTool(
    'ork_rsvp',
    {
      title: 'RSVP to an event',
      description:
        'Say that the signed-in player is going to an event, or is interested, or take that answer back. It answers only for them, never for someone else. Other players can see it.',
      inputSchema: z.object({
        event_id: id('Event'),
        occurrence_id: id('Event occurrence'),
        reply: z.enum(['going', 'interested', 'withdraw']),
      }),
      annotations: WRITE,
    },
    ({ reply, ...params }) =>
      answer(async () => {
        const counts =
          reply === 'withdraw'
            ? await fetchData(kit, 'withdrawMyEventOccurrenceRsvp', { params })
            : await fetchData(kit, 'setMyEventOccurrenceRsvp', { params, body: { status: reply } });
        return `${reply === 'withdraw' ? 'The answer is withdrawn' : `Recorded: ${reply}`}. In all, ${counts.going} going and ${counts.interested} interested.`;
      }),
  );
}
