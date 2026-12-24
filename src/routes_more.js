'use strict';
// Memuat fitur satu per satu. Fitur yang filenya belum ada diabaikan,
// jadi backend bisa dipasang bertahap: tambahkan satu file di src/features/ per tahap.
// require ditulis statis supaya terbawa saat build Vercel.
const LOADERS = [
  ['groups', () => require('./features/groups')],
  ['channels', () => require('./features/channels')],
  ['statuses', () => require('./features/statuses')],
  ['shop', () => require('./features/shop')],
  ['redeem', () => require('./features/redeem')],
  ['slots', () => require('./features/slots')],
  ['moderation', () => require('./features/moderation')],
  ['devtools', () => require('./features/devtools')],
  ['media', () => require('./features/media')],
];

module.exports = function register(env) {
  const loaded = [];
  for (const [name, load] of LOADERS) {
    let fn;
    try {
      fn = load();
    } catch (e) {
      if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes('features/' + name)) continue;
      throw e;
    }
    fn(env);
    loaded.push(name);
  }
  env.features = loaded;
  return loaded;
};
