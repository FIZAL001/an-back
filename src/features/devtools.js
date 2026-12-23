'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== alat Developer
  add('POST', '/api/dev/role', true, async ({ user, body }) => {
    need(user, 'Developer');
    const role = body.role;
    if (!['User', 'Sport', 'Derato', 'Admin'].includes(role)) throw new HttpError(400, 'Role harus User, Sport, Derato, atau Admin. Developer hanya lewat DEVELOPER_PHONES.');
    const reason = cleanText(body.reason, 300);
    if (!reason) throw new HttpError(400, 'Alasan wajib diisi.');
    const t = await byPhone(body.phone);
    if (t.role === 'Developer') throw new HttpError(403, 'Role Developer tidak bisa diubah dari API.');
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET role = ? WHERE id = ?', [role, t.id]);
      await audit(tx, user.id, 'set-role', t.phone, role + ': ' + reason);
    });
    return { ok: true };
  });

  add('POST', '/api/dev/grant', true, async ({ user, body }) => {
    need(user, 'Developer');
    const reason = cleanText(body.reason, 300);
    if (!reason) throw new HttpError(400, 'Alasan wajib diisi.');
    const t = await byPhone(body.phone);
    const coins = body.coins === undefined ? 0 : body.coins;
    if (!Number.isInteger(coins) || coins < 0 || coins > 10000000) throw new HttpError(400, 'Koin harus bilangan bulat 0 sampai 10.000.000.');
    if (body.role !== undefined && !['Sport', 'Derato'].includes(body.role)) throw new HttpError(400, 'Role sementara: Sport atau Derato.');
    const days = body.days === undefined ? 7 : body.days;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Hari 1 sampai 365.');
    await db.tx(async (tx) => {
      await applyReward(tx, t.id, coins, body.role || '', days, 'Pemberian Developer');
      await audit(tx, user.id, 'grant', t.phone, `${coins} koin, ${body.role || '-'} ${days}h: ${reason}`);
    });
    return { ok: true };
  });

  add('POST', '/api/dev/inbox', true, async ({ user, body }) => {
    need(user, 'Developer');
    const t = await byPhone(body.phone);
    const coins = body.coins === undefined ? 0 : body.coins;
    if (!Number.isInteger(coins) || coins < 0 || coins > 10000000) throw new HttpError(400, 'Koin tidak valid.');
    const role = body.role === undefined ? '' : body.role;
    if (role && !['Sport', 'Derato'].includes(role)) throw new HttpError(400, 'Role hadiah: Sport atau Derato.');
    const days = body.days === undefined ? 7 : body.days;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Hari 1 sampai 365.');
    if (!coins && !role) throw new HttpError(400, 'Isi koin atau role.');
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO inbox (id, user_id, coins, role, days, note, claimed, ts) VALUES (?, ?, ?, ?, ?, ?, 0, ?)', [uid(), t.id, coins, role, days, cleanText(body.note || 'Hadiah', 100) || 'Hadiah', now()]);
      await audit(tx, user.id, 'kirim-hadiah', t.phone, `${coins} koin ${role}`);
    });
    return { status: 201, data: { ok: true } };
  });

  add('POST', '/api/dev/redeems', true, async ({ user, body }) => {
    need(user, 'Developer');
    const coins = body.coins === undefined ? 0 : body.coins;
    const quota = body.quota === undefined ? 1 : body.quota;
    const days = body.days === undefined ? 7 : body.days;
    const role = body.role === undefined ? '' : body.role;
    if (!Number.isInteger(coins) || coins < 0 || coins > 10000000) throw new HttpError(400, 'Koin tidak valid.');
    if (!Number.isInteger(quota) || quota < 1 || quota > 100000) throw new HttpError(400, 'Kuota 1 sampai 100000.');
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Hari 1 sampai 365.');
    if (role && !['Sport', 'Derato'].includes(role)) throw new HttpError(400, 'Role kode: Sport atau Derato.');
    if (!coins && !role) throw new HttpError(400, 'Isi koin atau role.');
    const code = (typeof body.code === 'string' && /^[A-Za-z0-9]{4,32}$/.test(body.code) ? body.code : rand(10)).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
    const expires = Number.isInteger(body.expiresInDays) && body.expiresInDays > 0 ? now() + body.expiresInDays * DAY : 0;
    try {
      await db.tx(async (tx) => {
        await tx.run('INSERT INTO redeems (code, coins, role, days, quota, used, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)', [code, coins, role, days, quota, expires, user.id, now()]);
        await audit(tx, user.id, 'buat-redeem', code, `${coins} koin ${role} kuota ${quota}`);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, 'Kode sudah ada.');
      throw e;
    }
    return { status: 201, data: { code } };
  });

  add('GET', '/api/dev/redeems', true, async ({ user }) => {
    need(user, 'Developer');
    return { redeems: await db.all('SELECT code, coins, role, days, quota, used, expires_at AS expiresAt FROM redeems ORDER BY created_at DESC LIMIT 200') };
  });

  add('PATCH', '/api/dev/price', true, async ({ user, body }) => {
    need(user, 'Developer');
    const it = BY_KEY.get(String(body.key || ''));
    if (!it) throw new HttpError(404, 'Item tidak ada.');
    if (!Number.isInteger(body.price) || body.price < 0 || body.price > 10000000) throw new HttpError(400, 'Harga tidak valid.');
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO config (ckey, cval) VALUES (?, ?) ON CONFLICT (ckey) DO UPDATE SET cval = excluded.cval', ['price_' + it.key, String(body.price)]);
      await audit(tx, user.id, 'ubah-harga', it.key, String(body.price));
    });
    return { ok: true };
  });

  add('GET', '/api/dev/stats', true, async ({ user }) => {
    need(user, 'Developer');
    const c = async (t) => (await db.get(`SELECT COUNT(*) AS n FROM ${t}`)).n;
    return { users: await c('users'), conversations: await c('conversations'), messages: await c('messages'), channels: await c('channels'), posts: await c('posts'), statuses: await c('statuses'), reports: await c('reports') };
  });
};
