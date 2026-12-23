'use strict';
const { HttpError, normalizePhone, cleanText, now } = require('../util');
const { isUniqueViolation } = require('../db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('../catalog');
const arcade = require('../arcade');
const makeShared = require('./_shared');

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;
  const { RANK, DAY, rank, rand, need, byPhone, audit, credit, debit, grantPerk, hasPerk, perkMult, price, jakartaDay, emojiOk, userBrief, applyReward } = makeShared(env);

  // =================================================================== arcade (hasil dari server)
  add('POST', '/api/arcade/spin', true, async ({ user, body }) => {
    if (!limit('spin:' + user.id, 30, 60 * 1000)) throw new HttpError(429, 'Terlalu cepat memutar.');
    const bet = body.bet;
    if (!Number.isInteger(bet) || bet < 100 || bet > 10000) throw new HttpError(400, 'Taruhan 100 sampai 10000 koin (bilangan bulat).');
    const s = arcade.spin();
    const payout = Math.floor(bet * s.mult);
    const coins = await db.tx(async (tx) => {
      await debit(tx, user.id, bet, 'Arcade slots: taruhan');
      if (payout > 0) await credit(tx, user.id, payout, 'Arcade slots: hadiah');
      return (await tx.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins;
    });
    return { reels: s.reels, multiplier: s.mult, bet, payout, coins };
  });

};
