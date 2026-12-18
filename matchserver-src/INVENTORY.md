# Inventaris lengkap matchserver asli

642 fungsi (main + libmadoka/match-server/*), 475328 byte kode, 103 berkas sumber asli (DWARF). Daftar mesin: `match/inventory.go`.

## Berkas sumber asli (layout rebuild mengikuti ini)

- `libmadoka/match-server/admin.go`
- `libmadoka/match-server/airdrop.go`
- `libmadoka/match-server/airship.go`
- `libmadoka/match-server/attachment.go`
- `libmadoka/match-server/battleflag.go`
- `libmadoka/match-server/battleroyale.go`
- `libmadoka/match-server/br_bot_drop.go`
- `libmadoka/match-server/br_bot_loot.go`
- `libmadoka/match-server/br_bot_styles.go`
- `libmadoka/match-server/br_bots.go`
- `libmadoka/match-server/br_world_nav.go`
- `libmadoka/match-server/bus/bus.go`
- `libmadoka/match-server/bus/pb/envelope.pb.go`
- `libmadoka/match-server/bus/pb/events.pb.go`
- `libmadoka/match-server/catapult.go`
- `libmadoka/match-server/combat.go`
- `libmadoka/match-server/config.go`
- `libmadoka/match-server/crypto/crc7.go`
- `libmadoka/match-server/crypto/tea.go`
- `libmadoka/match-server/cssync.go`
- `libmadoka/match-server/deathmatch.go`
- `libmadoka/match-server/durability.go`
- `libmadoka/match-server/economy.go`
- `libmadoka/match-server/emote.go`
- `libmadoka/match-server/ep.go`
- `libmadoka/match-server/equip.go`
- `libmadoka/match-server/fire.go`
- `libmadoka/match-server/fleet.go`
- `libmadoka/match-server/gloo.go`
- `libmadoka/match-server/grenade.go`
- `libmadoka/match-server/guard.go`
- `libmadoka/match-server/handlers.go`
- `libmadoka/match-server/knockdown.go`
- `libmadoka/match-server/lonewolf.go`
- `libmadoka/match-server/loot.go`
- `libmadoka/match-server/main.go`
- `libmadoka/match-server/manager.go`
- `libmadoka/match-server/manual.go`
- `libmadoka/match-server/match.go`
- `libmadoka/match-server/matchhandle.go`
- `libmadoka/match-server/matchsettings.go`
- `libmadoka/match-server/medkit.go`
- `libmadoka/match-server/message/airdrop.go`
- `libmadoka/match-server/message/airship.go`
- `libmadoka/match-server/message/attachment.go`
- `libmadoka/match-server/message/battleflag.go`
- `libmadoka/match-server/message/br.go`
- `libmadoka/match-server/message/catapult.go`
- `libmadoka/match-server/message/csshop.go`
- `libmadoka/match-server/message/death.go`
- `libmadoka/match-server/message/doaction.go`
- `libmadoka/match-server/message/emote.go`
- `libmadoka/match-server/message/equip.go`
- `libmadoka/match-server/message/hurt.go`
- `libmadoka/match-server/message/icewall.go`
- `libmadoka/match-server/message/ingamechat.go`
- `libmadoka/match-server/message/inventory.go`
- `libmadoka/match-server/message/joinreq.go`
- `libmadoka/match-server/message/knockdown.go`
- `libmadoka/match-server/message/loot.go`
- `libmadoka/match-server/message/matchend.go`
- `libmadoka/match-server/message/matchstart.go`
- `libmadoka/match-server/message/message.go`
- `libmadoka/match-server/message/movement.go`
- `libmadoka/match-server/message/observerjoin.go`
- `libmadoka/match-server/message/playerjoin.go`
- `libmadoka/match-server/message/playerquit.go`
- `libmadoka/match-server/message/regionactivities.go`
- `libmadoka/match-server/message/replication.go`
- `libmadoka/match-server/message/revive.go`
- `libmadoka/match-server/message/roundresult.go`
- `libmadoka/match-server/message/safezone.go`
- `libmadoka/match-server/message/shield.go`
- `libmadoka/match-server/message/showdamage.go`
- `libmadoka/match-server/message/skill.go`
- `libmadoka/match-server/message/strop.go`
- `libmadoka/match-server/message/switchobserve.go`
- `libmadoka/match-server/message/takedamage.go`
- `libmadoka/match-server/message/teleport.go`
- `libmadoka/match-server/message/timesync.go`
- `libmadoka/match-server/message/training.go`
- `libmadoka/match-server/message/vehicle.go`
- `libmadoka/match-server/message/zoneindex.go`
- `libmadoka/match-server/packet/packet.go`
- `libmadoka/match-server/player.go`
- `libmadoka/match-server/purchase.go`
- `libmadoka/match-server/results.go`
- `libmadoka/match-server/reuseport.go`
- `libmadoka/match-server/reuseport_linux.go`
- `libmadoka/match-server/round.go`
- `libmadoka/match-server/safezone.go`
- `libmadoka/match-server/session.go`
- `libmadoka/match-server/shop.go`
- `libmadoka/match-server/skills.go`
- `libmadoka/match-server/spawns.go`
- `libmadoka/match-server/strop.go`
- `libmadoka/match-server/token/jwt.go`
- `libmadoka/match-server/training.go`
- `libmadoka/match-server/training_minigames.go`
- `libmadoka/match-server/vehicle.go`
- `libmadoka/match-server/weapons.go`
- `libmadoka/match-server/world_bermuda.go`
- `libmadoka/match-server/writer.go`

## Fungsi per sistem (heuristik nama)

### Admin (1 fungsi, 176 B)

- `main.startAdminKick` @0x4dce80 (176 B)

### AirdropAirship (8 fungsi, 4288 B)

- `libmadoka/match-server/message.(*Writer).airdropStateItem` @0x4c95f0 (880 B)
- `libmadoka/match-server/message.(*Writer).airdropStateItem32` @0x4c9960 (432 B)
- `libmadoka/match-server/message.AirdropReenter` @0x4c9e10 (512 B)
- `libmadoka/match-server/message.AirdropStart` @0x4c9b10 (464 B)
- `libmadoka/match-server/message.UDPAirdropState` @0x4c9ce0 (304 B)
- `libmadoka/match-server/message.UDPZeppelinDropState` @0x4ca580 (304 B)
- `libmadoka/match-server/message.UDPZeppelinState` @0x4ca310 (624 B)
- `libmadoka/match-server/message.ZeppelinNextPos` @0x4ca010 (768 B)

### BRBotAI (44 fungsi, 61584 B)

- `main.(*Match).brBotCombatMovement` @0x4eadf0 (2096 B)
- `main.(*Match).brBotDrivePosition` @0x4f1760 (640 B)
- `main.(*Match).brBotExposedToEnemy` @0x4f2680 (528 B)
- `main.(*Match).brBotIsSquadRescuer` @0x4eb620 (624 B)
- `main.(*Match).brBotLootTarget` @0x4e9d00 (1392 B)
- `main.(*Match).brBotPRIEntity` @0x501e30 (560 B)
- `main.(*Match).brBotSideStep` @0x4ead20 (208 B)
- `main.(*Match).brBotSquadPressure` @0x4eabc0 (352 B)
- `main.(*Match).brBotZoneGoal` @0x4f04e0 (736 B)
- `main.(*Match).dropBRBotDeathLoot` @0x4ef5f0 (1776 B)
- `main.(*Match).enterBRBotVehicle` @0x4f13c0 (928 B)
- `main.(*Match).equipBRBotWeapon` @0x4ede60 (2304 B)
- `main.(*Match).escapeBRBotGloo` @0x4f2d40 (976 B)
- `main.(*Match).exitBRBotVehicle` @0x4f0d60 (1632 B)
- `main.(*Match).findBRBotTarget` @0x4f4860 (720 B)
- `main.(*Match).finishBRBotSkill` @0x4f3e10 (688 B)
- `main.(*Match).moveBRBotOnGround` @0x4f3110 (624 B)
- `main.(*Match).notifyBRBotAttacked` @0x4f24b0 (464 B)
- `main.(*Match).prepareBRBotsForPlane` @0x4ed8f0 (1392 B)
- `main.(*Match).relayBRBots` @0x4f9d50 (3104 B)
- `main.(*Match).retireOneBRBot` @0x4ecbe0 (704 B)
- `main.(*Match).selectBRBotActiveWeapon` @0x4ee760 (672 B)
- `main.(*Match).sendBRBotEquipsTo` @0x4ec7f0 (1008 B)
- `main.(*Match).sendBRBotJoinsTo` @0x4ec5e0 (528 B)
- `main.(*Match).spaceBRBotDrop` @0x4e9020 (1088 B)
- `main.(*Match).spawnBRBots` @0x4eb890 (3408 B)
- `main.(*Match).startBRBotSkill` @0x4f3970 (1184 B)
- `main.(*Match).stepBRBotDrop` @0x4e9460 (720 B)
- `main.(*Match).stepBRBotLocomotion` @0x4f3520 (1104 B)
- `main.(*Match).stepBRBotVehicle` @0x4f19e0 (2000 B)
- `main.(*Match).stepBRBots` @0x4f4b30 (21024 B)
- `main.(*Match).stopBRBotCombat` @0x4f4250 (240 B)
- `main.(*Match).stopBRBotFire` @0x4f40c0 (400 B)
- `main.(*Match).syncBRBotFireVisuals` @0x4f4340 (1312 B)
- `main.(*brBot).aimTowards` @0x4f3380 (416 B)
- `main.(*brBot).brBotLootValue` @0x4e9a10 (752 B)
- `main.(*brBot).brBotNeedsMedkit` @0x4e9730 (224 B)
- `main.(*brBot).brBotReadyToFight` @0x4e9810 (512 B)
- `main.(*brBot).startBurst` @0x4eaa70 (336 B)
- `main.(*brBot).wantsBRBotFight` @0x4ea3d0 (336 B)
- `main.brBotLandingSurface` @0x4e87a0 (336 B)
- `main.brBotWeaponDamage` @0x4ea850 (544 B)
- `main.brBotWeaponRange` @0x4ea520 (816 B)
- `main.defaultBRBotTarget` @0x501560 (176 B)

### BattleRoyale (81 fungsi, 75824 B)

- `libmadoka/match-server/message.BRGRI` @0x4cacb0 (112 B)
- `main.(*Match).advanceBattleRoyale` @0x4e5060 (736 B)
- `main.(*Match).battleRoyaleZoneGeometry` @0x4e3540 (256 B)
- `main.(*Match).brAirtransportParams` @0x4e2d10 (400 B)
- `main.(*Match).brAliveTeamStats` @0x4e6990 (768 B)
- `main.(*Match).brArmedDrop` @0x4e88f0 (1840 B)
- `main.(*Match).brCanReachPickup` @0x4ea270 (144 B)
- `main.(*Match).brCurrentPlanePos` @0x4e2f40 (336 B)
- `main.(*Match).brDropSpawnForSlot` @0x4e3090 (400 B)
- `main.(*Match).brEjectFromCollider` @0x4fde60 (592 B)
- `main.(*Match).brFindCoverPoint` @0x4fefb0 (816 B)
- `main.(*Match).brFindPath` @0x4fe410 (2976 B)
- `main.(*Match).brGroundY` @0x4fc610 (128 B)
- `main.(*Match).brGroundYFrom` @0x4fc690 (128 B)
- `main.(*Match).brHumanVulnerable` @0x4e4e70 (496 B)
- `main.(*Match).brIsLastHumanOpposition` @0x4e6790 (512 B)
- `main.(*Match).brPlaneFacing` @0x4e2ea0 (160 B)
- `main.(*Match).brPointBlockedExceptWall` @0x4fc710 (1568 B)
- `main.(*Match).brSegmentBlocked` @0x4fceb0 (1104 B)
- `main.(*Match).brSlideMove` @0x4fdbe0 (640 B)
- `main.(*Match).brTerrainBlocked` @0x4fcd30 (384 B)
- `main.(*Match).brTickAt` @0x4df270 (288 B)
- `main.(*Match).brTraceWalkExceptWall` @0x4fd960 (480 B)
- `main.(*Match).brWalkConnects` @0x4fdb40 (160 B)
- `main.(*Match).brWalkSegmentBlocked` @0x4fd300 (544 B)
- `main.(*Match).brWallBetween` @0x4fd520 (448 B)
- `main.(*Match).broadcastBRGRI` @0x4e8640 (352 B)
- `main.(*Match).broadcastBRVehiclePose` @0x4f21b0 (768 B)
- `main.(*Match).broadcastBattleRoyaleZoneTo` @0x4e57b0 (1104 B)
- `main.(*Match).broadcastWallsPRI` @0x50ee30 (944 B)
- `main.(*Match).broadcastZoneIndex` @0x51b720 (1024 B)
- `main.(*Match).checkBattleRoyaleEnd` @0x4e6c90 (816 B)
- `main.(*Match).dropBattleRoyaleInventory` @0x5084a0 (992 B)
- `main.(*Match).ejectBRPlayer` @0x4e48c0 (880 B)
- `main.(*Match).flushBroadcast` @0x513ae0 (624 B)
- `main.(*Match).handleBRCrateInteract` @0x4e0ce0 (256 B)
- `main.(*Match).handleBREject` @0x4e4780 (320 B)
- `main.(*Match).initBRVehicles` @0x539920 (1184 B)
- `main.(*Match).launchBRAirship` @0x4e0de0 (1424 B)
- `main.(*Match).launchBattleRoyalePlane` @0x4e3940 (1568 B)
- `main.(*Match).lootBRContainerForBot` @0x4eea00 (3056 B)
- `main.(*Match).markBRSceneReady` @0x4e3f60 (1024 B)
- `main.(*Match).onBRAirdropLanded` @0x4dde80 (608 B)
- `main.(*Match).onBRClientPos` @0x4e4360 (1056 B)
- `main.(*Match).openBRZeppelinDrop` @0x4e0b20 (448 B)
- `main.(*Match).pickBRDropPoint` @0x4de490 (528 B)
- `main.(*Match).pickBRDropTarget` @0x4ecf00 (2544 B)
- `main.(*Match).pickBRRoamSpot` @0x4f0180 (864 B)
- `main.(*Match).prepareBRBattleReconnect` @0x4e3220 (800 B)
- `main.(*Match).recordBRPlaceOnDeath` @0x507e90 (464 B)
- `main.(*Match).seedBattleRoyaleWorld` @0x4e6fc0 (3552 B)
- `main.(*Match).spawnBRAirdropWave` @0x4ddaf0 (912 B)
- `main.(*Match).spawnBRDeadBox` @0x508060 (1088 B)
- `main.(*Match).startBattleRoyaleLifecycle` @0x4e3640 (768 B)
- `main.(*Match).startBattleRoyaleZone` @0x4e55e0 (464 B)
- `main.(*Match).stepBRAirdrops` @0x4dd200 (2288 B)
- `main.(*Match).stepBRAirship` @0x4df390 (3808 B)
- `main.(*Match).stepBRAirshipDrops` @0x4e0270 (2224 B)
- `main.(*Match).stepBattleRoyaleFlight` @0x4e4c30 (576 B)
- `main.(*Match).stepBattleRoyaleTimer` @0x4e83f0 (592 B)
- `main.(*Match).stepBattleRoyaleZone` @0x4e5c00 (2960 B)
- `main.(*Match).streamBRAirdropsTo` @0x4de0e0 (944 B)
- `main.(*Match).streamBRAirshipTo` @0x4e1370 (1312 B)
- `main.(*Match).streamBRVehiclesTo` @0x539dc0 (2272 B)
- `main.(*Match).streamBattleRoyaleLootTo` @0x4e7da0 (1616 B)
- `main.(*brColliderOBB).floorHeights` @0x4fb810 (432 B)
- `main.(*brColliderOBB).intersectsRay3D` @0x4fbb50 (224 B)
- `main.(*brColliderOBB).segmentRange2D` @0x4fb9c0 (400 B)
- `main.(*brNavGrid).pointBlocked` @0x4fbc30 (608 B)
- `main.(*brNavGrid).segmentBlocked3D` @0x4fbe90 (960 B)
- `main.(*brWorldColliderSet).brWalkSurface` @0x4fd6e0 (640 B)
- `main.(*brWorldColliderSet).surfaceY` @0x4fc380 (656 B)
- `main.(*brWorldColliderSet).waitingGroundY` @0x4fb2f0 (1040 B)
- `main.(*brWorldColliderSet).waitingWalkableSurface` @0x4fb700 (272 B)
- `main.(*brWorldData).groundY` @0x53d5c0 (464 B)
- `main.(*session).broadcastEquipDiff` @0x50c8e0 (1680 B)
- `main.(*session).broadcastZone` @0x528cd0 (128 B)
- `main.(*session).giveBattleRoyaleLoadout` @0x504070 (2464 B)
- `main.brPathDistance` @0x4fe3a0 (112 B)
- `main.busyBRDrop` @0x4ea300 (208 B)
- `main.initBRHotspots` @0x4ecea0 (96 B)

### Bus (126 fungsi, 14128 B)

- `libmadoka/match-server/bus.(*Bus).Get` @0x4c9120 (432 B)
- `libmadoka/match-server/bus.(*Bus).Publish` @0x4c8a40 (448 B)
- `libmadoka/match-server/bus.(*Bus).RegisterServer` @0x4c92d0 (208 B)
- `libmadoka/match-server/bus.(*Bus).SubscribePS` @0x4c9010 (272 B)
- `libmadoka/match-server/bus.(*Bus).drain` @0x4c8c00 (1040 B)
- `libmadoka/match-server/bus.(*Bus).wrap` @0x4c88a0 (416 B)
- `libmadoka/match-server/bus.New` @0x4c8500 (928 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).Descriptor` @0x4c75b0 (128 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).GetAffectedAccountId` @0x4c7670 (32 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).GetChange` @0x4c7650 (32 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).GetClanId` @0x4c7630 (32 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).GetMemberIds` @0x4c7690 (48 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).ProtoMessage` @0x4c74f0 (16 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).ProtoReflect` @0x4c7500 (176 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).Reset` @0x4c73f0 (176 B)
- `libmadoka/match-server/bus/pb.(*ClanUpdated).String` @0x4c74a0 (80 B)
- `libmadoka/match-server/bus/pb.(*Envelope).Descriptor` @0x4c5510 (112 B)
- `libmadoka/match-server/bus/pb.(*Envelope).GetCorrelationId` @0x4c55c0 (32 B)
- `libmadoka/match-server/bus/pb.(*Envelope).GetPayload` @0x4c5600 (48 B)
- `libmadoka/match-server/bus/pb.(*Envelope).GetSource` @0x4c55a0 (32 B)
- `libmadoka/match-server/bus/pb.(*Envelope).GetTsUnixMs` @0x4c55e0 (32 B)
- `libmadoka/match-server/bus/pb.(*Envelope).GetType` @0x4c5580 (32 B)
- `libmadoka/match-server/bus/pb.(*Envelope).ProtoMessage` @0x4c5460 (16 B)
- `libmadoka/match-server/bus/pb.(*Envelope).ProtoReflect` @0x4c5470 (160 B)
- `libmadoka/match-server/bus/pb.(*Envelope).Reset` @0x4c5360 (176 B)
- `libmadoka/match-server/bus/pb.(*Envelope).String` @0x4c5410 (80 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).Descriptor` @0x4c7330 (128 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).GetAdderAccountId` @0x4c73b0 (32 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).GetConfirmerAccountId` @0x4c73d0 (32 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).ProtoMessage` @0x4c7270 (16 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).ProtoReflect` @0x4c7280 (176 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).Reset` @0x4c7180 (160 B)
- `libmadoka/match-server/bus/pb.(*FriendConfirmed).String` @0x4c7220 (80 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).Descriptor` @0x4c70a0 (128 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).GetAdderAccountId` @0x4c7140 (32 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).GetAdderNickname` @0x4c7160 (32 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).GetTargetAccountId` @0x4c7120 (32 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).ProtoMessage` @0x4c6fe0 (16 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).ProtoReflect` @0x4c6ff0 (176 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).Reset` @0x4c6ee0 (176 B)
- `libmadoka/match-server/bus/pb.(*FriendRequest).String` @0x4c6f90 (80 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).Descriptor` @0x4c7dc0 (128 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).GetCmd` @0x4c7e80 (32 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).GetContent` @0x4c7ea0 (48 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).GetProtocol` @0x4c7e60 (32 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).GetTargetAccountId` @0x4c7e40 (32 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).ProtoMessage` @0x4c7d00 (16 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).ProtoReflect` @0x4c7d10 (176 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).Reset` @0x4c7c00 (176 B)
- `libmadoka/match-server/bus/pb.(*GatewayPush).String` @0x4c7cb0 (80 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).Descriptor` @0x4c6dd0 (128 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).GetAttachments` @0x4c6eb0 (48 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).GetKind` @0x4c6e90 (32 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).GetMailId` @0x4c6e70 (32 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).GetTargetAccountId` @0x4c6e50 (32 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).ProtoMessage` @0x4c6d10 (16 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).ProtoReflect` @0x4c6d20 (176 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).Reset` @0x4c6c10 (176 B)
- `libmadoka/match-server/bus/pb.(*MailReceived).String` @0x4c6cc0 (80 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).Descriptor` @0x4c5f30 (128 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetCity` @0x4c6080 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetGameMode` @0x4c6020 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetMapId` @0x4c6060 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetMatchId` @0x4c5fb0 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetMatchMode` @0x4c6040 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetRoster` @0x4c5ff0 (48 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).GetServerAddr` @0x4c5fd0 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).ProtoMessage` @0x4c5e70 (16 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).ProtoReflect` @0x4c5e80 (176 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).Reset` @0x4c5d60 (192 B)
- `libmadoka/match-server/bus/pb.(*MatchCreated).String` @0x4c5e20 (80 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).Descriptor` @0x4c6830 (128 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).GetDurationMs` @0x4c68f0 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).GetEndType` @0x4c6910 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).GetMatchId` @0x4c68b0 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).GetWinnerTeam` @0x4c68d0 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).ProtoMessage` @0x4c6770 (16 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).ProtoReflect` @0x4c6780 (176 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).Reset` @0x4c6670 (176 B)
- `libmadoka/match-server/bus/pb.(*MatchEnded).String` @0x4c6720 (80 B)
- `libmadoka/match-server/bus/pb.(*Ping).Descriptor` @0x4c5a30 (112 B)
- `libmadoka/match-server/bus/pb.(*Ping).GetFrom` @0x4c5aa0 (32 B)
- `libmadoka/match-server/bus/pb.(*Ping).GetNonce` @0x4c5ac0 (32 B)
- `libmadoka/match-server/bus/pb.(*Ping).GetNote` @0x4c5ae0 (32 B)
- `libmadoka/match-server/bus/pb.(*Ping).ProtoMessage` @0x4c5980 (16 B)
- `libmadoka/match-server/bus/pb.(*Ping).ProtoReflect` @0x4c5990 (160 B)
- `libmadoka/match-server/bus/pb.(*Ping).Reset` @0x4c5890 (160 B)
- `libmadoka/match-server/bus/pb.(*Ping).String` @0x4c5930 (80 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).Descriptor` @0x4c8090 (128 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).GetAccountId` @0x4c8110 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).GetChangedFields` @0x4c8150 (48 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).GetVersion` @0x4c8130 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).ProtoMessage` @0x4c7fd0 (16 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).ProtoReflect` @0x4c7fe0 (176 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).Reset` @0x4c7ed0 (176 B)
- `libmadoka/match-server/bus/pb.(*PlayerUpdated).String` @0x4c7f80 (80 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).Descriptor` @0x4c7880 (128 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).GetAccountId` @0x4c7900 (32 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).GetNode` @0x4c7940 (32 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).GetState` @0x4c7920 (32 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).GetTsUnixMs` @0x4c7960 (32 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).ProtoMessage` @0x4c77c0 (16 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).ProtoReflect` @0x4c77d0 (176 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).Reset` @0x4c76c0 (176 B)
- `libmadoka/match-server/bus/pb.(*PresenceChanged).String` @0x4c7770 (80 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).Descriptor` @0x4c5cb0 (112 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).GetAccountId` @0x4c5d20 (32 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).GetTeam` @0x4c5d40 (32 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).ProtoMessage` @0x4c5bf0 (16 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).ProtoReflect` @0x4c5c00 (176 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).Reset` @0x4c5b00 (160 B)
- `libmadoka/match-server/bus/pb.(*RosterSlot).String` @0x4c5ba0 (80 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).Descriptor` @0x4c7b40 (128 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).GetAccountId` @0x4c7bc0 (32 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).GetReason` @0x4c7be0 (32 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).ProtoMessage` @0x4c7a80 (16 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).ProtoReflect` @0x4c7a90 (176 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).Reset` @0x4c7980 (176 B)
- `libmadoka/match-server/bus/pb.(*SessionRevoke).String` @0x4c7a30 (80 B)
- `libmadoka/match-server/bus/pb.file_envelope_proto_init` @0x4c56e0 (432 B)
- `libmadoka/match-server/bus/pb.file_envelope_proto_rawDescGZIP` @0x4c5630 (112 B)
- `libmadoka/match-server/bus/pb.file_events_proto_init` @0x4c8230 (432 B)
- `libmadoka/match-server/bus/pb.file_events_proto_rawDescGZIP` @0x4c8180 (112 B)
- `libmadoka/match-server/bus/pb.init` @0x4c52a0 (192 B)
- `libmadoka/match-server/bus/pb.init.0` @0x4c56a0 (64 B)
- `libmadoka/match-server/bus/pb.init.1` @0x4c81f0 (64 B)

### CatapultStrop (11 fungsi, 8416 B)

- `libmadoka/match-server/message.CatapultLaunch` @0x4cae50 (432 B)
- `libmadoka/match-server/message.ParseCatapultSync` @0x4cad20 (304 B)
- `main.(*Match).forceLeaveCatapult` @0x500420 (592 B)
- `main.(*Match).forceLeaveStrop` @0x52cac0 (784 B)
- `main.(*session).handleGetInCatapult` @0x4ff390 (2256 B)
- `main.(*session).handleGetOffStrop` @0x52c780 (832 B)
- `main.(*session).handleGetOnStrop` @0x52c360 (1056 B)
- `main.(*session).handleGetOutCatapult` @0x4ffc60 (576 B)
- `main.(*session).handleStartCatapultFalling` @0x4ffea0 (896 B)
- `main.(*session).handleSyncCatapult` @0x500220 (512 B)
- `main.defaultCatapultForward` @0x4ff2e0 (176 B)

### ClashSquad (6 fungsi, 6336 B)

- `libmadoka/match-server/message.CSShop` @0x4cb000 (960 B)
- `main.(*Match).allocSlot` @0x519d50 (544 B)
- `main.(*session).handleCSPurchase` @0x525460 (3760 B)
- `main.(*session).sendCSShop` @0x5057d0 (400 B)
- `main.csArena.spawnFor` @0x52c150 (256 B)
- `main.newCSVReader` @0x53c270 (416 B)

### Config (1 fungsi, 1792 B)

- `main.loadConfig` @0x500b70 (1792 B)

### Crypto (5 fungsi, 3104 B)

- `libmadoka/match-server/crypto.TeaDecrypt` @0x4d5e20 (1488 B)
- `libmadoka/match-server/crypto.TeaEncrypt` @0x4d5ac0 (864 B)
- `libmadoka/match-server/crypto.init.0` @0x4d57d0 (144 B)
- `libmadoka/match-server/crypto.teaDecryptECB` @0x4d5990 (304 B)
- `libmadoka/match-server/crypto.teaEncryptECB` @0x4d5860 (304 B)

### EconomyShop (2 fungsi, 2896 B)

- `main.(*Match).startBuyPhase` @0x51fb00 (336 B)
- `main.(*session).addPurchasedItem` @0x5265c0 (2560 B)

### Emote (1 fungsi, 960 B)

- `main.(*session).handleEmote` @0x50aed0 (960 B)

### EquipInventory (15 fungsi, 21568 B)

- `libmadoka/match-server/message.(*Writer).pickupInventory` @0x4cd7a0 (800 B)
- `libmadoka/match-server/message.AddPickup` @0x4cdac0 (704 B)
- `libmadoka/match-server/message.SyncInventoryWithCapacity` @0x4cc870 (1536 B)
- `main.(*session).currentInventorySyncWithBag` @0x504a10 (880 B)
- `main.(*session).dropOverriddenAfterEquip` @0x5139f0 (240 B)
- `main.(*session).handleEquip` @0x50b4e0 (4224 B)
- `main.(*session).handleEquipAttachment` @0x4e2130 (160 B)
- `main.(*session).handlePickup` @0x515650 (8800 B)
- `main.(*session).handleTryUseInventory` @0x5239d0 (608 B)
- `main.(*session).handleUnequipAttachment` @0x4e21d0 (160 B)
- `main.(*session).handleUseInventory` @0x523ea0 (736 B)
- `main.(*session).pickupWeaponSlotFor` @0x5154d0 (384 B)
- `main.(*session).removeEquippedSlotItem` @0x5318d0 (752 B)
- `main.(*session).resendEquipTo` @0x50c560 (896 B)
- `main.(*session).sendAttachEquips` @0x4e1ca0 (688 B)

### Fleet (1 fungsi, 240 B)

- `main.fleetHeartbeat` @0x50d640 (240 B)

### GlooWall (24 fungsi, 15376 B)

- `libmadoka/match-server/bus/pb.(*WalletChanged).Descriptor` @0x4c6af0 (128 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).GetAccountId` @0x4c6b70 (32 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).GetCoins` @0x4c6b90 (32 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).GetDelta` @0x4c6bd0 (32 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).GetGems` @0x4c6bb0 (32 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).GetReason` @0x4c6bf0 (32 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).ProtoMessage` @0x4c6a30 (16 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).ProtoReflect` @0x4c6a40 (176 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).Reset` @0x4c6930 (176 B)
- `libmadoka/match-server/bus/pb.(*WalletChanged).String` @0x4c69e0 (80 B)
- `libmadoka/match-server/message.(*Writer).iceWallState` @0x4cbca0 (1936 B)
- `libmadoka/match-server/message.ParsePlaceIcewallReq` @0x4cc530 (288 B)
- `libmadoka/match-server/message.ResyncIcewalls` @0x4cc430 (256 B)
- `main.(*Match).addBotWall` @0x50f1e0 (1824 B)
- `main.(*Match).hitWall` @0x50f900 (720 B)
- `main.(*Match).sweepWalls` @0x50eaf0 (832 B)
- `main.(*Match).tryPlaceBotGloo` @0x4f2890 (1200 B)
- `main.(*session).clearWalls` @0x50fbd0 (576 B)
- `main.(*session).handleIcewallDamage` @0x50e650 (1184 B)
- `main.(*session).handlePlaceIcewall` @0x50d730 (3872 B)
- `main.(*session).resyncWalls` @0x50fe10 (608 B)
- `main.(*session).resyncWalls-fm` @0x5411a0 (64 B)
- `main.(*session).resyncWallsPri` @0x502640 (976 B)
- `main.wallOBB` @0x4fc250 (304 B)

### Guard (1 fungsi, 736 B)

- `main.guardMaintenance` @0x510550 (736 B)

### KnockdownRevive (12 fungsi, 6560 B)

- `libmadoka/match-server/message.KnockDown` @0x4cd360 (592 B)
- `libmadoka/match-server/message.NotifyRevive` @0x4d1b60 (608 B)
- `libmadoka/match-server/message.RescueProgress` @0x4cd5b0 (496 B)
- `main.(*Match).completeRescue` @0x509b30 (608 B)
- `main.(*Match).damageKnocked` @0x506d90 (416 B)
- `main.(*Match).finalizeKnock` @0x507480 (752 B)
- `main.(*Match).knockPlayer` @0x507030 (1104 B)
- `main.(*Match).startRescue` @0x509540 (912 B)
- `main.(*Match).stepKnock` @0x508f30 (352 B)
- `main.(*Match).stepRescue` @0x5099d0 (352 B)
- `main.(*Match).stopRescue` @0x5098d0 (256 B)
- `main.(*session).handleStartRescue` @0x5128b0 (112 B)

### LoneWolf (4 fungsi, 1936 B)

- `main.(*Match).advanceLoneWolf` @0x513740 (688 B)
- `main.(*Match).startLoneWolfFight` @0x513430 (784 B)
- `main.(*Match).startLoneWolfLifecycle` @0x513320 (272 B)
- `main.loneWolfSpawn` @0x513260 (192 B)

### Loot (2 fungsi, 3536 B)

- `main.(*Match).spawnSupplyCrateLoot` @0x4de6a0 (3024 B)
- `main.(*session).weaponLoot` @0x5152d0 (512 B)

### Main (37 fungsi, 18480 B)

- `main.(*localFactory).create` @0x540f20 (240 B)
- `main.allowSource` @0x510070 (1248 B)
- `main.clampIntEnv` @0x501610 (176 B)
- `main.controlReusePort` @0x5281b0 (224 B)
- `main.faceToward` @0x52c250 (160 B)
- `main.flattenMoveBodyPitch` @0x5121b0 (96 B)
- `main.frameVar` @0x53e0d0 (320 B)
- `main.hostname` @0x501270 (80 B)
- `main.init` @0x4db930 (1792 B)
- `main.init.0` @0x53bfc0 (80 B)
- `main.kickAllAndExit` @0x518930 (576 B)
- `main.kickByAccount` @0x4dcf30 (720 B)
- `main.listenUDPMulti` @0x527fd0 (480 B)
- `main.loadTeleportTest` @0x5013e0 (384 B)
- `main.localFactory.create` @0x522fb0 (224 B)
- `main.main` @0x517b00 (1808 B)
- `main.map.init.0` @0x4dc030 (256 B)
- `main.map.init.1` @0x4dc130 (336 B)
- `main.map.init.2` @0x4dc280 (352 B)
- `main.map.init.3` @0x4dc3e0 (192 B)
- `main.map.init.4` @0x4dc4a0 (192 B)
- `main.map.init.5` @0x4dc560 (624 B)
- `main.map.init.6` @0x4dc7d0 (1328 B)
- `main.map.init.7` @0x4dcd00 (192 B)
- `main.map.init.8` @0x4dcdc0 (192 B)
- `main.parseInt` @0x53cb60 (128 B)
- `main.parseSemiInts` @0x53c820 (352 B)
- `main.parseSemiU32s` @0x53c980 (352 B)
- `main.parseU32` @0x53cae0 (128 B)
- `main.parseVec3` @0x5012c0 (288 B)
- `main.placeItem` @0x524f80 (1056 B)
- `main.priChunks` @0x5020a0 (1104 B)
- `main.reusePortSockets` @0x527f40 (144 B)
- `main.serve` @0x518210 (1824 B)
- `main.turnFaceMaxStep` @0x4f0950 (528 B)
- `main.watchStopFile` @0x518b70 (144 B)
- `main.yawByte` @0x5287d0 (160 B)

### MatchCore (57 fungsi, 51568 B)

- `main.(*Match).addPlayer` @0x51a1a0 (496 B)
- `main.(*Match).admit` @0x523190 (224 B)
- `main.(*Match).admitFirst` @0x51ad50 (2512 B)
- `main.(*Match).admitLater` @0x51c2d0 (4096 B)
- `main.(*Match).advancePhase` @0x520150 (1824 B)
- `main.(*Match).canAdmit` @0x523090 (240 B)
- `main.(*Match).clearAllFlags` @0x4e2a30 (736 B)
- `main.(*Match).creditDeath` @0x507770 (640 B)
- `main.(*Match).deathPos` @0x505f70 (256 B)
- `main.(*Match).downOrKill` @0x506f30 (256 B)
- `main.(*Match).emitDeath` @0x508880 (880 B)
- `main.(*Match).endFight` @0x520870 (1728 B)
- `main.(*Match).enterCancel` @0x51fc50 (256 B)
- `main.(*Match).enterPrepare` @0x51f6c0 (864 B)
- `main.(*Match).initHP` @0x500670 (720 B)
- `main.(*Match).joinMatchResPayload` @0x519c30 (288 B)
- `main.(*Match).killEntity` @0x507af0 (928 B)
- `main.(*Match).loadMatchSettings` @0x523270 (1888 B)
- `main.(*Match).manualEventsForPlayer` @0x5198c0 (880 B)
- `main.(*Match).matchEnd` @0x528570 (608 B)
- `main.(*Match).matchIDString` @0x527e00 (320 B)
- `main.(*Match).nextArena` @0x52be30 (800 B)
- `main.(*Match).phaseParam` @0x51f410 (288 B)
- `main.(*Match).pickWaitRoamSpot` @0x4f07c0 (400 B)
- `main.(*Match).postBannerEdge` @0x520f30 (1424 B)
- `main.(*Match).priChunks` @0x502060 (64 B)
- `main.(*Match).priEntities` @0x5016c0 (1904 B)
- `main.(*Match).priPayload` @0x5024f0 (336 B)
- `main.(*Match).recordManualItem` @0x519550 (560 B)
- `main.(*Match).removePlayer` @0x51a390 (1408 B)
- `main.(*Match).reseedJoinBurst` @0x51ec20 (2032 B)
- `main.(*Match).reserve` @0x523180 (16 B)
- `main.(*Match).respawnPlayer` @0x509320 (544 B)
- `main.(*Match).retireBot` @0x519f70 (560 B)
- `main.(*Match).run` @0x51d410 (2176 B)
- `main.(*Match).sendPull` @0x51f530 (400 B)
- `main.(*Match).sendVarAll` @0x51dc90 (672 B)
- `main.(*Match).sendVarPRIChunks` @0x51df30 (128 B)
- `main.(*Match).serverTick` @0x51e690 (96 B)
- `main.(*Match).setBotPathGoal` @0x4efce0 (656 B)
- `main.(*Match).setupMatch` @0x51bb20 (1968 B)
- `main.(*Match).spawnFallbackBot` @0x51fd50 (1024 B)
- `main.(*Match).startFight` @0x51fa20 (224 B)
- `main.(*Match).steerAlongBotPath` @0x4eff70 (528 B)
- `main.(*Match).stepFlags` @0x4e27b0 (640 B)
- `main.(*Match).stream` @0x51dfb0 (1392 B)
- `main.(*Match).streamClock` @0x51e520 (368 B)
- `main.(*Match).streamMovement` @0x51e870 (944 B)
- `main.(*Match).sweepDisconnects` @0x51a910 (1088 B)
- `main.(*Match).takeover` @0x521aa0 (5392 B)
- `main.(*Match).teamAlive` @0x512e00 (480 B)
- `main.(*Match).teamFellToZero` @0x5079f0 (256 B)
- `main.(*Match).tickAt` @0x51e6f0 (384 B)
- `main.(*MatchManager).join` @0x518f50 (576 B)
- `main.(*MatchManager).reap` @0x519310 (576 B)
- `main.(*MatchManager).register` @0x519190 (384 B)
- `main.computeMatchRankPoints` @0x526fc0 (240 B)

### Message (23 fungsi, 22656 B)

- `libmadoka/match-server/message.(*Writer).ogjkhjafnhb` @0x4cee80 (3328 B)
- `libmadoka/match-server/message.(*Writer).pkpamkedcdc` @0x4cfb80 (4096 B)
- `libmadoka/match-server/message.AttachmentChanged` @0x4ca6b0 (608 B)
- `libmadoka/match-server/message.BattleFlagSync` @0x4ca910 (928 B)
- `libmadoka/match-server/message.DoAction` @0x4cbab0 (496 B)
- `libmadoka/match-server/message.ExtractJWT` @0x4ccfc0 (320 B)
- `libmadoka/match-server/message.ForceTeleport` @0x4d2ec0 (1008 B)
- `libmadoka/match-server/message.ForceTeleportFull` @0x4d32b0 (384 B)
- `libmadoka/match-server/message.IsCompleteJWT` @0x4cd100 (176 B)
- `libmadoka/match-server/message.JoinMatchFinished` @0x4ce000 (256 B)
- `libmadoka/match-server/message.JoinMatchResWithMatchTime` @0x4ce100 (3456 B)
- `libmadoka/match-server/message.LastJWTField` @0x4cd1b0 (432 B)
- `libmadoka/match-server/message.MatchEnd` @0x4cdd80 (640 B)
- `libmadoka/match-server/message.PRIHPBlock` @0x4d19c0 (416 B)
- `libmadoka/match-server/message.PRIHealHP` @0x4d1810 (432 B)
- `libmadoka/match-server/message.ParseJoinMatchReq` @0x4cce70 (336 B)
- `libmadoka/match-server/message.PlayerDead` @0x4cb3c0 (1776 B)
- `libmadoka/match-server/message.PlayerJoin` @0x4d0b80 (432 B)
- `libmadoka/match-server/message.ReplicationBlock` @0x4d1400 (848 B)
- `libmadoka/match-server/message.SendInGameMessages` @0x4cc650 (544 B)
- `libmadoka/match-server/message.SyncRegionActivities` @0x4d0d30 (1168 B)
- `libmadoka/match-server/message.SyncRegionActivitiesDefault` @0x4d1380 (128 B)
- `libmadoka/match-server/message.resolveDefaultBillboardURL` @0x4d11c0 (448 B)

### Packet (3 fungsi, 2064 B)

- `libmadoka/match-server/packet.(*Packet).Encode` @0x4d6760 (1024 B)
- `libmadoka/match-server/packet.BuildAck` @0x4d6b60 (160 B)
- `libmadoka/match-server/packet.Decode` @0x4d63f0 (880 B)

### Player (3 fungsi, 3072 B)

- `main.botPlayer` @0x524380 (288 B)
- `main.choosePlayerSpawn` @0x5249c0 (1472 B)
- `main.resolvePlayer` @0x5244a0 (1312 B)

### SafeZone (6 fungsi, 4192 B)

- `libmadoka/match-server/message.SafeZoneChange` @0x4d1dc0 (992 B)
- `main.(*Match).startZone` @0x5214c0 (416 B)
- `main.(*Match).stepZone` @0x521660 (1088 B)
- `main.(*session).sendZone` @0x528d50 (784 B)
- `main.(*session).zoneGeometry` @0x528be0 (240 B)
- `main.pickNextZoneCenter` @0x4e5340 (672 B)

### Session (40 fungsi, 35616 B)

- `main.(*session).ack` @0x529060 (240 B)
- `main.(*session).bindPRIs` @0x505960 (1552 B)
- `main.(*session).dispatch` @0x518c00 (592 B)
- `main.(*session).dropToGround` @0x5146a0 (1840 B)
- `main.(*session).endHealChannel` @0x523c30 (416 B)
- `main.(*session).enqueue` @0x518e50 (256 B)
- `main.(*session).flush` @0x513d50 (608 B)
- `main.(*session).giveAmmoStacks` @0x5253a0 (192 B)
- `main.(*session).giveLoadout` @0x502a10 (4400 B)
- `main.(*session).giveWaitingRoomLoadout` @0x503b40 (1328 B)
- `main.(*session).handleBattleFlagReq` @0x4e2270 (1344 B)
- `main.(*session).handleChangeHeldItem` @0x500a40 (304 B)
- `main.(*session).handleClientPos` @0x512210 (944 B)
- `main.(*session).handleDrop` @0x5178b0 (592 B)
- `main.(*session).handleHello` @0x5113b0 (1088 B)
- `main.(*session).handleJoinMatchPost` @0x5117f0 (1040 B)
- `main.(*session).handleJoinMatchPrepare` @0x511c00 (448 B)
- `main.(*session).handleManualChallenge` @0x519780 (320 B)
- `main.(*session).handlePlayerQuit` @0x5125c0 (752 B)
- `main.(*session).handleStartSniper` @0x50d3a0 (336 B)
- `main.(*session).handleStopSniper` @0x50d4f0 (336 B)
- `main.(*session).handleUnknown` @0x512920 (400 B)
- `main.(*session).reissueLoadout` @0x5050d0 (1792 B)
- `main.(*session).removeTrackedItem` @0x514090 (1552 B)
- `main.(*session).resendAttachTo` @0x4e1f50 (480 B)
- `main.(*session).respawnBot` @0x528870 (880 B)
- `main.(*session).route` @0x510830 (288 B)
- `main.(*session).routeMatch` @0x510950 (2656 B)
- `main.(*session).sendMushroomCount` @0x526310 (688 B)
- `main.(*session).sendVar` @0x529150 (640 B)
- `main.(*session).startMatchLoop` @0x51d2d0 (320 B)
- `main.(*session).stepEP` @0x50b290 (592 B)
- `main.(*session).stepFiringExpiry` @0x50d1a0 (192 B)
- `main.(*session).stepHeal` @0x524180 (512 B)
- `main.(*session).stepHealChannel` @0x523dd0 (208 B)
- `main.(*session).syncArmor` @0x509f50 (3968 B)
- `main.(*session).trackItem` @0x513fb0 (224 B)
- `main.(*session).wearArmor` @0x509d90 (448 B)
- `main.findDuplicateSession` @0x512ab0 (416 B)
- `main.findMatchBySession` @0x512c50 (432 B)

### Settlement (23 fungsi, 5632 B)

- `libmadoka/match-server/bus/pb.(*MatchResult).Descriptor` @0x4c65a0 (128 B)
- `libmadoka/match-server/bus/pb.(*MatchResult).GetMatchId` @0x4c6620 (32 B)
- `libmadoka/match-server/bus/pb.(*MatchResult).GetPlayers` @0x4c6640 (48 B)
- `libmadoka/match-server/bus/pb.(*MatchResult).ProtoMessage` @0x4c64e0 (16 B)
- `libmadoka/match-server/bus/pb.(*MatchResult).ProtoReflect` @0x4c64f0 (176 B)
- `libmadoka/match-server/bus/pb.(*MatchResult).Reset` @0x4c63e0 (176 B)
- `libmadoka/match-server/bus/pb.(*MatchResult).String` @0x4c6490 (80 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).Descriptor` @0x4c6260 (128 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetAccountId` @0x4c62e0 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetCoins` @0x4c6300 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetDamage` @0x4c63c0 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetDeaths` @0x4c6340 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetKills` @0x4c6320 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetRankPoints` @0x4c6380 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetWin` @0x4c6360 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).GetXp` @0x4c63a0 (32 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).ProtoMessage` @0x4c61a0 (16 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).ProtoReflect` @0x4c61b0 (176 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).Reset` @0x4c60a0 (176 B)
- `libmadoka/match-server/bus/pb.(*PlayerResult).String` @0x4c6150 (80 B)
- `main.(*Match).publishResult` @0x5270b0 (2784 B)
- `main.(*session).roundResult` @0x528290 (736 B)
- `main.writeLocalResult` @0x527b90 (624 B)

### Shield (12 fungsi, 6480 B)

- `libmadoka/match-server/message.(*Writer).phyxShieldState` @0x4d21a0 (864 B)
- `libmadoka/match-server/message.AddPhyxShield` @0x4d2500 (272 B)
- `libmadoka/match-server/message.ResyncPhyxShield` @0x4d2610 (336 B)
- `main.(*Match).applyDamageToPhyxShield` @0x52bac0 (160 B)
- `main.(*Match).clearPhyxShields` @0x52b570 (784 B)
- `main.(*Match).removePhyxShieldByOwner` @0x52aed0 (1120 B)
- `main.(*Match).shieldBlocksAttack` @0x52bc50 (480 B)
- `main.(*Match).spawnChronoShieldAt` @0x52aae0 (1008 B)
- `main.(*Match).sweepPhyxShields` @0x52b330 (576 B)
- `main.(*session).handlePhyxShieldDamage` @0x52bb60 (240 B)
- `main.(*session).resyncPhyxShields` @0x52b880 (576 B)
- `main.(*session).resyncPhyxShields-fm` @0x5411e0 (64 B)

### Skill (7 fungsi, 6624 B)

- `libmadoka/match-server/message.SyncActiveSkillState` @0x4d2a30 (720 B)
- `main.(*session).finishActiveSkill` @0x529e10 (864 B)
- `main.(*session).handleStopActiveSkill` @0x529d60 (176 B)
- `main.(*session).handleUseActiveSkill` @0x5295c0 (1952 B)
- `main.(*session).resetSkill` @0x52a860 (640 B)
- `main.(*session).stepSkill` @0x52a170 (1776 B)
- `main.lookupActiveSkill` @0x5293d0 (496 B)

### Spawns (1 fungsi, 112 B)

- `main.socialIslandSpawn` @0x52c2f0 (112 B)

### Spectator (3 fungsi, 2336 B)

- `main.(*Match).repointSpectators` @0x508bf0 (832 B)
- `main.(*Match).spectateFor` @0x509090 (656 B)
- `main.(*session).kickObserverWheel` @0x504d80 (848 B)

### Token (2 fungsi, 2032 B)

- `libmadoka/match-server/token.Verify` @0x4d9c10 (1024 B)
- `main.(*session).prepareToken` @0x511dc0 (1008 B)

### Training (42 fungsi, 56112 B)

- `libmadoka/match-server/message.ParseTrainingQuickBuy` @0x4d39d0 (592 B)
- `libmadoka/match-server/message.TrainingBoxingJoinList` @0x4d3c20 (576 B)
- `libmadoka/match-server/message.TrainingExchangeShopList` @0x4d36d0 (768 B)
- `libmadoka/match-server/message.TrainingGRI` @0x4d1750 (192 B)
- `libmadoka/match-server/message.TrainingMusicScoreRes` @0x4d40a0 (640 B)
- `libmadoka/match-server/message.TrainingPetRacerSyncRes` @0x4d4320 (800 B)
- `libmadoka/match-server/message.TrainingShowShopList` @0x4d3430 (672 B)
- `libmadoka/match-server/message.TrainingWheelInfo` @0x4d3e60 (576 B)
- `main.(*Match).broadcastTrainingGRI` @0x52f230 (176 B)
- `main.(*Match).removeFromTraining` @0x52f030 (512 B)
- `main.(*Match).scheduleTrainingRespawn` @0x52d0a0 (480 B)
- `main.(*Match).stepTraining` @0x52d280 (928 B)
- `main.(*Match).trainingAllowDamage` @0x52cfa0 (256 B)
- `main.(*Match).trainingGRIPayload` @0x52cdd0 (464 B)
- `main.(*session).addTrainingAmmoItem` @0x531780 (336 B)
- `main.(*session).grantTrainingArmor` @0x530740 (1168 B)
- `main.(*session).grantTrainingAttachment` @0x530f50 (1056 B)
- `main.(*session).grantTrainingBag` @0x530bd0 (896 B)
- `main.(*session).grantTrainingItem` @0x52f9c0 (704 B)
- `main.(*session).grantTrainingStack` @0x531370 (1040 B)
- `main.(*session).grantTrainingWeapon` @0x52fc80 (2752 B)
- `main.(*session).handleTrainingAmmoBox` @0x52ecb0 (896 B)
- `main.(*session).handleTrainingBoxing` @0x533800 (7216 B)
- `main.(*session).handleTrainingChat` @0x539340 (1504 B)
- `main.(*session).handleTrainingEnterShop` @0x52e200 (1184 B)
- `main.(*session).handleTrainingFerris` @0x535b70 (3584 B)
- `main.(*session).handleTrainingIntoPortal` @0x531bc0 (1712 B)
- `main.(*session).handleTrainingMusic` @0x537610 (3312 B)
- `main.(*session).handleTrainingMusicElement` @0x538300 (480 B)
- `main.(*session).handleTrainingPetRacer` @0x538f50 (1008 B)
- `main.(*session).handleTrainingQuickBuy` @0x52f2e0 (1616 B)
- `main.(*session).handleTrainingQuitZone` @0x532270 (976 B)
- `main.(*session).handleTrainingRange` @0x536970 (3232 B)
- `main.(*session).handleTrainingRequestAddInv` @0x52e6a0 (1552 B)
- `main.(*session).handleTrainingResetWeapons` @0x52f930 (144 B)
- `main.(*session).handleTrainingSocialMisc` @0x5384e0 (2672 B)
- `main.(*session).handleTrainingWheel` @0x535430 (1856 B)
- `main.(*session).initTrainingLoadout` @0x52d620 (1456 B)
- `main.(*session).teleportTraining` @0x532640 (880 B)
- `main.(*trainingState).stepMinigames` @0x5329b0 (3664 B)
- `main.trainingItemCategory` @0x52dbd0 (480 B)
- `main.trainingShopEntries` @0x52ddb0 (1104 B)

### Vehicle (12 fungsi, 10144 B)

- `libmadoka/match-server/message.BuildUDPVehicleSync` @0x4d50c0 (512 B)
- `libmadoka/match-server/message.InitVehicleState` @0x4d4640 (1632 B)
- `libmadoka/match-server/message.ParseUDPVehicleSyncHeader` @0x4d4fa0 (288 B)
- `libmadoka/match-server/message.VehicleExplosion` @0x4d4ca0 (768 B)
- `main.(*Match).findNearbyFreeVehicle` @0x4f0b60 (512 B)
- `main.(*Match).releaseHumanVehicle` @0x53ba60 (528 B)
- `main.(*Match).vehicleHitTarget` @0x53b7a0 (560 B)
- `main.(*session).handleGetOffVehicle` @0x53ada0 (384 B)
- `main.(*session).handleGetOnVehicle` @0x53a6a0 (1792 B)
- `main.(*session).handleUDPVehicleSync` @0x53bc70 (848 B)
- `main.(*session).handleVehicleHit` @0x53af20 (2176 B)
- `main.vehicleNearImpact` @0x53b9d0 (144 B)

### WeaponsCombat (11 fungsi, 10272 B)

- `libmadoka/match-server/message.ShowDamage` @0x4d2760 (720 B)
- `libmadoka/match-server/message.TakeDamage` @0x4d2d00 (448 B)
- `main.(*Match).applyDamage` @0x506070 (3360 B)
- `main.(*Match).resolveKillWeapon` @0x512fe0 (640 B)
- `main.(*session).buildWeaponAttachments` @0x4e1890 (1040 B)
- `main.(*session).handleStopFire` @0x50d260 (320 B)
- `main.(*session).handleTakeDamage` @0x500940 (256 B)
- `main.(*session).handleWeaponAction` @0x50cf70 (560 B)
- `main.(*session).removeLoadoutWeapon` @0x514dd0 (1280 B)
- `main.buildWeaponSkinsMap` @0x53c010 (608 B)
- `main.parseWeaponTable` @0x53c410 (1040 B)

### WorldNav (11 fungsi, 6112 B)

- `main.(*navMinHeap).Len` @0x541010 (80 B)
- `main.(*navMinHeap).Less` @0x541060 (144 B)
- `main.(*navMinHeap).Pop` @0x4fe300 (160 B)
- `main.(*navMinHeap).Push` @0x4fe200 (256 B)
- `main.(*navMinHeap).Swap` @0x5410f0 (176 B)
- `main.buildNavGrid` @0x4fa970 (992 B)
- `main.mustLoadBermudaColliders` @0x4fad50 (1440 B)
- `main.mustLoadWorldBermuda` @0x53cbe0 (2528 B)
- `main.navMinHeap.Len` @0x4fe0b0 (16 B)
- `main.navMinHeap.Less` @0x4fe0c0 (144 B)
- `main.navMinHeap.Swap` @0x4fe150 (176 B)

### Writer (4 fungsi, 2368 B)

- `main.(*Writer).emit` @0x53da70 (1040 B)
- `main.(*Writer).retransmit` @0x53de80 (592 B)
- `main.(*Writer).run` @0x53d910 (352 B)
- `main.newWriter` @0x53d790 (384 B)
