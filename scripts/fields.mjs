// Small helpers for the fields of panel.json → setup: paths in a config section and the check of a value.
// They have no Node API, so the setup service, the widget model and the tests can all use them.
export const getPath = (o, path) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);
export function setPath(o, path, value) {
  const keys = path.split('.');
  let t = o;
  for (const k of keys.slice(0, -1)) t = t[k] = t[k] && typeof t[k] === 'object' && !Array.isArray(t[k]) ? { ...t[k] } : {};
  if (value === undefined) delete t[keys.at(-1)];
  else t[keys.at(-1)] = value;
}
export const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Problems of one value for its field of panel.json → setup.fields (also used for the columns of `rows`). */
export function fieldProblems(field, value, label = field.label) {
  if (isEmpty(value)) return field.required === false || field.type === 'bool' ? [] : [`${label}: an answer is necessary.`];
  switch (field.type ?? 'text') {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? [] : [`${label}: type a number.`];
    case 'bool':
      return typeof value === 'boolean' ? [] : [`${label}: must be on or off.`];
    case 'list':
      return Array.isArray(value) && value.every((v) => typeof v === 'string') ? [] : [`${label}: must be a list.`];
    case 'json':
      return typeof value === 'object' ? [] : [`${label}: must be JSON.`];
    case 'select':
      return field.options.some((o) => o.value === value) ? [] : [`${label}: select one of the options.`];
    case 'rows':
      if (!Array.isArray(value)) return [`${label}: must be a list.`];
      return value.flatMap((row, i) => field.columns.flatMap((c) => fieldProblems(c, row?.[c.key], `${label}, row ${i + 1}, ${c.label}`)));
    default:
      if (typeof value !== 'string') return [`${label}: must be text.`];
      return field.pattern && !new RegExp(field.pattern).test(value) ? [`${label}: ${field.patternHelp ?? 'this is not the right form.'}`] : [];
  }
}
