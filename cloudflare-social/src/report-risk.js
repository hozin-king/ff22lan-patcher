'use strict';

/**
 * Skor risiko report (murni, tanpa I/O, bisa dites unit).
 *
 * Masukan hanya metadata: kategori alasan, bobot pelapor, kategori
 * sensor pesan (mis. "bullying:1"), dan hitungan riwayat target.
 * Isi pesan/catatan TIDAK pernah masuk ke sini atau ke log.
 *
 * Anti report palsu/massal:
 * - hanya pelapor UNIK yang dihitung, kontribusinya menurun
 *   (pelapor ke-5 dst hampir tidak menambah skor);
 * - bobot pelapor turun bila riwayat laporannya sering ditolak
 *   moderator (dismissed), naik bila sering terbukti (resolved);
 * - ledakan report serentak (koordinasi/massal) tanpa koroborasi
 *   sensor didiskon;
 * - auto mute/ban TIDAK cukup dari skor saja: wajib gerbang bukti
 *   (jumlah pelapor unik + koroborasi/riwayat), jadi satu report
 *   palsu atau serbuan akun baru tidak bisa membungkam orang.
 */

export const REPORT_CATEGORY_WEIGHT = {
  porn: 45, bullying: 40, phone: 32, link: 28,
  profanity: 22, spam: 22, other: 10
};

// Bobot kepercayaan pelapor 0.1..1.4 dari riwayat resolved/dismissed
// dan umur akun. Pelapor baru netral-rendah, bukan nol: korban baru
// tetap didengar, tapi serbuan akun baru tidak langsung dipercaya penuh.
export function reporterWeight({ resolved = 0, dismissed = 0, accountAgeMs = null } = {}) {
  const trust = (resolved + 1) / (resolved + dismissed + 2); // Laplace
  let weight = 0.4 + trust; // 0.4..1.4, netral ~0.9
  if (dismissed >= 5 && trust < 0.3) weight = 0.1; // terbukti sering palsu
  if (accountAgeMs != null && accountAgeMs >= 0) {
    if (accountAgeMs < 10 * 60 * 1000) weight *= 0.7;
    else if (accountAgeMs < 24 * 60 * 60 * 1000) weight *= 0.85;
  }
  return Math.round(Math.max(0.1, Math.min(1.4, weight)) * 100) / 100;
}

// Pelapor terbukti sering palsu: laporannya sendirian tidak boleh
// menyembunyikan pesan orang (tetap masuk antrean prioritas rendah).
export function reporterRestricted({ resolved = 0, dismissed = 0 } = {}) {
  const total = resolved + dismissed;
  return dismissed >= 5 && total > 0 && dismissed / total >= 0.7;
}

const REPORTER_STEP = [12, 10, 8, 5, 3]; // sesudah itu 1.5 per pelapor

export function computeReportRisk({
  reasons = [],
  reporters = [], // [{ weight, createdAt }] pelapor unik saja
  messageCategories = {}, // kategori sensor pesan, mis. { bullying: 1 }
  targetHistory = {} // { blocked, censored, resolvedReports, sanctions }
} = {}) {
  const codes = [];
  const validReasons = reasons.filter((r) => r in REPORT_CATEGORY_WEIGHT);
  const topReason = validReasons.sort(
    (a, b) => REPORT_CATEGORY_WEIGHT[b] - REPORT_CATEGORY_WEIGHT[a])[0] || 'other';
  let score = REPORT_CATEGORY_WEIGHT[topReason];
  codes.push('cat:' + topReason);
  if (new Set(validReasons).size > 1) { score += 3; codes.push('cat:multi'); }

  // Koroborasi: sensor otomatis sudah menandai pesan ini "***" pada
  // kategori yang sama dengan laporan -> bukti jauh lebih kuat.
  const corroborated = Number(messageCategories[topReason] || 0) > 0;
  const anyCensored = Object.values(messageCategories).some((v) => Number(v) > 0);
  if (corroborated) { score += 20; codes.push('corroborated'); }
  else if (anyCensored) { score += 8; codes.push('censored'); }

  // Kontribusi pelapor unik, menurun; ledakan serentak tanpa
  // koroborasi didiskon (pola report massal/koordinasi).
  const sorted = [...reporters].sort((a, b) => (b.weight || 0) - (a.weight || 0));
  const times = reporters.map((r) => Number(r.createdAt || 0)).filter((t) => t > 0);
  const burst = times.length >= 4
    && (Math.max(...times) - Math.min(...times)) <= 60 * 1000;
  const coordinated = burst && !corroborated;
  let reporterScore = 0;
  sorted.forEach((r, i) => {
    let step = i < REPORTER_STEP.length ? REPORTER_STEP[i] : 1.5;
    if (coordinated && i >= 3) step *= 0.25;
    reporterScore += step * Math.max(0.1, Math.min(1.4, Number(r.weight) || 0.9));
  });
  reporterScore = Math.min(35, reporterScore);
  score += reporterScore;
  codes.push('reporters:' + reporters.length);
  if (coordinated) codes.push('coordinated');

  // Riwayat target (hitungan saja, dibatasi supaya tidak mendominasi).
  const h = targetHistory || {};
  const historyScore = Math.min(25,
    Math.min(12, Number(h.blocked || 0) * 4)
    + Math.min(15, Number(h.resolvedReports || 0) * 5)
    + Math.min(12, Number(h.sanctions || 0) * 6)
    + Math.min(5, Number(h.censored || 0)));
  if (historyScore > 0) { score += historyScore; codes.push('history:' + historyScore); }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const priority = score >= 80 ? 'critical' : score >= 60 ? 'high'
    : score >= 35 ? 'normal' : 'low';

  // Gerbang bukti kuat untuk sanksi otomatis sementara.
  const unique = reporters.length;
  const priorSanctions = Number(h.sanctions || 0);
  let autoAction = 'none';
  let durationMinutes = 0;
  if ((score >= 85 && unique >= 3
        && (corroborated || Number(h.resolvedReports || 0) >= 2))
      || (score >= 92 && unique >= 5)) {
    autoAction = 'ban';
    durationMinutes = priorSanctions >= 2 ? 3 * 24 * 60 : 24 * 60;
  } else if (score >= 65 && unique >= 2 && (corroborated || unique >= 3)) {
    autoAction = 'mute';
    durationMinutes = priorSanctions >= 2 ? 6 * 60 : 60;
  }
  if (autoAction !== 'none') codes.push('auto:' + autoAction);

  return {
    score, priority, topReason, corroborated, coordinated,
    uniqueReporters: unique, autoAction, durationMinutes,
    detail: codes.join(',') // ringkas, tanpa isi sensitif
  };
}
