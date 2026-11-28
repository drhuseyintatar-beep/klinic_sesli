import { maskPii } from '../shared/piiMasker';
import { PastVisitRecord } from '../shared/types';
import { formatTrNumber } from '../utils/doseEngine';
import { clientContextCache } from './contextCache';

export interface PatientHistorySummaryResult {
  patientId: string;
  hasHistory: boolean;
  summaryLines: string[];
  linkedRows: Array<{
    tarih: string;
    belgeBaglantisi: string;
    ozet: string;
    kaynakEtiketi: 'GEÇMİŞ';
  }>;
  recentAntibiotics: Array<{
    etkinMadde: string;
    tarih: string;
  }>;
  knownAllergies: string[];
  warnings: string[];
  maskedModelDigest: string;
}

/**
 * ÖZELLİK 3 – HASTA GEÇMİŞİ BİRLEŞTİRME
 * Önceki muayenelerden otomatik özet çıkarır, her satırı tarih + belge bağlantısı ve [GEÇMİŞ] etiketiyle sunar.
 * Uyarı kuralları:
 * - Son 3 ayda (90 gün) ≥2 antibiyotik kürü
 * - Önceki ilaç alerjisi / yan etki
 * - Aynı tanının tekrarı
 * - Ani kilo kaybı
 */
export function buildPatientHistorySummary(
  patientId: string,
  visits: PastVisitRecord[],
  currentWeightKg?: number,
  referenceDateIso = new Date().toISOString().slice(0, 10)
): PatientHistorySummaryResult {
  if (!visits || visits.length === 0) {
    return {
      patientId,
      hasHistory: false,
      summaryLines: [],
      linkedRows: [],
      recentAntibiotics: [],
      knownAllergies: [],
      warnings: [],
      maskedModelDigest: 'Önceki muayene kaydı bulunmuyor.',
    };
  }

  const sorted = [...visits].sort((a, b) => a.tarih.localeCompare(b.tarih));
  const refMs = new Date(referenceDateIso).getTime();
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;

  const recentAntibiotics: Array<{ etkinMadde: string; tarih: string }> = [];
  const knownAllergies = new Set<string>();
  const adverseReactions: string[] = [];
  const diagnosisCounts = new Map<string, number>();
  const linkedRows: PatientHistorySummaryResult['linkedRows'] = [];
  const summaryLines: string[] = [];
  const warnings: string[] = [];

  for (const v of sorted) {
    const visitMs = new Date(v.tarih).getTime();
    const diagLabel = v.tanilar.map((t) => `${t.ad} (${t.icd10})`).join(', ') || 'Belirtilmedi';
    const medLabel =
      v.ilaclar.map((m) => m.etkinMadde).join(', ') || 'İlaç kaydı yok';
    const anthroLabel =
      v.kiloKg !== undefined
        ? `${formatTrNumber(v.kiloKg)} kg${v.boyCm ? `, ${v.boyCm} cm` : ''}`
        : 'Tartı belirtilmedi';

    const rowSummary = `${v.tarih} (${v.yasAy}. ay) — Tartı: ${anthroLabel} | Tanı: ${diagLabel} | İlaçlar: ${medLabel}${
      v.tetkikOzeti ? ` | Tetkik: ${v.tetkikOzeti}` : ''
    } (Belge: ${v.belgeBaglantisi})`;

    linkedRows.push({
      tarih: v.tarih,
      belgeBaglantisi: v.belgeBaglantisi,
      ozet: rowSummary,
      kaynakEtiketi: 'GEÇMİŞ',
    });
    summaryLines.push(rowSummary);

    for (const d of v.tanilar) {
      const key = d.ad.toLowerCase();
      diagnosisCounts.set(key, (diagnosisCounts.get(key) ?? 0) + 1);
    }

    for (const al of v.alerjiler ?? []) {
      knownAllergies.add(al);
    }

    for (const med of v.ilaclar) {
      if (med.antibiyotikMi && refMs - visitMs <= ninetyDaysMs && refMs >= visitMs) {
        recentAntibiotics.push({
          etkinMadde: med.etkinMadde,
          tarih: med.baslangicTarihi || v.tarih,
        });
      }
      if (med.yanEtki) {
        adverseReactions.push(
          `${med.etkinMadde} (${v.tarih}): ${med.yanEtki}`
        );
      }
    }
  }

  // Kural 1: Son 3 ayda ≥2 antibiyotik kürü
  if (recentAntibiotics.length >= 2) {
    warnings.push(
      `GEÇMİŞ UYARISI: Son 3 ayda ${recentAntibiotics.length} antibiyotik kürü kullanılmış (${recentAntibiotics
        .map((a) => `${a.etkinMadde} [${a.tarih}]`)
        .join(', ')}) — mikrobiyota bozulması, direnç ve antibiyotik ilişkili kolit açısından dikkat!`
    );
  }

  // Kural 2: İlaç alerjisi veya önceki yan etki
  if (knownAllergies.size > 0 || adverseReactions.length > 0) {
    warnings.push(
      `GEÇMİŞ ALERJİ / YAN ETKİ UYARISI: ${[
        ...Array.from(knownAllergies).map((a) => `Alerji: ${a}`),
        ...adverseReactions,
      ].join(' | ')}`
    );
  }

  // Kural 3: Tekrarlayan tanı
  for (const [diagName, count] of diagnosisCounts.entries()) {
    if (count >= 2) {
      warnings.push(
        `TEKRARLAYAN TANI UYARISI: "${diagName}" tanısı geçmiş muayenelerde ${count} kez tekrarlamış.`
      );
    }
  }

  // Kural 4: Ani kilo kaybı
  const lastWithWeight = [...sorted].reverse().find((v) => v.kiloKg !== undefined);
  if (
    lastWithWeight?.kiloKg !== undefined &&
    currentWeightKg !== undefined &&
    currentWeightKg < lastWithWeight.kiloKg - 0.05
  ) {
    const lossGrams = Math.round((lastWithWeight.kiloKg - currentWeightKg) * 1000);
    const lossPct = Math.round(
      ((lastWithWeight.kiloKg - currentWeightKg) / lastWithWeight.kiloKg) * 1000
    ) / 10;
    warnings.push(
      `ANİ KİLO KAYBI UYARISI: Son muayeneye (${lastWithWeight.tarih}: ${formatTrNumber(
        lastWithWeight.kiloKg
      )} kg) göre ${lossGrams} g (%${formatTrNumber(
        lossPct
      )}) tartı kaybı mevcut — akut dehidratasyon veya beslenme yetersizliği açısından değerlendiriniz.`
    );
  }

  const rawDigest = summaryLines.join('\n');
  const maskedModelDigest = maskPii(rawDigest).maskedText;

  return {
    patientId,
    hasHistory: true,
    summaryLines,
    linkedRows,
    recentAntibiotics,
    knownAllergies: Array.from(knownAllergies),
    warnings,
    maskedModelDigest,
  };
}

/**
 * Randevu listesindeki hastaların geçmiş özetini muayene açılmadan önce hazırlayıp önbelleğe alır.
 */
export function precomputeAppointmentHistories(
  appointments: Array<{ patientId: string; visits: PastVisitRecord[] }>
): void {
  for (const appt of appointments) {
    const summary = buildPatientHistorySummary(appt.patientId, appt.visits);
    clientContextCache.setPrecomputedHistorySummary(
      appt.patientId,
      summary.maskedModelDigest
    );
  }
}
