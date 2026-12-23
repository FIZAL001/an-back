'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== laporan dan moderasi
  add('POST', '/api/reports', true, async ({ user, body }) => {
    const type = ['user', 'channel', 'group', 'message', 'post'].includes(body.type) ? body.type : null;
    if (!type) throw new HttpError(400, 'Jenis laporan tidak valid.');
    const target = typeof body.targetId === 'string' ? body.targetId.slice(0, 80) : '';
    const reason = cleanText(body.reason, 300);
    if (!target || !reason) throw new HttpError(400, 'Isi targetId dan alasan (maks 300 karakter).');
    const r = await db.run('INSERT INTO reports (id, reporter_id, rtype, target_id, reason, status, ts) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', [uid(), user.id, type, target, reason, 'open', now()]);
    if (!r.changes) throw new HttpError(409, 'Kamu sudah melaporkan ini.');
    return { status: 201, data: { ok: true } };
  });

  add('GET', '/api/mod/reports', true, async ({ user, query }) => {
    need(user, 'Derato');
    const st = query.get('status') || 'open';
    const rows = await db.all('SELECT * FROM reports WHERE status = ? ORDER BY ts DESC LIMIT 100', [st]);
    return { reports: rows.map((r) => ({ id: r.id, reporterId: r.reporter_id, type: r.rtype, targetId: r.target_id, reason: r.reason, status: r.status, ts: r.ts })) };
  });

  add('POST', '/api/mod/reports/:id/resolve', true, async ({ user, params, body }) => {
    need(user, 'Derato');
    const st = body.status === 'dismissed' ? 'dismissed' : 'resolved';
    const r = await db.run('UPDATE reports SET status = ? WHERE id = ? AND status = ?', [st, params.id, 'open']);
    if (!r.changes) throw new HttpError(404, 'Laporan tidak ditemukan atau sudah diputuskan.');
    await audit(db, user.id, 'report-' + st, params.id, '');
    return { ok: true };
  });

  add('POST', '/api/mod/ban', true, async ({ user, body }) => {
    need(user, 'Admin', 'Hanya Admin ke atas yang boleh memblokir.');
    const reason = cleanText(body.reason, 300);
    if (!reason) throw new HttpError(400, 'Alasan wajib diisi.');
    const t = await byPhone(body.phone);
    if (t.id === user.id) throw new HttpError(400, 'Tidak bisa memblokir diri sendiri.');
    if (RANK[t.role] >= rank(user)) throw new HttpError(403, 'Tidak bisa memblokir akun dengan role setara atau lebih tinggi.');
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET banned = 1, token_ver = token_ver + 1 WHERE id = ?', [t.id]);
      await audit(tx, user.id, 'ban', t.phone, reason);
    });
    return { ok: true };
  });

  add('POST', '/api/mod/unban', true, async ({ user, body }) => {
    need(user, 'Admin');
    const t = await byPhone(body.phone);
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET banned = 0 WHERE id = ?', [t.id]);
      await audit(tx, user.id, 'unban', t.phone, cleanText(body.reason || 'unban', 300) || 'unban');
    });
    return { ok: true };
  });

  add('GET', '/api/mod/audit', true, async ({ user }) => {
    need(user, 'Admin');
    const rows = await db.all('SELECT * FROM audit ORDER BY ts DESC LIMIT 200');
    return { audit: rows.map((a) => ({ id: a.id, actorId: a.actor_id, action: a.action, target: a.target, reason: a.reason, ts: a.ts })) };
  });

  add('POST', '/api/admin/announcements', true, async ({ user, body }) => {
    need(user, 'Admin');
    const text = cleanText(body.text, 500);
    if (!text) throw new HttpError(400, 'Pengumuman 1 sampai 500 karakter.');
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO announcements (id, text, author_id, ts) VALUES (?, ?, ?, ?)', [uid(), text, user.id, now()]);
      await audit(tx, user.id, 'pengumuman', text.slice(0, 60), '');
    });
    return { status: 201, data: { ok: true } };
  });

};
