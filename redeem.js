'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== redeem dan Kotak Hadiah

  add('POST', '/api/redeem', true, async ({ user, body }) => {
    if (!limit('redeem:' + user.id, 10, 10 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak percobaan kode.');
    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,32}$/.test(code)) throw new HttpError(400, 'Kode tidak valid.');
    const res = await db.tx(async (tx) => {
      const r = await tx.get('SELECT * FROM redeems WHERE code = ?', [code]);
      if (!r || (r.expires_at && r.expires_at < now()) || r.used >= r.quota) throw new HttpError(404, 'Kode tidak berlaku.');
      const ins = await tx.run('INSERT INTO redeem_uses (code, user_id, ts) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [code, user.id, now()]);
      if (!ins.changes) throw new HttpError(409, 'Kode ini sudah pernah kamu pakai.');
      const up = await tx.run('UPDATE redeems SET used = used + 1 WHERE code = ? AND used < quota', [code]);
      if (!up.changes) throw new HttpError(404, 'Kode tidak berlaku.');
      if (r.role && user.role !== 'User' && (r.role === 'Sport' || r.role === 'Derato')) {
        // akun staf tetap dapat koinnya, role sementara tidak berlaku
        await applyReward(tx, user.id, r.coins, '', 0, 'Redeem ' + code);
      } else await applyReward(tx, user.id, r.coins, r.role, r.days, 'Redeem ' + code);
      return { coins: r.coins, role: r.role, days: r.days };
    });
    return { redeemed: res };
  });

  add('GET', '/api/inbox', true, async ({ user }) => {
    const rows = await db.all('SELECT * FROM inbox WHERE user_id = ? ORDER BY ts DESC LIMIT 100', [user.id]);
    return { inbox: rows.map((r) => ({ id: r.id, coins: r.coins, role: r.role, days: r.days, note: r.note, claimed: !!r.claimed, ts: r.ts })) };
  });

  add('POST', '/api/inbox/:id/claim', true, async ({ user, params }) => {
    await db.tx(async (tx) => {
      const r = await tx.get('SELECT * FROM inbox WHERE id = ? AND user_id = ?', [params.id, user.id]);
      if (!r) throw new HttpError(404, 'Hadiah tidak ditemukan.');
      const up = await tx.run('UPDATE inbox SET claimed = 1 WHERE id = ? AND claimed = 0', [r.id]);
      if (!up.changes) throw new HttpError(409, 'Hadiah sudah diambil.');
      await applyReward(tx, user.id, r.coins, user.role === 'User' ? r.role : '', r.days, 'Kotak Hadiah');
    });
    return { ok: true, coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins };
  });

  add('GET', '/api/announcements', true, async () => {
    const rows = await db.all('SELECT id, text, ts FROM announcements ORDER BY ts DESC LIMIT 30');
    return { announcements: rows };
  });

};
