'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== status 24 jam
  add('POST', '/api/statuses', true, async ({ user, body }) => {
    if (!limit('status:' + user.id, 20, 60 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak status.');
    const text = cleanText(body.text, 200);
    if (!text) throw new HttpError(400, 'Status 1 sampai 200 karakter.');
    let bg = typeof body.bg === 'string' ? body.bg : '';
    if (bg && !/^#[0-9a-fA-F]{6}$/.test(bg)) throw new HttpError(400, 'Warna latar tidak valid.');
    if (bg && !(await hasPerk(user, 'statuscolor'))) bg = ''; // warna khusus butuh item Shop
    const id = uid();
    const t = now();
    await db.run('INSERT INTO statuses (id, author_id, text, bg, ts, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [id, user.id, text, bg, t, t + DAY]);
    return { status: 201, data: { status: { id, text, bg, ts: t, expiresAt: t + DAY } } };
  });

  add('GET', '/api/statuses', true, async ({ user }) => {
    const t = now();
    await db.run('DELETE FROM statuses WHERE expires_at < ?', [t - DAY]);
    const rows = await db.all(
      `SELECT s.*, u.name AS aname FROM statuses s JOIN users u ON u.id = s.author_id
       WHERE s.expires_at > ? AND (s.author_id = ?
         OR s.author_id IN (SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END FROM conversations WHERE type = 'private' AND (user_a = ? OR user_b = ?))
         OR s.author_id IN (SELECT m2.user_id FROM conv_members m1 JOIN conv_members m2 ON m1.conv_id = m2.conv_id WHERE m1.user_id = ?))
       ORDER BY s.ts DESC LIMIT 100`,
      [t, user.id, user.id, user.id, user.id, user.id]
    );
    const out = [];
    for (const s of rows) {
      const v = await db.get('SELECT 1 AS x FROM status_views WHERE status_id = ? AND user_id = ?', [s.id, user.id]);
      const o = { id: s.id, authorId: s.author_id, authorName: s.aname, text: s.text, bg: s.bg, ts: s.ts, expiresAt: s.expires_at, viewed: !!v };
      if (s.author_id === user.id) o.viewCount = (await db.get('SELECT COUNT(*) AS n FROM status_views WHERE status_id = ?', [s.id])).n;
      out.push(o);
    }
    return { statuses: out };
  });

  add('POST', '/api/statuses/:id/view', true, async ({ user, params }) => {
    const s = await db.get('SELECT id, author_id, expires_at FROM statuses WHERE id = ?', [params.id]);
    if (!s || s.expires_at < now()) throw new HttpError(404, 'Status tidak ditemukan.');
    if (s.author_id !== user.id) await db.run('INSERT INTO status_views (status_id, user_id, ts) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [s.id, user.id, now()]);
    return { ok: true };
  });

  add('GET', '/api/statuses/:id/viewers', true, async ({ user, params }) => {
    const s = await db.get('SELECT author_id FROM statuses WHERE id = ?', [params.id]);
    if (!s || s.author_id !== user.id) throw new HttpError(404, 'Status tidak ditemukan.');
    const rows = await db.all('SELECT u.id, u.name, v.ts FROM status_views v JOIN users u ON u.id = v.user_id WHERE v.status_id = ? ORDER BY v.ts DESC LIMIT 200', [params.id]);
    return { viewers: rows };
  });

  add('DELETE', '/api/statuses/:id', true, async ({ user, params }) => {
    const s = await db.get('SELECT author_id FROM statuses WHERE id = ?', [params.id]);
    if (!s || (s.author_id !== user.id && rank(user) < RANK.Derato)) throw new HttpError(404, 'Status tidak ditemukan.');
    await db.run('DELETE FROM status_views WHERE status_id = ?', [params.id]);
    await db.run('DELETE FROM statuses WHERE id = ?', [params.id]);
    return { ok: true };
  });

};
