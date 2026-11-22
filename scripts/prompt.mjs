// Terminal questions for setup.mjs. Works with a keyboard and with piped input (for tests).
import readline from 'node:readline';

export function createPrompt({ input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, output, terminal: !!input.isTTY });
  let muted = false;
  const write = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (s) => { if (!muted) write(s); };
  const lines = rl[Symbol.asyncIterator]();
  // With piped input, readline closes at the end of the input, but the iterator still gives the buffered lines.
  let closed = false;
  rl.on('close', () => { closed = true; });
  const say = (s = '') => output.write(s + '\n');

  async function line(prompt, { hidden = false } = {}) {
    if (closed) output.write(prompt);
    else { rl.setPrompt(prompt); rl.prompt(); }
    muted = hidden;
    const { value, done } = await lines.next();
    muted = false;
    if (hidden && input.isTTY) output.write('\n');
    if (!input.isTTY) output.write(hidden ? '***\n' : `${value ?? ''}\n`);
    if (done) throw new Error('Setup stopped: no more input.');
    return value.trim();
  }

  /** A text answer. Enter keeps the default. */
  async function ask(question, def = '', { required = true, check } = {}) {
    for (;;) {
      const answer = (await line(`${question}${def !== '' ? ` [${def}]` : ''}: `)) || String(def ?? '');
      if (!answer && required) { say('  An answer is necessary.'); continue; }
      const problem = check?.(answer);
      if (problem) { say(`  ${problem}`); continue; }
      return answer;
    }
  }

  /** A secret answer. It is not shown on the screen and is not stored by this script. */
  async function secret(question) {
    for (;;) {
      const answer = await line(`${question} (hidden): `, { hidden: true });
      if (answer) return answer;
      say('  An answer is necessary.');
    }
  }

  async function yes(question, def = true) {
    for (;;) {
      const a = (await line(`${question} [${def ? 'Y/n' : 'y/N'}]: `)).toLowerCase();
      if (!a) return def;
      if (['y', 'yes'].includes(a)) return true;
      if (['n', 'no'].includes(a)) return false;
      say('  Type y or n.');
    }
  }

  /**
   * Choose from a numbered list. Returns the index, or with { multi: true } an array of indexes
   * (answer like "1,3"). `def` is the default answer text.
   */
  async function choose(question, items, { multi = false, def = '' } = {}) {
    items.forEach((item, i) => say(`  ${i + 1}) ${item}`));
    for (;;) {
      const a = await ask(question, def);
      const picks = a.split(/[\s,]+/).filter(Boolean).map(Number);
      if (picks.length && picks.every((n) => Number.isInteger(n) && n >= 1 && n <= items.length) && (multi || picks.length === 1)) {
        return multi ? [...new Set(picks.map((n) => n - 1))] : picks[0] - 1;
      }
      say(multi ? `  Type numbers from 1 to ${items.length}, for example 1,3.` : `  Type a number from 1 to ${items.length}.`);
    }
  }

  return { ask, secret, yes, choose, say, close: () => rl.close() };
}
