# Lib Voice YouMe Terpisah

Lib mandiri untuk voice chat YouMe (`libyoume_voice_engine.so`), terpisah
dari Universal Patcher dan server FF22LAN. Bisa dipakai APK mana pun yang
membawa `.so` itu.

## Isi
- `src/com/youme/voiceengine/api.java` — deklarasi JNI persis nama simbol
  `.so` (pengikatan berdasarkan nama, tanpa RegisterNatives). Tanda tangan
  dari classes.dex FF22LAN 1.70.
- `src/id/hozinking/youmevoice/VoiceClient.java` — API bersih:
  `init(appKey, appSecret, Region.SG)` → `join(userId, channelId)` →
  `setOpenMic(true/false)`, `setSpeakerOn(true/false)` → `leave()`.
  Jalur asli FF: region SG, role TALKER_FREE, tanpa token.
- `Region.java` — 20 region YouMe (CN..DXB, EXT, UNKNOWN, DEFAULT).
- `AccountInfo.java` + `AccountDirectory.java` — logika tampil nama/ID:
  label `Nama [Guild] (ID)`, daftar online-dulu, cari nama/ID/guild/region,
  daftar per region, jumlah online. Data diisi pemanggil; lib tidak
  mengarang nama/guild.
- `dist/youme-voice-lib.jar` dan `dist/youme-voice-lib.dex` — hasil build.

## Pakai
```java
VoiceClient voice = VoiceClient.create();          // muat libyoume_voice_engine.so
voice.setOwnAccount(new AccountInfo("12345678", "hozinking", "HOZIN", Region.SG, true));
voice.init(appKey, appSecret, Region.SG);          // kredensial dari pemanggil, tidak disimpan lib
voice.join("12345678", channelId);
voice.setOpenMic(true);
voice.setSpeakerOn(true);
String label = voice.displayName("12345678");      // hozinking [HOZIN] (12345678)
voice.leave();
```
Izin Android pemanggil: `RECORD_AUDIO`, `INTERNET`, `MODIFY_AUDIO_SETTINGS`.

## Build & tes
`./build.sh` — javac (JDK 17) → jar → tes runtime fake-native → dex (d8).
Tes membuktikan urutan init/join/mute/leave, label nama+ID, pencarian,
dan kredensial tidak masuk log. Belum uji perangkat: penerimaan MCU
YouMe hanya terbukti di dua HP dengan log SDK.
