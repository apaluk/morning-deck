// ctx.credential() of the questions of `npm run setup:cli` (integrations/<name>/setup.mjs → default export).

/**
 * Use a saved connection of this type, or save a new one with the collect() of the integration. The token goes to the sync
 * service (scripts/engine.mjs), which encrypts it. owner: the owner of one connection of a list (GitHub).
 * prompt: { ask, choose, say }. saved: the connections of the user (engine.listCredentials); a new one is added to it.
 * Returns { ref: { id, name }, data } (data: null for a saved connection).
 */
export function credentialStep({ engine, user, key, saved, prompt }) {
  return async ({ type, defaultName, current, collect, owner = '' }) => {
    const existing = saved.filter((c) => c.type === type && c.key === key);
    if (existing.length) {
      const items = [...existing.map((c) => `Use the saved connection "${c.name}"${c.owner ? ` (${c.owner})` : ''}`), 'Type a new token'];
      const known = existing.findIndex((c) => c.id === current?.id || (!current?.id && c.name === (current?.name ?? current)));
      const i = await prompt.choose('Connection', items, { def: String((known >= 0 ? known : existing.length) + 1) });
      if (i < existing.length) return { ref: { id: existing[i].id, name: existing[i].name }, data: null };
    }
    const data = await collect();
    const name = await prompt.ask('Name of the connection', defaultName);
    const ref = await engine.saveCredential(user, { key, type, name, owner, data });
    saved.push({ ...ref, key, type, owner });
    prompt.say(`  Saved the connection "${ref.name}". The token is encrypted in the database.`);
    return { ref: { id: ref.id, name: ref.name }, data };
  };
}
