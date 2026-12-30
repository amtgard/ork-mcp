const FIRST = 8;
let sheet;
let filter = '';
let all = false;

const where = () => (sheet.park_id ? { park_id: sheet.park_id, date: sheet.date } : { event_id: sheet.event_id, occurrence_id: sheet.occurrence_id, date: sheet.date });
const reload = async () => {
  sheet = (await call('ork_sign_in_sheet', where())).data;
};

/** Does one change, reads the sheet again, and says what happened. */
const alter = (tool, args, done, saved = () => true) =>
  change(async () => {
    let answer;
    try {
      answer = await call(tool, args);
    } finally {
      await reload();
    }
    // ork_sign_in answers in words when it is not sure of a name or a class, so the sheet itself is the proof.
    if (!saved(sheet.present)) throw new Error(`That was not saved. ${answer.text}`);
    say(done);
    tell(`On the sign-in sheet of ${sheet.place} on ${sheet.date}, the user made this change, which is saved: ${done}`);
  });

function classes(chosen, name) {
  const select = el('select', { ariaLabel: `Class of ${name}` });
  // A class that is no longer played can still stand on an old sign-in.
  const known = sheet.classes.includes(chosen);
  if (!known) select.append(el('option', { value: '', textContent: chosen ?? 'Class', disabled: true, selected: true }));
  for (const each of sheet.classes) select.append(el('option', { value: each, textContent: each, selected: each === chosen }));
  return select;
}

function signedIn(row) {
  const who = el('span', { className: 'who', textContent: row.persona ?? 'Unnamed' });
  if (row.credits !== 1 || row.date !== sheet.date) {
    who.append(el('span', { className: 'quiet', textContent: ` ${row.credits} ${row.credits === 1 ? 'credit' : 'credits'}${row.date !== sheet.date ? `, ${row.date}` : ''}` }));
  }
  if (!sheet.can_write) return el('li', {}, who, el('span', { textContent: row.class_name ?? '' }));
  const select = classes(row.class_name, row.persona);
  select.onchange = () => alter('ork_correct_sign_in', { attendance_id: row.attendance_id, class: select.value }, `${row.persona} is now signed in as ${select.value}.`, (present) => present.some((p) => p.attendance_id === row.attendance_id && p.class_name === select.value));
  const remove = twice('Remove', 'Really?', row.persona, () => alter('ork_remove_sign_in', { attendance_id: row.attendance_id }, `${row.persona} is no longer signed in.`));
  return el('li', {}, who, el('span', { className: 'acts' }, select, remove));
}

function regular(player) {
  const select = classes(player.class_name, player.persona);
  const add = el('button', { type: 'button', className: 'main', textContent: 'Sign in', ariaLabel: `Sign in ${player.persona}`, disabled: !select.value });
  select.onchange = () => {
    add.disabled = !select.value;
  };
  add.onclick = () =>
    alter(
      'ork_sign_in',
      { ...where(), sign_ins: [{ player: player.persona, player_id: player.player_id, class: select.value }] },
      `${player.persona} is signed in as ${select.value}.`,
      (present) => present.some((p) => p.player_id === player.player_id && p.date === sheet.date),
    );
  return el('li', {}, el('span', { className: 'who', textContent: player.persona }), el('span', { className: 'acts' }, select, add));
}

function regulars() {
  const wanted = filter.trim().toLowerCase();
  const found = sheet.regulars.filter((p) => p.persona.toLowerCase().includes(wanted));
  const shown = all ? found : found.slice(0, FIRST);
  return [
    ...shown.map(regular),
    ...(found.length > shown.length
      ? [el('li', {}, el('button', { type: 'button', textContent: `Show all ${found.length}`, onclick: () => ((all = true), render()) }))]
      : []),
    ...(found.length ? [] : [el('li', {}, el('span', { className: 'quiet', textContent: 'Nobody by that name was here lately. Ask Claude to sign them in.' }))]),
  ];
}

function render() {
  if (!sheet) return;
  const count = sheet.present.length;
  const parts = [
    heading(sheet.place, `${sheet.date}, ${count} signed in`),
    count ? el('ul', {}, ...sheet.present.map(signedIn)) : el('p', { textContent: 'Nobody is signed in yet.' }),
  ];
  if (sheet.can_write && sheet.regulars.length) {
    const list = el('ul', {}, ...regulars());
    const search = el('input', { type: 'search', placeholder: 'Find a name', ariaLabel: 'Find a regular', value: filter });
    search.oninput = () => {
      filter = search.value;
      list.replaceChildren(...regulars());
    };
    parts.push(el('h2', { textContent: 'Here in the last 90 days' }), search, list);
  }
  main.replaceChildren(...parts);
}

await begin(async (data) => {
  sheet = data;
  // After a spoken sign-in only the place and day are known.
  if (!sheet.classes) await reload();
  render();
});
