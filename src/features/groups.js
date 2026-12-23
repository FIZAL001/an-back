'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== reaksi pesan
  add('POST', '/api/messages/:id/react', true, async ({ user, params, body }) => {
    const m = await db.get('SELECT id, conv_id FROM messages WHERE id = ? AND deleted = 0', [params.id]);
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan.');
    await getConvFor(user, m.conv_id);
    if (body.emoji === '' || body.emoji === null) {
      await db.run('DELETE FROM msg_reactions WHERE message_id = ? AND user_id = ?', [m.id, user.id]);
      return { ok: true };
    }
    if (!emojiOk(body.emoji)) throw new HttpError(400, 'Emoji tidak valid.');
    await db.run(
      `INSERT INTO msg_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)
       ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = excluded.emoji`,
      [m.id, user.id, body.emoji]
    );
    return { ok: true };
  });

  // =================================================================== grup
  async function groupLimit(creatorId) {
    const r = await db.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [creatorId, 'biggroup']);
    const cu = await db.get('SELECT role FROM users WHERE id = ?', [creatorId]);
    const big = (r && (r.until === 0 || r.until > now())) || (cu && RANK[cu.role] >= RANK.Sport);
    return big ? 200 : 30;
  }
  async function requireGroupAdmin(user, convId) {
    const c = await getConvFor(user, convId);
    if (c.type !== 'group') throw new HttpError(400, 'Bukan grup.');
    const m = await db.get('SELECT mrole FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, user.id]);
    if (!m || (m.mrole !== 'admin' && rank(user) < RANK.Admin)) throw new HttpError(403, 'Hanya admin grup.');
    return c;
  }

  add('POST', '/api/groups', true, async ({ user, body }) => {
    const title = cleanText(body.title, 40);
    if (!title) throw new HttpError(400, 'Nama grup 1 sampai 40 karakter.');
    const phones = Array.isArray(body.phones) ? body.phones.slice(0, 199) : [];
    const ids = new Set([user.id]);
    for (const p of phones) {
      const np = normalizePhone(p || '');
      if (!np) throw new HttpError(400, 'Ada nomor yang tidak valid: ' + String(p).slice(0, 20));
      const u = await db.get('SELECT id, banned FROM users WHERE phone = ?', [np]);
      if (!u || u.banned) throw new HttpError(404, 'Nomor belum terdaftar: ' + np);
      ids.add(u.id);
    }
    const lim = await groupLimit(user.id);
    if (ids.size > lim) throw new HttpError(400, `Maksimal ${lim} anggota.`);
    const id = 'g_' + uid();
    const t = now();
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO conversations (id, type, user_a, user_b, last_text, last_ts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, 'group', user.id, user.id, '', 0, t]);
      await tx.run('INSERT INTO groups_info (conv_id, title, descr, invite, created_by) VALUES (?, ?, ?, ?, ?)', [id, title, '', rand(10), user.id]);
      for (const m of ids) await tx.run('INSERT INTO conv_members (conv_id, user_id, mrole, joined_at) VALUES (?, ?, ?, ?)', [id, m, m === user.id ? 'admin' : 'member', t]);
    });
    const c = await db.get('SELECT * FROM conversations WHERE id = ?', [id]);
    return { status: 201, data: { conversation: await convView(user, c) } };
  });

  add('GET', '/api/groups/:id', true, async ({ user, params }) => {
    const c = await getConvFor(user, params.id);
    if (c.type !== 'group') throw new HttpError(400, 'Bukan grup.');
    const g = await db.get('SELECT * FROM groups_info WHERE conv_id = ?', [c.id]);
    const members = await db.all('SELECT u.id, u.name, u.phone, u.role, m.mrole FROM conv_members m JOIN users u ON u.id = m.user_id WHERE m.conv_id = ? ORDER BY m.joined_at', [c.id]);
    const me = members.find((x) => x.id === user.id);
    return { group: { id: c.id, title: g.title, description: g.descr, createdBy: g.created_by, invite: me && me.mrole === 'admin' ? g.invite : undefined, members } };
  });

  add('PATCH', '/api/groups/:id', true, async ({ user, params, body }) => {
    const c = await requireGroupAdmin(user, params.id);
    if (body.title !== undefined) {
      const t = cleanText(body.title, 40);
      if (!t) throw new HttpError(400, 'Nama grup 1 sampai 40 karakter.');
      await db.run('UPDATE groups_info SET title = ? WHERE conv_id = ?', [t, c.id]);
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || body.description.length > 200) throw new HttpError(400, 'Deskripsi maksimal 200 karakter.');
      await db.run('UPDATE groups_info SET descr = ? WHERE conv_id = ?', [body.description.trim(), c.id]);
    }
    return { conversation: await convView(user, c) };
  });

  add('POST', '/api/groups/join', true, async ({ user, body }) => {
    const g = typeof body.code === 'string' ? await db.get('SELECT * FROM groups_info WHERE invite = ?', [body.code]) : null;
    if (!g) throw new HttpError(404, 'Kode undangan tidak berlaku.');
    const n = await db.get('SELECT COUNT(*) AS n FROM conv_members WHERE conv_id = ?', [g.conv_id]);
    if (n.n >= (await groupLimit(g.created_by))) throw new HttpError(400, 'Grup sudah penuh.');
    await db.run('INSERT INTO conv_members (conv_id, user_id, mrole, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [g.conv_id, user.id, 'member', now()]);
    const c = await db.get('SELECT * FROM conversations WHERE id = ?', [g.conv_id]);
    return { conversation: await convView(user, c) };
  });

  add('POST', '/api/groups/:id/members', true, async ({ user, params, body }) => {
    const c = await requireGroupAdmin(user, params.id);
    const g = await db.get('SELECT created_by FROM groups_info WHERE conv_id = ?', [c.id]);
    const u = await byPhone(body.phone);
    if (u.banned) throw new HttpError(404, 'Pengguna tidak ditemukan.');
    const n = await db.get('SELECT COUNT(*) AS n FROM conv_members WHERE conv_id = ?', [c.id]);
    if (n.n >= (await groupLimit(g.created_by))) throw new HttpError(400, 'Grup sudah penuh.');
    await db.run('INSERT INTO conv_members (conv_id, user_id, mrole, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [c.id, u.id, 'member', now()]);
    return { ok: true };
  });

  add('DELETE', '/api/groups/:id/members/:userId', true, async ({ user, params }) => {
    const c = await getConvFor(user, params.id);
    if (c.type !== 'group') throw new HttpError(400, 'Bukan grup.');
    if (params.userId !== user.id) await requireGroupAdmin(user, c.id);
    await db.tx(async (tx) => {
      const me = await tx.get('SELECT mrole FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, params.userId]);
      if (!me) throw new HttpError(404, 'Bukan anggota.');
      await tx.run('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, params.userId]);
      const rest = await tx.all('SELECT user_id, mrole FROM conv_members WHERE conv_id = ? ORDER BY joined_at', [c.id]);
      if (!rest.length) {
        await tx.run('DELETE FROM messages WHERE conv_id = ?', [c.id]);
        await tx.run('DELETE FROM groups_info WHERE conv_id = ?', [c.id]);
        await tx.run('DELETE FROM reads WHERE conv_id = ?', [c.id]);
        await tx.run('DELETE FROM conversations WHERE id = ?', [c.id]);
      } else if (!rest.some((r) => r.mrole === 'admin')) {
        await tx.run("UPDATE conv_members SET mrole = 'admin' WHERE conv_id = ? AND user_id = ?", [c.id, rest[0].user_id]);
      }
    });
    return { ok: true };
  });

  add('POST', '/api/groups/:id/admins', true, async ({ user, params, body }) => {
    const c = await requireGroupAdmin(user, params.id);
    const r = await db.run("UPDATE conv_members SET mrole = 'admin' WHERE conv_id = ? AND user_id = ?", [c.id, String(body.userId || '')]);
    if (!r.changes) throw new HttpError(404, 'Bukan anggota.');
    return { ok: true };
  });

};
