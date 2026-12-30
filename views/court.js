let court;
/** The line whose citation is being written. */
let editing;

const label = (item) => (item.type === 'note' ? item.title : `${item.title}, ${item.award}`);
const fixed = (item) => !court.can_write || item.status === 'given';

const alter = (tool, args, done) =>
  change(async () => {
    try {
      court = (await call(tool, { court_id: court.court_id, ...args })).data;
      editing = undefined;
      say(done);
      tell(`On court "${court.name}" (court_id ${court.court_id}), the user made this change, which is saved: ${done}`);
    } catch (error) {
      // Someone else may have changed it. What was typed stays.
      if (!editing) court = (await call('ork_get_court', { court_id: court.court_id })).data;
      throw error;
    }
  });

function move(i, by) {
  const items = [...court.items];
  const [item] = items.splice(i, 1);
  items.splice(i + by, 0, item);
  return alter('ork_reorder_court', { order: items.map(({ type, id }) => ({ type, id })) }, `${label(item)} is now number ${i + by + 1}.`);
}

function citation(item) {
  const text = el('textarea', { value: editing.text, maxLength: 2000, ariaLabel: `Citation for ${label(item)}` });
  text.oninput = () => {
    editing.text = text.value;
  };
  const save = () => alter('ork_edit_court_line', { line_id: item.id, citation: editing.text.trim() }, `The citation for ${label(item)} is saved.`);
  return el(
    'div',
    { className: 'wide' },
    text,
    el(
      'span',
      { className: 'acts' },
      el('button', { type: 'button', textContent: 'Cancel', onclick: () => ((editing = undefined), render()) }),
      el('button', { type: 'button', className: 'main', textContent: 'Save', onclick: save }),
    ),
  );
}

function entry(item, i) {
  const who = el('span', { className: 'who' }, el('strong', { textContent: `${i + 1}. ${item.title}` }));
  if (item.award) who.append(el('br'), item.award);
  if (['given', 'staged', 'cancelled'].includes(item.status)) who.append(el('span', { className: 'quiet', textContent: ` (${item.status})` }));
  const row = el('li', {}, who);
  const text = item.type === 'note' ? item.details : item.citation || (item.reason && `From the recommendation: ${item.reason}`);
  if (editing?.id === item.id && item.type === 'line') {
    row.append(citation(item));
    return row;
  }
  if (!fixed(item)) {
    const arrow = (by, sign, word) => {
      const to = court.items[i + by];
      return el('button', { type: 'button', textContent: sign, ariaLabel: `Move ${label(item)} ${word}`, disabled: !to || fixed(to), onclick: () => move(i, by) });
    };
    row.append(el('span', { className: 'acts' }, arrow(-1, '↑', 'up'), arrow(1, '↓', 'down')));
  }
  if (text) row.append(el('p', { className: 'wide quiet', textContent: text }));
  if (!fixed(item)) {
    const edit =
      item.type === 'line'
        ? el('button', {
            type: 'button',
            textContent: item.citation ? 'Edit citation' : 'Write citation',
            ariaLabel: `${item.citation ? 'Edit' : 'Write'} the citation for ${label(item)}`,
            onclick: () => {
              editing = { id: item.id, text: item.citation || item.reason };
              render();
              main.querySelector('textarea').focus();
            },
          })
        : null;
    const remove = twice('Remove', 'Really?', label(item), () => alter('ork_remove_from_court', { type: item.type, id: item.id }, `${label(item)} is off the court.`));
    row.append(el('span', { className: 'acts' }, edit, remove));
  }
  return row;
}

function render() {
  if (!court) return;
  const about = [court.place, court.date ?? 'no date', court.status].filter(Boolean).join(', ');
  main.replaceChildren(
    heading(court.name, about),
    court.items.length ? el('ol', {}, ...court.items.map(entry)) : el('p', { textContent: 'Nothing is on this court yet. Ask Claude to add awards.' }),
  );
}

await begin(async (data) => {
  court = data.items ? data : (await call('ork_get_court', { court_id: data.court_id })).data;
  render();
});
