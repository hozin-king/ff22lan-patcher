/**
 * ReadMail  (CSReadMailReq -> CSReadMailRes)
 *
 * Updates mail status (1 = read/claimed, 2 = deleted) and atomically grants any
 * unclaimed MailAttachment rewards to wallet & backpack.
 */

'use strict';

const { requireAccount } = require('./_shared');
const dummy = require('./_dummy');
const activity = require('./_dummy_activity');
const { getRepo } = require('../db/repo');
const {
  withAccountLock,
  grantRewards,
  publishWalletUpdate,
  publishBackpackItems,
  publishPlayerUpdated
} = require('./_economy');

async function handler(reqObj, ctx) {
  const sessionAccount = requireAccount(ctx);
  if (!sessionAccount) return {};

  const allMailIds = Array.isArray(reqObj && reqObj.mail_ids) ? reqObj.mail_ids.map((x) => Number(x)) : [];
  const status = reqObj && reqObj.status != null ? Number(reqObj.status) : 1;
  // FF22_DUMMY: dummy mail has no attachment; its read/deleted status is
  // stored on the caller. Real mail ids continue through the logic below.
  const mailIds = dummy.enabled()
    ? allMailIds.filter((id) => !activity.isDummyMailId(id))
    : allMailIds;
  if (dummy.enabled() && allMailIds.length !== mailIds.length) {
    if (activity.setDummyMailStatus(sessionAccount, allMailIds, status)) ctx.savePlayer();
    if (!mailIds.length) {
      return {
        rewards: { items: [], coins: 0, gems: 0, exps: 0, activeness: 0, accelerators: 0 },
        exchangedAwards: []
      };
    }
  }
  const idSet = new Set(mailIds);
  const uid = Number(sessionAccount.uid || sessionAccount.account_id);
  const repo = getRepo();

  return withAccountLock(uid, async () => {
    const account = (await repo.getById(uid)) || sessionAccount;
    const mails = Array.isArray(account.mails) ? account.mails : [];
    const totalGrant = { items: [], coins: 0, gems: 0, exps: 0 };
    const touchedIds = new Set();
    let changed = false;

    for (const mail of mails) {
      if (!mail || !idSet.has(Number(mail.mail_id))) continue;
      const prevStatus = Number(mail.status || 0);
      if (status === 1 && prevStatus === 0 && mail.attachment && mail.attachment.rewards) {
        const rw = mail.attachment.rewards;
        const res = grantRewards(account, {
          coins: rw.coins,
          gems: rw.gems,
          exps: rw.exps,
          items: rw.items
        });
        totalGrant.coins += res.awardData.coins;
        totalGrant.gems += res.awardData.gems;
        totalGrant.exps += res.awardData.exps;
        totalGrant.items.push(...res.awardData.items);
        for (const id of res.touchedItemIds) touchedIds.add(id);
      }
      if (prevStatus !== status) {
        mail.status = status;
        changed = true;
      }
    }

    if (status === 2 && mails.length) {
      account.mails = mails.filter((m) => Number(m && m.status) !== 2);
    }

    if (changed) {
      if (typeof ctx.savePlayer === 'function') {
        ctx.account = account;
        await repo.save(account);
      } else {
        await repo.save(account);
      }
      if (totalGrant.coins > 0 || totalGrant.gems > 0) {
        await publishWalletUpdate(account, ctx.logger);
      }
      if (touchedIds.size > 0) {
        await publishBackpackItems(account, [...touchedIds], ctx.logger);
      }
      await publishPlayerUpdated(uid, ctx.logger);
    }

    ctx.logger.info(
      `[mail] ReadMail uid=${uid} ids=${mailIds.length} status=${status} coins=+${totalGrant.coins} gems=+${totalGrant.gems} items=${totalGrant.items.length}`
    );

    return {
      rewards: {
        items: totalGrant.items,
        coins: totalGrant.coins,
        gems: totalGrant.gems,
        exps: totalGrant.exps,
        activeness: 0,
        accelerators: 0
      },
      exchangedAwards: []
    };
  });
}

module.exports = {
  endpoint: 'ReadMail',
  reqType: 'CSReadMailReq',
  resType: 'CSReadMailRes',
  handler
};
