// The context of one sync of one user: what integrations/<name>/sync.mjs gets.
import { runAll, runEach } from './code.mjs';

/** Runs fn over the list, at most `limit` at once. The results keep the order of the list. */
export async function mapLimit(list, fn, limit = 5) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

/**
 * config: the config without credentials (the __CONFIG__ of the Code nodes). requester: createRequester().
 * credentialFor(key, connection): the credential { type, data } of the config key, or null.
 * ctx.call returns the first item of the answer (every API of the integrations answers with an object).
 */
export function createContext({ config, requester, credentialFor, now }) {
  return {
    config,
    code: (file, options = {}) => runAll(file, { config, now, ...options }).output,
    each: (file, options = {}) => runEach(file, { config, now, ...options }),
    map: mapLimit,
    async call(key, { connection, ...options }) {
      const credential = credentialFor(key, connection);
      if (!credential) return { error: { message: `No saved token for "${key}". Type the token in the Setup panel.` } };
      const items = await requester.request({ ...options, credential });
      return items[0] ?? {};
    },
  };
}
