'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== channel
  const chView = async (ch, user) => {
    const n = await db.get('SELECT COUNT(*) AS n FROM channel_follows WHERE channel_id = ?', [ch.id]);
    const f = await db.get('SELECT 1 AS x FROM channel_follows WHERE channel_id = ? AND user_id = ?', [ch.id, user.id]);
    return { id: ch.id, name: ch.name, description: ch.descr, ownerId: ch.owner_id, verified: !!ch.verified, official: !!ch.official, followers: n.n, following: !!f, invite: ch.owner_id === user.id || rank(user) >= RANK.Admin ? ch.invite : undefined, createdAt: ch.created_at };
  };
  const getChannel = async (id) => {
    const ch = await db.get('SELECT * FROM channels WHERE id = ?', [id]);
    if (!ch) throw new HttpError(404, 'Channel tidak ditemukan.');
    return ch;
  };

  add('POST', '/api/channels', true, async ({ user, body }) => {
    const name = cleanText(body.name, 40);
    if (!name) throw new HttpError(400, 'Nama channel 1 sampai 40 karakter.');
    const descr = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';
    const mine = await db.get('SELECT COUNT(*) AS n FROM channels WHERE owner_id = ?', [user.id]);
    if (mine.n >= (rank(user) >= RANK.Sport ? 20 : 5)) throw new HttpError(400, 'Batas jumlah channel tercapai.');
    const id = 'c_' + uid();
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO channels (id, name, descr, owner_id, verified, official, invite, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)', [id, name, descr, user.id, rand(10), now()]);
      await tx.run('INSERT INTO channel_follows (channel_id, user_id) VALUES (?, ?)', [id, user.id]);
    });
    return { status: 201, data: { channel: await chView(await getChannel(id), user) } };
  });

  add('GET', '/api/channels', true, async ({ user, query }) => {
    const filter = query.get('filter') || 'all';
    const q = (query.get('q') || '').trim().toLowerCase().slice(0, 40);
    let rows = await db.all('SELECT * FROM channels ORDER BY created_at DESC LIMIT 500');
    if (q) rows = rows.filter((c) => c.name.toLowerCase().includes(q));
    if (filter === 'official') rows = rows.filter((c) => c.official || c.verified);
    if (filter === 'owned') rows = rows.filter((c) => c.owner_id === user.id);
    let views = [];
    for (const c of rows.slice(0, 100)) views.push(await chView(c, user));
    if (filter === 'following') views = views.filter((v) => v.following);
    if (filter === 'popular') views.sort((a, b) => b.followers - a.followers);
    return { channels: views };
  });

  add('GET', '/api/channels/code/:code', true, async ({ user, params }) => {
    const ch = await db.get('SELECT * FROM channels WHERE invite = ?', [params.code]);
    if (!ch) throw new HttpError(404, 'Link channel tidak berlaku.');
    return { channel: await chView(ch, user) };
  });

  add('GET', '/api/channels/:id', true, async ({ user, params }) => ({ channel: await chView(await getChannel(params.id), user) }));

  add('POST', '/api/channels/:id/follow', true, async ({ user, params }) => {
    const ch = await getChannel(params.id);
    await db.run('INSERT INTO channel_follows (channel_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [ch.id, user.id]);
    return { channel: await chView(ch, user) };
  });
  add('DELETE', '/api/channels/:id/follow', true, async ({ user, params }) => {
    const ch = await getChannel(params.id);
    if (ch.owner_id === user.id) throw new HttpError(400, 'Pemilik tidak bisa berhenti mengikuti channelnya.');
    await db.run('DELETE FROM channel_follows WHERE channel_id = ? AND user_id = ?', [ch.id, user.id]);
    return { channel: await chView(ch, user) };
  });

  add('POST', '/api/channels/:id/verify', true, async ({ user, params, body }) => {
    need(user, 'Developer', 'Hanya Developer yang boleh memverifikasi channel.');
    const ch = await getChannel(params.id);
    await db.tx(async (tx) => {
      if (body.verified !== undefined) await tx.run('UPDATE channels SET verified = ? WHERE id = ?', [body.verified ? 1 : 0, ch.id]);
      if (body.official !== undefined) await tx.run('UPDATE channels SET official = ? WHERE id = ?', [body.official ? 1 : 0, ch.id]);
      await audit(tx, user.id, 'channel-verify', ch.name, JSON.stringify({ v: body.verified, o: body.official }));
    });
    return { channel: await chView(await getChannel(ch.id), user) };
  });

  const postView = async (p, user) => {
    const rx = await db.all('SELECT emoji, COUNT(*) AS n FROM post_reactions WHERE post_id = ? GROUP BY emoji', [p.id]);
    const mine = await db.get('SELECT emoji FROM post_reactions WHERE post_id = ? AND user_id = ?', [p.id, user.id]);
    const counts = {};
    for (const r of rx) counts[r.emoji] = r.n;
    return { id: p.id, channelId: p.channel_id, authorId: p.author_id, text: p.text, ts: p.ts, reactions: counts, myReaction: mine ? mine.emoji : '' };
  };

  add('GET', '/api/channels/:id/posts', true, async ({ user, params, query }) => {
    const ch = await getChannel(params.id);
    const before = parseInt(query.get('before') || '0', 10) || 0;
    const lim = Math.min(Math.max(parseInt(query.get('limit') || '30', 10) || 30, 1), 100);
    const rows = before
      ? await db.all('SELECT * FROM posts WHERE channel_id = ? AND ts < ? ORDER BY ts DESC LIMIT ?', [ch.id, before, lim])
      : await db.all('SELECT * FROM posts WHERE channel_id = ? ORDER BY ts DESC LIMIT ?', [ch.id, lim]);
    const out = [];
    for (const p of rows.reverse()) out.push(await postView(p, user));
    return { posts: out };
  });

  add('POST', '/api/channels/:id/posts', true, async ({ user, params, body }) => {
    if (!limit('post:' + user.id, 10, 60 * 1000)) throw new HttpError(429, 'Terlalu cepat memposting.');
    const ch = await getChannel(params.id);
    const ok = ch.owner_id === user.id || rank(user) >= RANK.Developer || (ch.official && rank(user) >= RANK.Admin);
    if (!ok) throw new HttpError(403, 'Hanya pemilik channel yang boleh memposting.');
    const text = cleanText(body.text, 4000);
    if (!text) throw new HttpError(400, 'Postingan kosong atau lebih dari 4000 karakter.');
    const id = uid();
    await db.run('INSERT INTO posts (id, channel_id, author_id, text, ts) VALUES (?, ?, ?, ?, ?)', [id, ch.id, user.id, text, now()]);
    return { status: 201, data: { post: await postView(await db.get('SELECT * FROM posts WHERE id = ?', [id]), user) } };
  });

  add('POST', '/api/posts/:id/react', true, async ({ user, params, body }) => {
    const p = await db.get('SELECT * FROM posts WHERE id = ?', [params.id]);
    if (!p) throw new HttpError(404, 'Postingan tidak ditemukan.');
    if (body.emoji === '' || body.emoji === null) await db.run('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ?', [p.id, user.id]);
    else {
      if (!emojiOk(body.emoji)) throw new HttpError(400, 'Emoji tidak valid.');
      await db.run('INSERT INTO post_reactions (post_id, user_id, emoji) VALUES (?, ?, ?) ON CONFLICT (post_id, user_id) DO UPDATE SET emoji = excluded.emoji', [p.id, user.id, body.emoji]);
    }
    return { post: await postView(p, user) };
  });

  add('DELETE', '/api/posts/:id', true, async ({ user, params }) => {
    const p = await db.get('SELECT * FROM posts WHERE id = ?', [params.id]);
    if (!p) throw new HttpError(404, 'Postingan tidak ditemukan.');
    if (p.author_id !== user.id && rank(user) < RANK.Derato) throw new HttpError(403, 'Tidak boleh menghapus postingan ini.');
    await db.tx(async (tx) => {
      await tx.run('DELETE FROM post_reactions WHERE post_id = ?', [p.id]);
      await tx.run('DELETE FROM posts WHERE id = ?', [p.id]);
      if (p.author_id !== user.id) await audit(tx, user.id, 'hapus-post', p.channel_id, 'moderasi');
    });
    return { ok: true };
  });

};
