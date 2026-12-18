'use strict';

/**
 * Explicit handlers for the 10 lobby endpoints that returned an empty
 * generic stub (resBytes=0) in the device full log 18 Dec 2026, all
 * also logged as unknown reqType 'null'.  Recorded set (25 unknown
 * reqType total; the other 15 already had overlay/base handlers with
 * data -- overlay reqTypes fixed to 'Empty' where the overlay owns
 * the endpoint, base-owned ones remain recorded in server-patch
 * README):
 *
 *   GetAvatarAwakenTaskInfo, GetEPSubscriptionBonusStatus,
 *   GetInstallmentItems, GetChummyState, GetLimitedChestInfo,
 *   GetPayBundleWindowDesc, GetVipCardDescs, GetAccountSubscriptions,
 *   GetVipCardInfo, GetVipCardStoreInfo
 *
 * No catalogue data for VIP cards / subscriptions / chummy /
 * installment / limited chest / pay-bundle / awaken tasks exists in
 * the server data, so nothing is invented: each handler returns the
 * correctly shaped empty response for its proto type with a decodable
 * 'Empty' reqType (no more unknown-reqType warning, request body no
 * longer ignored).  Fill these from real catalogue data if it ever
 * lands in the server bundle.
 */

function tomorrowSecs() {
  const d = new Date();
  d.setHours(24, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

module.exports = {
  endpoints: [
    {
      endpoint: 'GetAvatarAwakenTaskInfo',
      reqType: 'Empty',
      resType: 'CSGetAvatarAwakenTaskInfoRes',
      handler: () => ({ awaken_task_info: [], refresh_count: [] })
    },
    {
      endpoint: 'GetEPSubscriptionBonusStatus',
      reqType: 'Empty',
      resType: 'Empty',
      handler: () => ({})
    },
    {
      endpoint: 'GetInstallmentItems',
      reqType: 'Empty',
      resType: 'CSGetInstallmentItemsRes',
      handler: () => ({ items: [] })
    },
    {
      endpoint: 'GetChummyState',
      reqType: 'Empty',
      resType: 'CSGetChummyStateRes',
      handler: () => ({ chummy_state: [] })
    },
    {
      endpoint: 'GetLimitedChestInfo',
      reqType: 'Empty',
      resType: 'CSGetLimitedChestInfoRes',
      handler: () => ({ limited_chest_info_list: [] })
    },
    {
      endpoint: 'GetPayBundleWindowDesc',
      reqType: 'Empty',
      resType: 'CSGetPayBundleWindowDescRes',
      handler: () => ({
        pay_bundle_windows: [],
        next_refresh_time: tomorrowSecs()
      })
    },
    {
      endpoint: 'GetVipCardDescs',
      reqType: 'Empty',
      resType: 'CSGetVipCardDescRes',
      handler: () => ({
        daily_awards: [],
        init_awards: [],
        descs: [],
        show_awards: [],
        rebates: []
      })
    },
    {
      endpoint: 'GetAccountSubscriptions',
      reqType: 'Empty',
      resType: 'CSGetAccountSubscriptionsRes',
      handler: () => ({ subscriptions: [] })
    },
    {
      endpoint: 'GetVipCardInfo',
      reqType: 'Empty',
      resType: 'CSGetAccountVipCardInfosRes',
      handler: () => ({ infos: [], purchase_infos: [] })
    },
    {
      endpoint: 'GetVipCardStoreInfo',
      reqType: 'Empty',
      resType: 'CSGetVipCardStoreInfoRes',
      handler: () => ({ infos: [] })
    }
  ]
};
