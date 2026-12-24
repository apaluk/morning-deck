// The Board settings panel (the gear in the header): the morning message to Microsoft Teams, the schedule of the sync and the
// time zone. The database is set in the terminal (`npm run setup`), not here. The Teams webhook address goes to the setup
// service, which gives its secret part to the sync service. It is never sent back.
import { el, icon, iconBtn, btn } from '/ui/parts.js';

// The schedules to select. A schedule is a cron expression of 5 parts, or "manual" (only the Refresh button).
const SCHEDULES = [
  ['*/20 7-18 * * 1-5', 'Every 20 minutes on weekdays, 7:00 to 18:00'],
  ['0 * * * *', 'Every hour'],
  ['manual', 'Only when I refresh'],
];

/** Opens the panel. ctx: { get, send, onClose }. Returns { close }. */
export async function openBoardSettings({ get, send, onClose = () => {} }) {
  const now = await get('/api/setup/settings');
  const m = now.message;
  const st = {
    enabled: m.enabled, time: m.time, skipDates: m.skipDates.join(', '), webhook: '', syncFirst: m.syncFirst, skipSyncMinutes: m.skipSyncMinutes,
    timezone: now.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    schedule: now.schedule, custom: !SCHEDULES.some(([v]) => v === now.schedule),
  };

  const errorLine = el('div', { class: 'ui-error', role: 'alert', hidden: true });
  const infoLine = el('div', { class: 'ui-cap', hidden: true });
  const say = (line, text) => { line.hidden = !text; line.textContent = text || ''; };

  const input = (label, get, set, opts = {}) => el('div', { class: 'ui-field' },
    el('label', { class: 'ui-label', text: label }),
    el('input', { class: 'ui-input', type: opts.type ?? 'text', value: get(), placeholder: opts.placeholder ?? '', autocomplete: 'off', spellcheck: 'false', 'aria-label': label, on: { input: (e) => set(e.target.value) } }),
    opts.help ? el('div', { class: 'ui-help', text: opts.help }) : null);
  const check = (label, get, set, help) => el('div', { class: 'ui-field' },
    el('label', { class: 'ui-check' }, el('input', { type: 'checkbox', checked: get(), on: { change: (e) => set(e.target.checked) } }), el('span', { class: 'ui-check-name', text: label })),
    help ? el('div', { class: 'ui-help', text: help }) : null);

  // The morning message
  const messageBody = el('div', { class: 'ui-sec-body' });
  function renderMessage() {
    const parts = [check('Send the morning message to Microsoft Teams', () => st.enabled, (v) => { st.enabled = v; renderMessage(); }, 'On weekdays, at the time below. It has the notifications of the board.')];
    if (st.enabled) {
      parts.push(
        input('Time', () => st.time, (v) => { st.time = v; }, { placeholder: '08:00', help: 'Monday to Friday, in your time zone.' }),
        m.hasWebhook
          ? el('div', { class: 'ui-ok' }, el('span', { class: 'ui-ok-mark' }, icon('check')), el('div', { class: 'ui-ok-text' }, el('b', { text: 'The Teams webhook is saved' }), el('span', { class: 'ui-cap', text: 'Paste a new address below to replace it.' })))
          : null,
        input(m.hasWebhook ? 'New webhook address (optional)' : 'Webhook address', () => st.webhook, (v) => { st.webhook = v; },
          { type: 'password', placeholder: 'https://…', help: 'The address that the Teams workflow shows after you save it. Copy all of it.' }),
        input('Days without a message', () => st.skipDates, (v) => { st.skipDates = v; }, { placeholder: '2026-12-24, 2026-12-31', help: 'Dates like 2026-12-24, with a comma between them.' }),
        check('Sync the data before the message', () => st.syncFirst, (v) => { st.syncFirst = v; renderMessage(); }),
        st.syncFirst ? input('Skip the sync when the data is newer than (minutes)', () => st.skipSyncMinutes, (v) => { st.skipSyncMinutes = v; }, { type: 'number', help: '0: always sync first.' }) : null,
      );
    }
    messageBody.replaceChildren(...parts.filter(Boolean));
  }

  // The schedule
  const scheduleBody = el('div', { class: 'ui-sec-body' });
  function renderSchedule() {
    const parts = [el('div', { class: 'ui-help', text: 'How often the sync fetches the data of all integrations.' })];
    const group = el('div', { class: 'ui-checks' }, [...SCHEDULES, [null, 'Custom (a cron expression)']].map(([value, label]) => {
      const on = value === null ? st.custom : !st.custom && st.schedule === value;
      return el('label', { class: 'ui-check' },
        el('input', { type: 'radio', name: 'schedule', checked: on, on: { change: () => { st.custom = value === null; if (value !== null) st.schedule = value; renderSchedule(); } } }),
        el('span', { class: 'ui-check-name', text: label }));
    }));
    parts.push(group);
    if (st.custom) parts.push(input('Cron expression', () => (SCHEDULES.some(([v]) => v === st.schedule) ? '' : st.schedule), (v) => { st.schedule = v; }, { placeholder: '*/20 7-18 * * 1-5', help: '5 parts: minute, hour, day, month, day of the week.' }));
    parts.push(input('Time zone', () => st.timezone, (v) => { st.timezone = v; }, { placeholder: 'Europe/Prague', help: 'For the sync schedule and the morning message.' }));
    scheduleBody.replaceChildren(...parts);
  }

  const section = (name, body) => el('section', { class: 'ui-sec' }, el('h4', { text: name }), body);
  const submit = btn({ text: 'Save', kind: 'primary', onClick: () => save() });
  const testBtn = btn({ text: 'Send a test message', onClick: () => test() });
  const sheet = el('aside', { class: 'ui-sheet', role: 'dialog', 'aria-label': 'Board settings' },
    el('div', { class: 'ui-sheet-head' }, el('div', { class: 'ui-sheet-title' }, el('b', { text: 'Board settings' }), el('span', { class: 'ui-cap', text: 'The morning message and the schedule of the sync' })),
      iconBtn({ icon: 'x', title: 'Close', onClick: () => close() })),
    el('div', { class: 'ui-sheet-body' }, section('Morning message', messageBody), section('Sync schedule', scheduleBody),
      el('div', { class: 'ui-cap', text: 'The database is set in the terminal: run `npm run setup`.' }), infoLine),
    el('div', { class: 'ui-sheet-foot' }, el('div', { style: 'flex:1;min-width:0' }, errorLine), testBtn, submit));
  document.body.appendChild(sheet);
  renderMessage();
  renderSchedule();

  async function save() {
    say(errorLine, '');
    say(infoLine, '');
    submit.disabled = true;
    try {
      const message = {
        enabled: st.enabled, time: st.time, skipDates: st.skipDates.split(/[,\s]+/).filter(Boolean), webhook: st.webhook, syncFirst: st.syncFirst, skipSyncMinutes: Number(st.skipSyncMinutes) || 0,
      };
      const res = await send('POST', '/api/setup/settings', { message, schedule: st.schedule, timezone: st.timezone });
      st.webhook = '';
      m.hasWebhook = res.message.hasWebhook;
      st.enabled = res.message.enabled;
      renderMessage();
      say(infoLine, res.sync && res.sync.ok === false ? `Saved. The sync did not run: ${res.sync.error}` : 'Saved.');
    } catch (e) {
      say(errorLine, e.message);
    } finally {
      submit.disabled = false;
    }
  }
  async function test() {
    say(errorLine, '');
    say(infoLine, 'Sending the test message…');
    try {
      await send('POST', '/api/setup/message/send', {});
      say(infoLine, 'The test message is sent.');
    } catch (e) {
      say(infoLine, '');
      say(errorLine, e.message);
    }
  }

  const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) close(); };
  document.addEventListener('keydown', onKey);
  function close() {
    if (!sheet.isConnected) return;
    document.removeEventListener('keydown', onKey);
    sheet.remove();
    onClose();
  }
  return { close };
}
