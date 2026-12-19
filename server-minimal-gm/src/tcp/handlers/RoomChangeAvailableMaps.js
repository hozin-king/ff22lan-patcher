'use strict';

// ROOM / CHANGEAVAILABLEMAPS (subcmd 33 -> NTF 34).
// Klien 1.70 mengirim RoomChangeAvailableMapsReq {room_id,
// available_maps} sesudah pack map selesai diunduh selagi di room
// (descriptor tcp.RoomChangeAvailableMapsReq/Ntf, ERoom.Proto
// CHANGEAVAILABLEMAPS=33 / CHANGEAVAILABLEMAPS_NTF=34). Sebelumnya
// tidak ada handler di base maupun overlay: laporan dibuang,
// anggota lain/host tidak pernah tahu map baru terunduh, dan
// pilihan map room tidak pernah segar. Identik kedua varian.
const { EProtocol, ECustomRoom } = require('../protocol');
const rooms = require('../rooms');
const roommaps = require('../_roommaps');

async function handler(reqObj, ctx) {
  return rooms.runOp(ctx, async () => {
    roommaps.rememberDownloaded(ctx.account, reqObj && reqObj.available_maps);
    const { room, available_maps } = await rooms.changeAvailableMaps(ctx.account, reqObj || {});
    const ntf = {
      account_id: Number(ctx.account.uid),
      available_maps,
      room_id: room.id
    };
    rooms.broadcast(room, ctx.account.uid,
      ECustomRoom.CHANGEAVAILABLEMAPS_NTF,
      'tcp.RoomChangeAvailableMapsNtf', ntf);
    if (ctx.logger) {
      ctx.logger.info('[tcp] RoomChangeAvailableMaps uid=' + ctx.account.uid +
        ' room=' + room.id + ' available=[' + available_maps.join(',') +
        '] choices=[' + (room.map_choices || []).join(',') + '] map=' + room.map_id);
    }
    return ntf;
  });
}

module.exports = {
  protocol: EProtocol.ROOM,
  subcmd: ECustomRoom.CHANGEAVAILABLEMAPS, // 33
  resCmd: ECustomRoom.CHANGEAVAILABLEMAPS_NTF, // 34
  reqType: 'tcp.RoomChangeAvailableMapsReq',
  resType: 'tcp.RoomChangeAvailableMapsNtf',
  handler
};
