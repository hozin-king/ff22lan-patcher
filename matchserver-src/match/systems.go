package match

import (
	"log"
	"time"

	"ff22lan/matchserver/packet"
)

// Handler stubs for every routeMatch handler + every mode/system stepper.
// Each stub names the original function(s) it replaces; fill in per system.
// Full function inventory: inventory.go / INVENTORY.md.

type handler func(mt *Match, s *Session, p *packet.Packet)

func stub(name string) handler {
	return func(mt *Match, s *Session, p *packet.Packet) {
		log.Printf("[match %d] TODO %s cmd=%d len=%d", mt.ID, name, p.Cmd, len(p.Payload))
	}
}

var handlers = map[string]handler{
	// Combat / weapons (combat.go, fire.go, weapons.go, knockdown.go)
	"handleWeaponAction": stub("handleWeaponAction"), // 104 start fire
	"handleStopFire":     stub("handleStopFire"),     // 105
	"handleTakeDamage":   stub("handleTakeDamage"),   // 106 -> applyDamage/downOrKill
	"handleStartSniper":  stub("handleStartSniper"),  // 137
	"handleStopSniper":   stub("handleStopSniper"),   // 138
	"handleStartRescue":  stub("handleStartRescue"),  // 142 knockdown revive
	// Inventory / equip / loot (equip.go, loot.go, attachment.go, durability.go)
	"handleChangeHeldItem":    stub("handleChangeHeldItem"),    // 108
	"handlePickup":            stub("handlePickup"),            // 111
	"handleDrop":              stub("handleDrop"),              // 112
	"handleUseInventory":      stub("handleUseInventory"),      // 113 medkit/EP
	"handleTryUseInventory":   stub("handleTryUseInventory"),   // 131
	"handleEquip":             stub("handleEquip"),             // 119
	"handleEquipAttachment":   stub("handleEquipAttachment"),   // 122
	"handleUnequipAttachment": stub("handleUnequipAttachment"), // 123
	// Vehicle (vehicle.go)
	"handleGetOnVehicle":   stub("handleGetOnVehicle"),   // 125
	"handleGetOffVehicle":  stub("handleGetOffVehicle"),  // 126 (cmd unrecovered)
	"handleVehicleHit":     stub("handleVehicleHit"),     // 127? (cmd unrecovered)
	"handleUDPVehicleSync": stub("handleUDPVehicleSync"), // 1002
	// Gloo / shield (gloo.go, skills.go)
	"handlePlaceIcewall":     stub("handlePlaceIcewall"),     // 218
	"handleIcewallDamage":    stub("handleIcewallDamage"),    // 219
	"handlePhyxShieldDamage": stub("handlePhyxShieldDamage"), // 255/389
	"handleUseActiveSkill":   stub("handleUseActiveSkill"),   // 244
	"handleStopActiveSkill":  stub("handleStopActiveSkill"),  // 245
	// Movement / world interact
	"handleClientPos":            stub("handleClientPos"),            // 1001 movement sync
	"handleBREject":              stub("handleBREject"),              // 144 force-sync/eject
	"handleGetOnStrop":           stub("handleGetOnStrop"),           // 198
	"handleGetOffStrop":          stub("handleGetOffStrop"),          // 199
	"handleGetInCatapult":        stub("handleGetInCatapult"),        // 390
	"handleGetOutCatapult":       stub("handleGetOutCatapult"),       // 391 (cmd unrecovered)
	"handleStartCatapultFalling": stub("handleStartCatapultFalling"), // 392
	"handleSyncCatapult":         stub("handleSyncCatapult"),         // 1015
	"handleBattleFlagReq":        stub("handleBattleFlagReq"),        // 276
	"handleBRCrateInteract":      stub("handleBRCrateInteract"),      // cmd unrecovered
	// Social
	"handleEmote":           stub("handleEmote"),           // 369
	"handlePlayerQuit":      stub("handlePlayerQuit"),      // 191
	"handleManualChallenge": stub("handleManualChallenge"), // 280
	// CS economy (shop.go, purchase.go, economy.go)
	"handleCSPurchase": stub("handleCSPurchase"), // 408 (also 585 shop list buy)
	// Training (training.go, training_minigames.go) — incl. new dummy sessions
	"handleTrainingResetWeapons":  stub("handleTrainingResetWeapons"),  // 317
	"handleTrainingSocialMisc":    stub("handleTrainingSocialMisc"),    // 320/329/413/530/562
	"handleTrainingQuitZone":      stub("handleTrainingQuitZone"),      // 321
	"handleTrainingRequestAddInv": stub("handleTrainingRequestAddInv"), // 326
	"handleTrainingIntoPortal":    stub("handleTrainingIntoPortal"),    // 330
	"handleTrainingEnterShop":     stub("handleTrainingEnterShop"),     // 334
	"handleTrainingQuickBuy":      stub("handleTrainingQuickBuy"),      // 324/585/586?
	"handleTrainingAmmoBox":       stub("handleTrainingAmmoBox"),       // 255?
	"handleTrainingMusicElement":  stub("handleTrainingMusicElement"),  // 484
	"handleTrainingRange":         stub("handleTrainingRange"),         // 493/554/607/609
	"handleTrainingFerris":        stub("handleTrainingFerris"),        // 505
	"handleTrainingPetRacer":      stub("handleTrainingPetRacer"),      // 557/575
	"handleTrainingMusic":         stub("handleTrainingMusic"),         // 570
	"handleTrainingBoxing":        stub("handleTrainingBoxing"),        // 587/612
	"handleTrainingWheel":         stub("handleTrainingWheel"),         // 590/592
	"handleTrainingChat":          stub("handleTrainingChat"),          // 1020/1030 in-match chat
	"handleUnknown":               stub("handleUnknown"),               // default
}

// --- Mode steppers (original: advanceBattleRoyale, advancePhase,
// advanceLoneWolf, stepTraining, deathmatch) ---

func (mt *Match) stepBR(now time.Time) {
	// TODO battleroyale.go+br_bots.go+br_world_nav.go: plane/airship,
	// zone stages, airdrop waves, bot AI (loot/combat/nav/vehicle/gloo/
	// skill/squad-rescue), PRI/GRI stream, end check + settlement.
	// Plane/drop bot (jangan ulangi bug asli): bot naik pesawat
	// (physx=3, pos mengikuti jalur airline, vel=(end-start)/duration)
	// dan relayBRBots WAJIB menyiarkan bot onboard physx=3 seperti
	// manusia -- asli melewatinya sehingga bot tampak jatuh dari
	// langit saat eject. Eject physx=4 di jumpFrac sepanjang jalur
	// (bot setim mengikuti pemegang kendali), parasut physx=2 pada
	// <=72m di atas permukaan mendarat, mendarat physx=0.
}
func (mt *Match) stepCS(now time.Time) {
	// TODO round.go+cssync.go: Waiting->Prepare(buy)->Fight->Post phases,
	// GRI field3 gate, shop, scoreboard, bot fill (MATCH_CS_BOT), settlement.
}
func (mt *Match) stepTraining(now time.Time) {
	// TODO training.go: respawn, minigames, PRI/GRI, loadout/shop,
	// + NEW dummy sessions (original has none): spawn after addPlayer,
	// PlayerJoin/PRI broadcast, two-way damage, death/respawn, presets.
}
func (mt *Match) stepLoneWolf(now time.Time) {
	// TODO lonewolf.go: arena rounds, loadout, zone, settlement.
}
func (mt *Match) stepDeathmatch(now time.Time) {
	// TODO deathmatch.go.
}

// Settlement (results.go): write .result-<matchid>.json to ResultDir;
// Node watcher settles idempotently (match_results PK match+account).
func (mt *Match) publishResult() {
	log.Printf("[match %d] TODO publishResult (settlement)", mt.ID)
}

// Spectator/reconnect (observerjoin/switchobserve message builders,
// prepareBRBattleReconnect, takeover): TODO in session handling.
