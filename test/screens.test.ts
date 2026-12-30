import assert from 'node:assert/strict';
import { test } from 'node:test';
import { today } from '../src/dates.ts';
import { page } from '../src/views.ts';
import { catalog } from './helpers.ts';
import { withApi } from './routes.ts';

const PARK = { park_id: 7, name: 'Iron Keep', kingdom_id: 3, latitude: 39.7, longitude: -105 };
const ANDY = { player_id: 1, persona: 'Andy', last_class_name: 'Barbarian', last_sign_in: '2026-12-20' };
const TOBI = { player_id: 2, persona: 'Tobi', last_class_name: 'Warrior', last_sign_in: '2026-12-27' };
const CLASSES = [{ class_id: 5, name: 'Barbarian' }, { class_id: 6, name: 'Warrior' }];
const SHEET = {
  'GET /parks/7': PARK,
  'GET /reference/attendance-classes': CLASSES,
  'GET /parks/7/attendance/recent-attendees': [ANDY, TOBI],
  'GET /parks/7/attendance': [{ attendance_id: 90, player_id: 1, persona: 'Andy', date: '2026-12-28', class_name: 'Warrior', credits: 1 }],
};
const line = (line_id: number, more = {}) => ({
  line_id, etag: `"rv-${line_id}"`, recipient_persona: `P${line_id}`, award_name: 'Order of the Rose', rank: 2, sort_order: line_id * 10,
  public_comment: null, public_comment_cleared: false, rec_reason: 'Ran the feast', rec_monarchy_only: false, status: 'planned', ...more,
});
const COURT = {
  court_id: 4, name: 'Coronation', court_date: '2027-01-09', status: 'draft', park_name: null, kingdom_name: 'Rising Winds',
  lines: [line(1), line(3, { rec_monarchy_only: true })], notes: [{ court_note_id: 2, title: 'Welcome', details: null, sort_order: 20 }],
};

test('a screen is one file that loads nothing and parses', () => {
  for (const view of ['sheet', 'court'] as const) {
    const html = page(view);
    assert.doesNotMatch(html, /\{\{\w+\}\}/);
    assert.doesNotMatch(html, /<(script|link|img)[^>]+(src|href)=/);
    assert.equal(html.match(/<\/script>/g)!.length, 2);
    assert.match(html, /globalThis\.sdk = \{ App: \w+/);
  }
});

test('the tools that open a screen name one the server has, and answer in text as well', async (t) => {
  const { client } = await withApi(t, SHEET);
  const have = (await client.listResources()).resources.map((r) => r.uri);
  const opening = (await client.listTools()).tools.filter((tool) => tool._meta?.ui);
  assert.deepEqual(opening.map((tool) => tool.name).sort(), ['ork_get_court', 'ork_plan_court', 'ork_sign_in', 'ork_sign_in_sheet']);
  for (const tool of opening) assert.ok(have.includes((tool._meta!.ui as { resourceUri: string }).resourceUri), tool.name);
  const { contents } = await client.readResource({ uri: 'ui://ork/sheet.html' });
  assert.equal(contents[0]!.mimeType, 'text/html;profile=mcp-app');
});

test('the sheet has who is signed in, and the other regulars, latest first', async (t) => {
  const { client } = await withApi(t, SHEET);
  const result = (await client.callTool({ name: 'ork_sign_in_sheet', arguments: { park_id: 7, date: '2026-12-28' } })) as any;
  assert.match(result.content[0].text, /Iron Keep on 2026-12-28: 1 signed in\.\n- Andy \(player_id 1\): Warrior, 1 credit, attendance_id 90/);
  assert.deepEqual(result.structuredContent.regulars, [{ player_id: 2, persona: 'Tobi', class_name: 'Warrior' }]);
  assert.deepEqual([result.structuredContent.can_write, result.structuredContent.classes], [true, ['Barbarian', 'Warrior']]);
});

test('a sign-in can be corrected and removed', async (t) => {
  const { call, sent, writes } = await withApi(t, {
    ...SHEET,
    'PATCH /attendance/90': { persona: 'Andy', class_name: 'Barbarian', credits: 1, date: '2026-12-28' },
    'DELETE /attendance/90': () => ({ status: 204 }),
  });
  assert.equal((await call('ork_correct_sign_in', { attendance_id: 90, class: 'Wizzard' })).isError, true);
  assert.equal((await call('ork_correct_sign_in', { attendance_id: 90 })).isError, true);
  assert.equal(writes(), 0);
  assert.match((await call('ork_correct_sign_in', { attendance_id: 90, class: 'barbarian' })).text, /Andy, Barbarian, 1 credit/);
  assert.deepEqual(sent('PATCH /attendance/90'), [{ class_id: 5 }]);
  assert.equal((await call('ork_remove_sign_in', { attendance_id: 90 })).isError, false);
});

test('a court is shown in its order, without the reason of a confidential recommendation', async (t) => {
  const { client } = await withApi(t, { 'GET /courts/4': COURT });
  const { structuredContent: court } = (await client.callTool({ name: 'ork_get_court', arguments: { court_id: 4 } })) as any;
  assert.deepEqual(court.items.map((i: any) => [i.type, i.id, i.reason]), [['line', 1, 'Ran the feast'], ['note', 2, undefined], ['line', 3, '']]);
  assert.equal(court.can_write, true);
});

test('changes to a court carry the version of the line', async (t) => {
  const { call, sent, calls } = await withApi(t, {
    'GET /courts/4': COURT,
    'GET /courts/4/lines': COURT.lines,
    'PATCH /courts/4/lines/1': {},
    'PUT /courts/4/lines/order': {},
    'DELETE /courts/4/lines/1': () => ({ status: 204 }),
    'DELETE /courts/4/notes/2': () => ({ status: 204 }),
  });
  await call('ork_edit_court_line', { court_id: 4, line_id: 1, citation: '' });
  await call('ork_edit_court_line', { court_id: 4, line_id: 1, planning_notes: 'Green scroll' });
  assert.deepEqual(sent('PATCH /courts/4/lines/1'), [{ public_comment: '', public_comment_cleared: true }, { notes: 'Green scroll' }]);
  const order = [{ type: 'note', id: 2 }, { type: 'line', id: 1 }, { type: 'line', id: 3 }];
  await call('ork_reorder_court', { court_id: 4, order });
  assert.deepEqual(sent('PUT /courts/4/lines/order'), [{ order }]);
  for (const item of [{ type: 'line', id: 1 }, { type: 'note', id: 2 }]) {
    assert.equal((await call('ork_remove_from_court', { court_id: 4, ...item })).isError, false);
  }
  const versions = calls.filter((c) => /lines\/1$/.test(c.url)).map((c) => c.headers['if-match']);
  assert.deepEqual(versions, ['"rv-1"', '"rv-1"', '"rv-1"']);
  assert.equal((await call('ork_remove_from_court', { court_id: 4, type: 'line', id: 9 })).isError, true);
});

test('a hosted server takes the day from the place', () => {
  const hosted = { hosted: true } as any;
  const evening = new Date('2026-12-30T02:30:00Z');
  assert.equal(today(hosted, -105, evening), '2026-12-29', 'evening in Denver, next day in UTC');
  assert.equal(today(hosted, 151, evening), '2026-12-30');
  assert.throws(() => today(hosted, null, evening), /Which day/);
});

test('games near a place, with the forecast, and without events for whoever is not signed in', async (t) => {
  const { call, calls } = await withApi(t, {
    'GET /parks/nearby': [{ park_day_id: 1, park_id: 7, park_name: 'Iron Keep', kingdom_name: 'Rising Winds', date: '2020-01-04', time: '13:00', purpose: 'park_day', online: false, distance_km: 16.1 }],
    'GET /events/nearby': () => ({ status: 401, body: { code: 'actor_required', detail: 'no' } }),
    'GET /parks/7/weather': { forecast: { hi_f: 41.6, precip_pct: 20 }, badges: [{ label: 'Wind' }] },
  });
  const { text } = await call('ork_find_game', { latitude: 39.7, longitude: -105, from: '2020-01-04', to: '2020-01-05' });
  assert.match(text, /2020-01-04 13:00; Iron Keep \(park_id 7\), Rising Winds; park day; 10 miles away; high 42°F, 20% chance of rain, Wind/);
  assert.match(text, /Events: only for signed-in players/);
  assert.match(calls.find((c) => c.url.includes('/parks/nearby'))!.url, /distance_km=64&from=2020-01-04&to=2020-01-05/);
  assert.equal((await call('ork_find_game', { latitude: 39.7 })).isError, true);
});

const ME = { player_id: 1, persona: 'Andy', park_id: 7, park_name: 'Iron Keep', kingdom_id: 3, kingdom_name: 'Rising Winds', key_scopes: [] };

test('how a player stands, with what could not be had said in its place', async (t) => {
  const { call } = await withApi(t, {
    'GET /me': ME,
    'GET /players/1/ladder-progress': [{ name: 'Order of the Warrior', rank: 4, max_rank: 10, has_master: false, approximate: false }],
    'GET /players/1/classes': [{ class_name: 'Archer', credits: 0, reconciled_credits: null }, { class_name: 'Warrior', credits: 11, reconciled_credits: 2 }],
    'GET /me/dues-notice': { state: 'none', dues_until: null, for_life: false },
    'GET /players/1/dues/standing': { dues_until: '2027-06-01', dues_for_life: false, paid: true },
    'GET /players/1/voting-eligibility': { supported: true, eligible: false },
  });
  const { text } = await call('ork_my_amtgard');
  assert.match(text, /Order of the Warrior: 4 of 10, next is 5/);
  assert.match(text, /Credits per class:\n- Warrior: 13\n\n/);
  assert.match(text, /paid until 2027-06-01/);
  assert.match(text, /may not yet vote in Rising Winds/);
  assert.match(text, /Coming up: not available/);
});

test('an RSVP is recorded and withdrawn for the player alone', async (t) => {
  const counts = { going: 3, interested: 1 };
  const route = '/events/5/occurrences/6/rsvps/me';
  const { call, sent } = await withApi(t, { [`PUT ${route}`]: counts, [`DELETE ${route}`]: counts });
  assert.match((await call('ork_rsvp', { event_id: 5, occurrence_id: 6, reply: 'going' })).text, /Recorded: going.*3 going/);
  assert.match((await call('ork_rsvp', { event_id: 5, occurrence_id: 6, reply: 'withdraw' })).text, /withdrawn/);
  assert.deepEqual(sent(`PUT ${route}`), [{ status: 'going' }]);
});

test('the check-up picks out what needs an officer, by persona only', async (t) => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const person = (player_id: number, more: object) => ({ player_id, persona: `P${player_id}`, given_name: 'Secret', surname: 'Name', ...more });
  const { call } = await withApi(t, {
    'GET /parks/7': PARK,
    'GET /reports/new-player-attendance': {
      players: [person(1, { first_sign_in: day(-40), visits_in_period: 1 }), person(2, { first_sign_in: day(-40), visits_in_period: 3 }), person(3, { first_sign_in: day(-3), visits_in_period: 1 })],
    },
    'GET /reports/rosters/dues-paid': [person(4, { dues_until: day(10) }), person(5, { dues_until: day(90) }), person(6, { dues_until: null, dues_for_life: true })],
    'GET /reports/player-status-reconciliation': Array.from({ length: 20 }, (_, i) => person(100 + i, { last_sign_in: day(-9) })),
    'GET /recommendations': [person(8, { award_name: 'Order of the Rose', rank: 2, oldest_date: '2026-01-01', members: [{ is_on_court: false }] }), person(9, { members: [{ is_on_court: true }] })],
  });
  const { text } = await call('ork_officer_checkup', { park_id: 7 });
  assert.match(text, /not come back:\n- P1 \(player_id 1\)[^\n]*\n\n/);
  assert.match(text, /end within 30 days:\n- P4 \(player_id 4\)[^\n]*\n\n/);
  assert.match(text, /and 5 others/);
  assert.match(text, /oldest first:\n- P8 \(player_id 8\) for Order of the Rose 2, since 2026-01-01$/);
  assert.match(text, /Courts nobody has recorded: not available/);
  assert.doesNotMatch(text, /Secret|Name\b/);
  assert.equal((await call('ork_officer_checkup', { park_id: 99 })).isError, true);
});

test('diets, allergies and conduct records are out of reach', () => {
  for (const id of ['getPlayerDietaryPreferences', 'setPlayerDietaryPreferences', 'listEventOccurrenceDietarySummary', 'listPlayerNotes', 'createPlayerNote', 'setPlayerSuspension']) {
    assert.ok(catalog.get(id).blocked, id);
  }
});
