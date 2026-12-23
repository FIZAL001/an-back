'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== dompet, Shop, kosmetik
  add('GET', '/api/wallet', true, async ({ user }) => {
    const tx = await db.all('SELECT amount, descr, ts FROM txns WHERE user_id = ? ORDER BY ts DESC LIMIT 50', [user.id]);
    const u = await db.get('SELECT coins FROM users WHERE id = ?', [user.id]);
    return { coins: u.coins, transactions: tx };
  });

  add('POST', '/api/wallet/claim-daily', true, async ({ user }) => {
    const base = parseInt(process.env.DAILY_COINS || '50', 10) || 50;
    let mult = (await perkMult(user.id, 'boostdaily')) * (rank(user) >= RANK.Sport ? 2 : 1);
    const amount = base * mult;
    const day = jakartaDay();
    const out = await db.tx(async (tx) => {
      const r = await tx.run('INSERT INTO claims (user_id, kind, day) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [user.id, 'daily', day]);
      if (!r.changes) return null;
      await credit(tx, user.id, amount, 'Klaim harian');
      return amount;
    });
    if (out === null) throw new HttpError(409, 'Klaim harian hari ini sudah diambil.');
    return { claimed: out, coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins };
  });

  add('GET', '/api/shop/items', true, async ({ user }) => {
    const perks = await db.all('SELECT pkey, until FROM perks WHERE user_id = ?', [user.id]);
    const live = new Map(perks.filter((p) => p.until === 0 || p.until > now()).map((p) => [p.pkey, p.until]));
    const out = [];
    for (const it of ITEMS) {
      const key = it.perk || it.key;
      out.push({ key: it.key, name: it.name, price: await price(it), kind: it.kind, days: it.days || 0, owned: it.kind === 'perk' || it.kind === 'boost' ? live.has(key) : false, until: it.kind === 'boost' && live.has(key) ? live.get(key) : 0 });
    }
    return { coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins, items: out };
  });

  add('POST', '/api/shop/buy', true, async ({ user, body }) => {
    if (!limit('buy:' + user.id, 20, 60 * 1000)) throw new HttpError(429, 'Terlalu cepat.');
    const it = BY_KEY.get(String(body.key || ''));
    if (!it) throw new HttpError(404, 'Item tidak ada.');
    const cost = await price(it);
    let newPhone = null;
    if (it.kind === 'number') {
      newPhone = normalizePhone(body.newPhone || '');
      if (!newPhone) throw new HttpError(400, 'Isi "newPhone" dengan nomor baru yang valid.');
    }
    if (it.kind === 'sport' && (user.role !== 'User')) throw new HttpError(400, 'Sport berwaktu hanya untuk akun User.');
    await db.tx(async (tx) => {
      if (it.kind === 'perk') {
        const ex = await tx.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [user.id, it.key]);
        if (ex && ex.until === 0) throw new HttpError(409, 'Item ini sudah kamu miliki.');
      }
      if (it.kind === 'bundle') {
        let all = true;
        for (const k of BUNDLE) {
          const ex = await tx.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [user.id, k]);
          if (!ex || ex.until !== 0) all = false;
        }
        if (all) throw new HttpError(409, 'Semua isi paket sudah kamu miliki.');
      }
      if (newPhone) {
        const taken = await tx.get('SELECT id FROM users WHERE phone = ?', [newPhone]);
        if (taken) throw new HttpError(409, 'Nomor itu sudah dipakai.');
      }
      await debit(tx, user.id, cost, 'Shop: ' + it.name);
      if (it.kind === 'perk') await grantPerk(tx, user.id, it.key, 0);
      else if (it.kind === 'boost') await grantPerk(tx, user.id, it.perk, it.days);
      else if (it.kind === 'sport') await grantPerk(tx, user.id, 'role_sport', it.days);
      else if (it.kind === 'bundle') for (const k of BUNDLE) await grantPerk(tx, user.id, k, 0);
      else if (it.kind === 'number') {
        try {
          await tx.run('UPDATE users SET phone = ? WHERE id = ?', [newPhone, user.id]);
        } catch (e) {
          if (isUniqueViolation(e)) throw new HttpError(409, 'Nomor itu sudah dipakai.');
          throw e;
        }
      }
    });
    return { ok: true, coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins };
  });

  async function allowedCosmetic(user, field, value) {
    if (typeof value !== 'string') throw new HttpError(400, `Nilai ${field} tidak valid.`);
    if (value === '') return;
    if (field === 'badge') {
      if (value.length > 8 || /[\u0000-\u001F<>]/.test(value)) throw new HttpError(400, 'Lencana tidak valid.');
      const packs = await db.all("SELECT pkey FROM perks WHERE user_id = ? AND pkey LIKE 'badgepack_%'", [user.id]);
      if (!(await hasPerk(user, 'badge')) && !packs.length) throw new HttpError(403, 'Belum punya Lencana. Beli di CHAT Shop.');
      return;
    }
    const sel = COSMETIC[field];
    const hx = HEX_BASE[field];
    if (sel) {
      if (sel.free.includes(value)) return;
      if (sel.base.includes(value) && (await hasPerk(user, sel.basePerk))) return;
      if (sel.extra.includes(value) && (await hasPerk(user, sel.extraPrefix + value))) return;
    } else if (hx) {
      const m = /^#([0-9a-fA-F]{6})$/.exec(value);
      if (!m) throw new HttpError(400, 'Warna harus berbentuk #RRGGBB.');
      const h = m[1].toLowerCase();
      if (hx.base.includes(h) && (await hasPerk(user, hx.basePerk))) return;
      if (hx.extra.includes(h) && (await hasPerk(user, hx.extraPrefix + h))) return;
    }
    throw new HttpError(403, 'Pilihan ini belum kamu miliki. Beli di CHAT Shop.');
  }

  const cosView = (c) => (c ? { bubble: c.bubble, wall: c.wall, nameColor: c.name_color, frame: c.frame, profBg: c.prof_bg, badge: c.badge } : { bubble: '', wall: '', nameColor: '', frame: '', profBg: '', badge: '' });

  add('GET', '/api/me/cosmetics', true, async ({ user }) => ({ cosmetics: cosView(await db.get('SELECT * FROM cosmetics WHERE user_id = ?', [user.id])) }));

  add('PATCH', '/api/me/cosmetics', true, async ({ user, body }) => {
    const map = { bubble: 'bubble', wall: 'wall', nameColor: 'name_color', frame: 'frame', profBg: 'prof_bg', badge: 'badge' };
    const sets = [];
    const vals = [];
    for (const f of Object.keys(map)) {
      if (body[f] === undefined) continue;
      await allowedCosmetic(user, f, body[f]);
      sets.push(`${map[f]} = ?`);
      vals.push(body[f]);
    }
    if (!sets.length) throw new HttpError(400, 'Tidak ada yang diubah.');
    await db.run('INSERT INTO cosmetics (user_id) VALUES (?) ON CONFLICT DO NOTHING', [user.id]);
    await db.run(`UPDATE cosmetics SET ${sets.join(', ')} WHERE user_id = ?`, [...vals, user.id]);
    return { cosmetics: cosView(await db.get('SELECT * FROM cosmetics WHERE user_id = ?', [user.id])) };
  });

};
