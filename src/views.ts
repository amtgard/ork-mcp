import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/server';

/** The screens apps can show in a conversation. Apps that cannot use the text of the same answer. */
const VIEWS = { sheet: 'Sign-in sheet', court: 'Court' };

type View = keyof typeof VIEWS;

// Conversations keep the address they were given, so it stays the same from one release to the next.
const uri = (view: View) => `ui://ork/${view}.html`;

/** The `_meta` of a tool whose answer a screen shows. */
export const opens = (view: View) => ({ ui: { resourceUri: uri(view) } });

export function registerViews(server: McpServer): void {
  for (const [view, title] of Object.entries(VIEWS) as [View, string][]) {
    server.registerResource(title, uri(view), { title, mimeType: RESOURCE_MIME_TYPE }, () => ({
      // No domains are declared, so the app lets the page reach nothing but this server's tools.
      contents: [{ uri: uri(view), mimeType: RESOURCE_MIME_TYPE, text: page(view), _meta: { ui: { prefersBorder: true } } }],
    }));
  }
}

const pages = new Map<View, string>();

/** One file with everything in it. */
export function page(view: View): string {
  let html = pages.get(view);
  if (!html) {
    const file = (name: string) => readFileSync(new URL(`../views/${name}`, import.meta.url), 'utf8');
    const script = `${sdk()}\n</script>\n<script type="module">\n${file('common.js')}\n${file(`${view}.js`)}`;
    // Functions, because "$&" and the like in a replacement string have a meaning.
    html = file('page.html')
      .replace('{{title}}', () => VIEWS[view])
      .replace('{{style}}', () => file('style.css'))
      .replace('{{script}}', () => script);
    pages.set(view, html);
  }
  return html;
}

const WANTED = ['App', 'applyDocumentTheme', 'applyHostStyleVariables'];

/** The client half of MCP Apps as a script that leaves what the screens use in `globalThis.sdk`. */
function sdk(): string {
  const source = readFileSync(fileURLToPath(import.meta.resolve('@modelcontextprotocol/ext-apps/app-with-deps')), 'utf8');
  const [all, list] = /export\s*\{([^{}]*)\};?\s*$/.exec(source) ?? [];
  if (!all) throw new Error('The MCP Apps script does not end in an export list.');
  const names = new Map(list!.split(',').map((entry) => entry.trim().split(/\s+as\s+/)).map(([local, name]) => [name ?? local, local]));
  const wanted = WANTED.map((name) => {
    if (!names.has(name)) throw new Error(`The MCP Apps script has no ${name}.`);
    return `${name}: ${names.get(name)}`;
  });
  return `${source.slice(0, -all.length)}\nglobalThis.sdk = { ${wanted.join(', ')} };`;
}
