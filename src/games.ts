import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { CallError } from './client.ts';
import { addDays, today } from './dates.ts';
import type { Identity } from './identity.ts';
import { answer, day, fetchData, READ, type Row, type Toolkit } from './toolkit.ts';

const KM_PER_MILE = 1.609344;
const MAX_PARK_DAYS = 25;
/** The ORK keeps about a week of forecasts. */
const FORECAST_DAYS = 7;
const MAX_FORECASTS = 8;

export function registerGames(server: McpServer, kit: Toolkit, identity: Identity): void {
  server.registerTool(
    'ork_find_game',
    {
      title: 'Find a game',
      description:
        'Where and when Amtgard is played near a place: park days with their distance and forecast, and events. For "I am in Denver this weekend, where can I play?" and for someone looking for a first park. Give the coordinates of the city or address the user names; without them it looks around the user\'s home park. Follow with ork_get_park for the address and directions.',
      inputSchema: z.object({
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        within_miles: z.number().min(1).max(310).default(40),
        from: day('First day').optional().describe('YYYY-MM-DD. Today if left out'),
        to: day('Last day').optional().describe('YYYY-MM-DD, at most 31 days after the first. Two weeks if left out'),
      }),
      annotations: READ,
    },
    (input) =>
      answer(async () => {
        let { latitude: lat, longitude: lng } = input;
        let place = 'there';
        if ((lat === undefined) !== (lng === undefined)) throw new CallError('Give both latitude and longitude, or neither.');
        if (lat === undefined) {
          const park = await fetchData(kit, 'getPark', { params: { park_id: await identity.home('park', undefined) } });
          if (park.latitude === null || park.longitude === null) throw new CallError(`${park.name} has no place on the map. Give latitude and longitude.`);
          [lat, lng, place] = [park.latitude as number, park.longitude as number, park.name];
        }
        const from = input.from ?? today(kit.config, lng);
        const to = input.to ?? addDays(from, 13);
        const params = { lat, lng: lng!, distance_km: Math.min(500, Math.round(input.within_miles * KM_PER_MILE)), from, to };

        const [days, events] = await Promise.all([
          fetchData<Row[]>(kit, 'listParksNearby', { params: { ...params, limit: MAX_PARK_DAYS } }),
          // The ORK shows these only to signed-in players.
          fetchData<Row[]>(kit, 'listEventsNearby', { params }).catch((error: unknown) => {
            if (error instanceof CallError) return undefined;
            throw error;
          }),
        ]);
        const lastForecast = addDays(today(kit.config, lng), FORECAST_DAYS);
        const soon = days.filter((d) => !d.online && d.date <= lastForecast).slice(0, MAX_FORECASTS);
        const weather = new Map(
          await Promise.all(
            soon.map(async (d) => {
              const found = await fetchData(kit, 'getParkWeather', { params: { park_id: d.park_id, date: d.date } }).catch(() => undefined);
              return [d.park_day_id + d.date, found] as const;
            }),
          ),
        );

        const parkLines = days.map((d) =>
          [
            `${d.date}${d.time ? ` ${d.time}` : ''}`,
            `${d.park_name} (park_id ${d.park_id})${d.kingdom_name ? `, ${d.kingdom_name}` : ''}`,
            String(d.purpose).replaceAll('_', ' '),
            d.online ? 'online' : miles(d.distance_km),
            forecast(weather.get(d.park_day_id + d.date)),
          ]
            .filter(Boolean)
            .join('; '),
        );
        const eventLines = events?.map((e) =>
          [`${String(e.start ?? 'no date').replace('T', ' ')}`, `${e.event_name} (event_id ${e.event_id}, occurrence_id ${e.occurrence_id})`, e.park_name ?? e.kingdom_name, miles(e.distance_km)]
            .filter(Boolean)
            .join('; '),
        );
        return [
          `Within ${input.within_miles} miles of ${place}, ${from} to ${to}. Times are local to each park.`,
          list('Park days', parkLines, 'None. Look further away, or over more days.'),
          eventLines ? list('Events', eventLines, 'None.') : 'Events: only for signed-in players.',
          days.length === MAX_PARK_DAYS ? `Only the first ${MAX_PARK_DAYS} park days are listed.` : '',
        ]
          .filter(Boolean)
          .join('\n\n');
      }),
  );
}

const miles = (km: number) => `${Math.round(km / KM_PER_MILE)} miles away`;

const list = (title: string, lines: string[], none: string) => (lines.length ? `${title}:\n${lines.map((line) => `- ${line}`).join('\n')}` : `${title}: ${none}`);

function forecast(weather?: Row): string {
  if (!weather?.forecast) return '';
  const { hi_f, precip_pct } = weather.forecast;
  const parts = [
    typeof hi_f === 'number' ? `high ${Math.round(hi_f)}°F` : '',
    typeof precip_pct === 'number' ? `${precip_pct}% chance of rain` : '',
    ...(weather.badges as Row[]).map((badge) => badge.label),
  ];
  return parts.filter(Boolean).join(', ');
}
