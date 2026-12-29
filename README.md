# ork-mcp

An [MCP](https://modelcontextprotocol.io) server for the Amtgard ORK, so AI assistants can look up players, parks, kingdoms, events and awards through the ORK's public JSON API.

This is a separate codebase from [amtgard/ORK3](https://github.com/amtgard/ORK3) on purpose: different stack, different release cadence.

## Ground rules

- **Talk to the ORK through the public API**, with this server's own client key and user agent, so its traffic is identifiable like any other API client.
- **Players' real names, emails and other personal details are private by default.** Expose only what an anonymous visitor to ork.amtgard.com can already see. Anything officer-level must use the officer's own ORK login passed through by the person using the assistant, never a shared credential baked into the server.
- The ORK's API rate limits are this server's ceiling. Cache where it is safe to.

## Status

Early days. See the issues for what is being worked on.
