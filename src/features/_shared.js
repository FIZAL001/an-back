'use strict';
// Fungsi bantu yang dipakai bersama oleh semua fitur.
const crypto = require('node:crypto');
const { HttpError, normalizePhone, now } = require('../util');
const { BY_KEY } = require('../catalog');

const RANK = { User: 0, Sport: 1, Derato: 2, Admin: 3, Developer: 4 };
const DAY = 86400000;
const rank = (u) => RANK[u.eff_role || u.role] || 0;
const rand = (n) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, 'x').slice(0, n);

module.exports = function makeShared(env) {
  const { db, uid } = env;
  const need = (u, role, msg) => {
    if (rank(u) < RANK[role]) throw new HttpError(403, msg || 'Role kamu belum cukup untuk aksi ini.');
  };
  const byPhone = async (phone, tx) => {
    const p = normalizePhone(phone || '');
    if (!p) throw new HttpError(400, 'Nomor tidak valid.');
    const u = await (tx || db).get('SELECT * FROM users WHERE phone = ?', [p]);
    if (!u) throw new HttpError(404, 'Nomor belum terdaftar.');
    return u;
  };
  const audit = (tx, actor, action, target, reason) =>
    tx.run('INSERT INTO audit (id, actor_id, action, target, reason, ts) VALUES (?, ?, ?, ?, ?, ?)', [uid(), actor, action, String(target).slice(0, 200), String(reason || '').slice(0, 300), now()]);
  const credit = async (tx, userId, amount, descr) => {
    await tx.run('UPDATE users SET coins = coins + ? WHERE id = ?', [amount, userId]);
    await tx.run('INSERT INTO txns (id, user_id, amount, descr, ts) VALUES (?, ?, ?, ?, ?)', [uid(), userId, amount, descr, now()]);
  };
  const debit = async (tx, userId, amount, descr) => {
    const r = await tx.run('UPDATE users SET coins = coins - ? WHERE id = ? AND coins >= ?', [amount, userId, amount]);
    if (!r.changes) throw new HttpError(402, 'Koin tidak cukup.');
    await tx.run('INSERT INTO txns (id, user_id, amount, descr, ts) VALUES (?, ?, ?, ?, ?)', [uid(), userId, -amount, descr, now()]);
  };
  async function grantPerk(tx, userId, key, days) {
    const ex = await tx.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [userId, key]);
    let until = 0;
    if (days > 0) {
      const base = ex && ex.until > now() ? ex.until : now();
      until = base + days * DAY;
    }
    if (ex && ex.until === 0) return; // sudah permanen
    await tx.run(
      `INSERT INTO perks (user_id, pkey, until) VALUES (?, ?, ?)
       ON CONFLICT (user_id, pkey) DO UPDATE SET until = excluded.until`,
      [userId, key, until]
    );
  }
  async function hasPerk(user, key) {
    if (rank(user) >= RANK.Sport && !/^boost|^role_/.test(key)) return true; // Sport ke atas: semua kosmetik
    const r = await db.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [user.id, key]);
    return !!r && (r.until === 0 || r.until > now());
  }
  async function perkMult(userId, key) {
    const r = await db.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [userId, key]);
    return r && (r.until === 0 || r.until > now()) ? 2 : 1;
  }
  const price = async (item) => {
    const c = await db.get('SELECT cval FROM config WHERE ckey = ?', ['price_' + item.key]);
    const v = c ? parseInt(c.cval, 10) : NaN;
    return Number.isFinite(v) && v >= 0 ? v : item.price;
  };
  const jakartaDay = () => Math.floor((now() + 7 * 3600000) / DAY);
  const emojiOk = (e) => typeof e === 'string' && e.length >= 1 && e.length <= 8 && !/[\u0000-\u001F<>]/.test(e);
  const userBrief = (u) => ({ id: u.id, name: u.name, phone: u.phone, role: u.role });

  async function applyReward(tx, userId, coins, role, days, descr) {
    if (coins > 0) await credit(tx, userId, coins, descr);
    if (role === 'Sport' || role === 'Derato') await grantPerk(tx, userId, 'role_' + role.toLowerCase(), days || 7);
  }

  return { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward };
};
