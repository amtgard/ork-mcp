# ork-mcp

An [MCP](https://modelcontextprotocol.io) server for the Amtgard ORK, so AI assistants can look up players, parks, kingdoms, events and awards through the ORK's public JSON API.

This is a separate codebase from [amtgard/ORK3](https://github.com/amtgard/ORK3) on purpose: different stack, different release cadence.

Lets an AI assistant (Claude Desktop, Claude Code or any other MCP client) look things up in the ORK, and change
records if you turn that on. It runs on your own computer, or [hosted](#the-hosted-server) for everyone, and calls
ORK API v2 over HTTPS. It has no database access and adds no authority: the API decides what your key may see and do.

## Ground rules

- **Talk to the ORK through the public API**, with this server's own client key and user agent, so its traffic is identifiable like any other API client.
- **Players' real names, emails and other personal details are private by default.** Expose only what an anonymous visitor to ork.amtgard.com can already see. Anything officer-level must use the officer's own ORK login passed through by the person using the assistant, never a shared credential baked into the server.
- The ORK's API rate limits are this server's ceiling. Cache where it is safe to.

How that works out: the ORK's API decides what each caller may see. A hosted player acts through their own sign-in, and a
local one through a key issued to them; the hosted server's own key gives nobody an officer's view.
So a player can reach their own private details, and an officer what the ORK shows officers, each only through their own
sign-in or key.

## Set up

Needs Node 22.18 or later and an ORK that runs API v2, which is still in review
([amtgard/ORK3#598](https://github.com/amtgard/ORK3/pull/598)).

```bash
npm ci --ignore-scripts && npm run build
```

Claude Code:

```bash
claude mcp add ork --env ORK_API_KEY=your-key -- node /path/to/ork-mcp/build/index.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "ork": {
      "command": "node",
      "args": ["/path/to/ork-mcp/build/index.js"],
      "env": { "ORK_API_KEY": "your-key" }
    }
  }
}
```

| Variable | |
|---|---|
| `ORK_API_KEY` | Application key. Without one only public operations work (kingdoms, parks, events, search, many reports) |
| `ORK_API_BASE_URL` | Default `https://ork.amtgard.com/api`. Must be https, except for localhost |
| `ORK_MCP_ENABLE_WRITES` | `1` adds the `ork_write` tool. Off by default |
| `ORK_SESSION_TOKEN` | A player's session token, sent beside the key. Not needed with an acting key |
| `ORK_MCP_MAX_CHARS` | Longest answer, default 40000. Longer lists are cut between rows and can be continued |
| `ORK_MCP_TIMEOUT_MS` | Default 30000 |

**Which key.** Use an *acting key*: a secret key that acts as its owner. An ORK administrator requests it and the
player confirms it on the website. It is locked to IP ranges and expires within a year. Give it only the scopes you
want the assistant to have. A key whose owner is an officer carries that officer's authority, so leave the write scopes
off unless you mean to use them.

## Tools

| Tool | |
|---|---|
| `ork_search` | Find players, parks, kingdoms and units by name |
| `ork_get_player` | Profile, with awards, classes, attendance, ladders or milestones |
| `ork_get_kingdom`, `ork_get_park` | The record with its officers; and its parks, or park days and average attendance |
| `ork_list_events`, `ork_get_event` | The calendar between two dates; an event and its occurrences |
| `ork_list_award_holders` | Everyone with an award, by name, in all of Amtgard or one kingdom or park |
| `ork_attendance_by_park` | Sign-ins or players per park per month, week, quarter or year |
| `ork_list_recommendations` | Open award recommendations of a kingdom or park, to plan a court from |
| `ork_find_game` | Park days with forecast, and events, near a place or your home park |
| `ork_my_amtgard` | Your ladder awards, credits, dues, voting eligibility and RSVPs |
| `ork_officer_checkup` | What needs an officer: new players who have not come back, dues about to end, wrong active marks, courts left open, recommendations that wait |
| `ork_sign_in_sheet` † | Who is signed in at a park day or event |
| `ork_get_court` † | A court and its running order |
| `ork_whoami` | The signed-in player: home park and kingdom, offices, what they may change, and what the key allows |
| `ork_find_operations`, `ork_describe_operation` | Look up any other API operation |
| `ork_read` | Call an operation that changes nothing |
| `ork_sign_in` * † | Take attendance for several players at a park day or event |
| `ork_correct_sign_in`, `ork_remove_sign_in` * | Change the class or credits of a sign-in, or delete it |
| `ork_recommend` * | Recommend players for awards, in your name |
| `ork_plan_court` * † | Create a draft court with its running order, or add to one |
| `ork_reorder_court`, `ork_edit_court_line`, `ork_remove_from_court` * | Change what is on a court |
| `ork_rsvp` * | Say that you are going to an event, or take it back |
| `ork_create_survey` * | Create a draft survey with its pages, questions and conditions |
| `ork_write` * | Call an operation that changes something. Never on the hosted server |

\* Only with `ORK_MCP_ENABLE_WRITES=1`, or on the hosted server when the player allowed changes.

† Opens a screen in apps that support [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview): a sign-in
sheet to tap regulars into, and a court to reorder and edit. Other apps show the text. The screens are in `views/`; they
load nothing from outside and can only call the tools above. An app may not ask before a screen calls a tool, so a screen
changes something only when the user taps, and removes only on a second tap.

`ork_find_operations`, `ork_describe_operation`, `ork_read` and `ork_write` reach most of the API without a tool for each operation, which would crowd out everything else
in the assistant's context. They are driven by `openapi.v2.json`, a copy of the ORK's own document, so a new endpoint
appears after `npm run sync-api` with no code here.

### What to say, and what the key needs

| Say | Scopes |
|---|---|
| "Sign in Andy as Barbarian, Atheris as Color and Tobi as Warrior" | `attendance:read`, `attendance:write`, `players:read` |
| "Recommend Andy for a Rose for running the feast" | `players:read`, `recommendations:read`, `recommendations:write` |
| "Draft a park survey about moving to Sundays" | `surveys:read`, `surveys:write` |
| "Plan coronation court from our open recommendations" | `courts:read`, `courts:write`, `recommendations:read` |
| "Open the sign-in sheet" | `attendance:read`, `attendance:write`, `players:read` |
| "Where can I play near Denver this weekend?" | none; `account` for events |
| "How close am I to my next Warrior? Can I vote?" | `players:read`; `players:sensitive` for the exact dues date |
| "RSVP me to Coronation" | `rsvps:write` |
| "What needs my attention at the park?" | `reports:read`, `courts:read`, `recommendations:read` |
| "Everyone with a Paragon Color" | `explorers:run` |
| "Sign-ins per park per month for the last year" | none |

All but the last, and finding a park day, need an acting key. Taking attendance, surveys, courts and the check-up also need its owner to be an officer (or
event staff) with that authority in the ORK; anyone may recommend. Always add `account`: see below.

- **Attendance** records nobody until every name is certain. Only the exact persona of one player seen at that park in
  the last 90 days counts as certain; nicknames and misheard names come back as a question. Whoever is already signed in
  that day is skipped, so repeating a call is safe.
- **Recommendations** wait for the same certainty about names, for the rank of a ladder award (it tells you which is
  next), and for your word if someone else already made that recommendation.
- **Surveys and courts** are saved as drafts with a link to review them. Opening the survey or running the court is a
  separate step.

### Whom it acts for

An acting key belongs to one player, so the ORK knows who is asking. With the `account` scope the assistant knows too:

- `ork_whoami` gives your home park and kingdom, your offices there, your officer grants, and what the key allows.
- "My park", "our kingdom" and "here" mean yours. Searches list your park and kingdom first, and `ork_get_park`,
  `ork_get_kingdom` and `ork_attendance_by_park` use yours when none is named.
- `ork_sign_in` uses your home park if you may take attendance there, or the only other park you are an officer of. If
  neither fits, it asks.

This is for convenience, not security. The ORK checks your authority on every call, and what the key may do is its
scopes *and* your own authority, never more than either. A change of office counts at once; a change of home park shows
within five minutes.

**Never available**, whatever the key allows: signing in and sessions, anything that takes a password, `admin:write`
operations, the identity provider, answering surveys, file uploads and binary exports. Nor are players' conduct records,
or their diets and allergies, which are health data. The rules are in
`Catalog.#blocked` (`src/catalog.ts`).

## Develop

```bash
npm test            # a fake API; no database or network
npm run typecheck
npm run sync-api    # take the current API document from amtgard/ORK3; add -- --check to only compare
```

The API is developed in amtgard/ORK3. A weekly workflow fails when its document has moved on from the copy here.

`src/catalog.ts` reads the API document, `src/client.ts` makes the calls, `src/server.ts` defines the general tools.
`src/hosted/` is the hosted server: `app.ts` routes, `oauth.ts` signs players in, `store.ts` keeps them signed in.
The tools for one task are in `attendance.ts`, `surveys.ts`, `courts.ts`, `reports.ts`, `games.ts`, `mine.ts` and
`checkup.ts`. `views.ts` serves the screens in `views/`.


## The hosted server

claude.ai and the phone apps, voice mode included, connect to a URL, not a local program. The hosted server is the same
tools behind a sign-in, in a container beside the ORK on AWS. Players add `https://<its host name>/mcp` as a connector.

1. The app is told to sign in, and opens this server in the player's browser.
2. The player is asked which app they are letting in, and whether it may make changes or only read.
3. They sign in at idp.amtgard.com. This server passes the ID token to `POST /v2/idp/sessions`, gets an ORK session for
   that player, and keeps nothing from the identity provider.
4. The app gets tokens of this server's own. Every call it makes goes to the ORK with that player's session, so the ORK
   applies the player's own authority.

Good to know:

- It has no `ork_write`, and its `ork_read` keeps to GET, because the Claude directory takes no tool that can make any
  change there is. What no other tool changes is changed on the ORK website.
- Without a date, "today" goes by the longitude of the park, as the server's own clock is in another time zone.
- Sign-ins return only to Claude or to a program on the player's own computer. `MCP_REDIRECT_URIS` adds others.
- An access token lasts an hour, and a connection ends after 30 days without use. The ORK ends any session after
  180 days. The player then signs in again.
- Players see the session among their ORK devices ("ORK MCP: Claude ...") and can end it there. Suspended players are
  refused by the ORK at once.
- One process, one SQLite file. The file holds digests of tokens and encrypted ORK sessions. Losing it, or changing
  `MCP_SECRET`, only means that everyone signs in again.
- Each player may make 120 requests a minute. All of them share the key's allowance at the ORK (600 a minute by
  default), so ask for more if the server is popular.

### Deploy

1. **DNS and certificate** for a host name of its own.
2. **idp.amtgard.com**: a confidential client with the `openid` scope and the callback `https://<host name>/callback`.
3. **ORK configuration**: an ORK with `POST /v2/idp/sessions`, and that client's id in `ORK_API_IDP_CLIENTS`. Until then sign-ins fail with "try again".
4. **ORK API key**: a secret key owned by an ORK admin, not an acting key, limited to the host's outbound address, with
   `idp:sign_in`, `account` and the scopes in [the table above](#what-to-say-and-what-the-key-needs).
5. **Settings**: copy `deploy/mcp.env.example` to `deploy/mcp.env` and fill it in.
6. **Container**:

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

7. **nginx**: `deploy/nginx.conf` as a site of its own, which the ORK's blue/green swap leaves alone.
8. **Cloudflare**: no browser challenge for this host name, nor for its calls to `ork.amtgard.com/api/v2/*` and
   `idp.amtgard.com/oauth/token`. Neither end can solve one. On 30 December 2026 `ork.amtgard.com/api/v2/ping` still
   answered programs with such a challenge.

`GET /healthz` answers when the server is up. The log names a player only by number.

## Papers

[docs/help.md](docs/help.md) is for players. [docs/privacy.md](docs/privacy.md) is a **draft** that Amtgard has yet to approve;
publish it, with a contact, before inviting players.

## Not built yet

- **An npm package**, so that players can run the local server without this repository.
