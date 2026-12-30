const { App, applyDocumentTheme, applyHostStyleVariables } = globalThis.sdk;

const main = document.getElementById('main');
const notice = document.getElementById('notice');
const app = new App({ name: document.title, version: '1' }, { availableDisplayModes: ['inline', 'fullscreen'] });

/** An element. Text goes in as text: personas and citations are written by players. */
function el(tag, props = {}, ...children) {
  const { data, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  Object.assign(node.dataset, data);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function say(text, bad = false) {
  notice.textContent = text;
  notice.hidden = !text;
  notice.classList.toggle('bad', bad);
  // It stands under a list that can be longer than the phone.
  if (bad) notice.scrollIntoView({ block: 'nearest' });
}

let busy = false;

/** Runs one change at a time, with everything disabled meanwhile, and shows what went wrong. */
async function change(work) {
  if (busy) return;
  busy = true;
  // Drawing anew would leave the keyboard nowhere.
  const at = document.activeElement?.ariaLabel;
  for (const node of main.querySelectorAll('button, select, input, textarea')) node.disabled = true;
  try {
    await work();
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    render();
    if (at) [...main.querySelectorAll('button, select')].find((node) => node.ariaLabel === at)?.focus();
  }
}

/** A tool of this server. Answers its data, or its text when it has none. */
async function call(name, args) {
  const result = await app.callServerTool({ name, arguments: args });
  const text = (result.content ?? []).map((part) => part.text ?? '').join('\n');
  if (result.isError) throw new Error(text || 'That did not work. Try again.');
  return { data: result.structuredContent, text };
}

/** Lets Claude know what was changed here, where the app can pass it on. */
function tell(text) {
  if (!app.getHostCapabilities()?.updateModelContext) return;
  app.updateModelContext({ content: [{ type: 'text', text }] }).catch(() => {});
}

/** A button that asks once more before it does something that cannot be undone. */
function twice(label, sure, name, work) {
  const button = el('button', { type: 'button', textContent: label, ariaLabel: `${label} ${name}` });
  button.onclick = () => {
    if (button.dataset.armed) return work();
    button.dataset.armed = '1';
    button.textContent = sure;
    button.ariaLabel = `${sure} ${name}`;
    button.className = 'danger';
    setTimeout(() => {
      delete button.dataset.armed;
      button.textContent = label;
      button.ariaLabel = `${label} ${name}`;
      button.className = '';
    }, 5000);
  };
  return button;
}

function heading(title, about) {
  const host = app.getHostContext();
  const grow = host?.displayMode !== 'fullscreen' && host?.availableDisplayModes?.includes('fullscreen');
  return el(
    'header',
    {},
    el('div', {}, el('h1', { textContent: title }), el('p', { className: 'quiet', textContent: about })),
    grow ? el('button', { type: 'button', textContent: 'Expand', onclick: () => app.requestDisplayMode({ mode: 'fullscreen' }).catch(() => {}) }) : null,
  );
}

function dress(context) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  const inset = context?.safeAreaInsets;
  if (inset) document.body.style.padding = `${inset.top}px ${inset.right}px ${inset.bottom}px ${inset.left}px`;
}

async function begin(show) {
  app.onhostcontextchanged = () => {
    dress(app.getHostContext());
    // Not while something is being typed: drawing anew would lose it.
    if (!busy && !main.querySelector('textarea')) render();
  };
  app.ontoolresult = async (result) => {
    if (!result.structuredContent) {
      main.replaceChildren(el('p', { className: 'quiet', textContent: 'There is nothing to show here. See the answer in the conversation.' }));
      return;
    }
    try {
      await show(result.structuredContent);
    } catch (error) {
      main.replaceChildren();
      say(error.message, true);
    }
  };
  await app.connect();
  dress(app.getHostContext());
}
