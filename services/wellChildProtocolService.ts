import milestonesJson from '../data/milestones.json';
import {
  HipUsgStatusOption,
  MaternalHbsAgStatus,
  WeightSourceBadge,
  WellChildConfirmationPoint,
  WellChildMilestoneDomain,
  WellChildMilestoneItem,
  WellChildMilestoneStatus,
  WellChildProtocolResult,
  WellChildScreeningItem,
} from '../shared/types';
import {
  buildVitaminDProphylaxisDraft,
  calculateIronProphylaxisDraft,
  formatTrNumber,
} from '../utils/doseEngine';
import {
  IronCategory,
  PROPHYLAXIS_UNVERIFIED_UI_TEXT,
  ProphylaxisData,
  getProphylaxisData,
  getProphylaxisStatus,
} from '../utils/prophylaxisData';
import {
  HBSAG_POSITIVE_MOTHER_EXCEPTION,
  evaluateWellChildVaccineWindow,
  getVaccineScheduleSourceInfo,
} from './vaccineMilestoneService';

/**
 * YAŞ-TEMELLİ SAĞLAM ÇOCUK KARAR MOTORU (`services/wellChildProtocolService.ts`)
 * - CDC 2022 (%75 norm) gelişim basamakları → prematürede 24 aya kadar DÜZELTİLMİŞ yaşa göre
 * - T.C. Sağlık Bakanlığı GBP + ÇEHAD özel aşıları → her zaman KRONOLOJİK yaşa göre
 * - D vitamini + elementer demir profilaksisi → `utils/doseEngine.ts` saf fonksiyonlarıyla
 * - 1. ay GKD Kalça USG, işitme, kırmızı refle, M-CHAT-R ve 9–12. ay hemogram/ferritin taramaları
 * Saf fonksiyondur; hiçbir PII saklamaz/döndürmez.
 */

export const MILESTONE_UNASKED_BADGE = '[Ş] Sorgulanmadı – Hekim işaretler';
export const MILESTONE_DOING_BADGE = '[D] YAPIYOR';
export const MILESTONE_NOT_DOING_BADGE = '[D] YAPMIYOR';
export const GKD_HIP_USG_TITLE = 'GKD Kalça Ultrasonografisi (Graf Yöntemi)';
export const GKD_HIGH_RISK_WARNING =
  'Yüksek GKD riski nedeniyle 4. haftada gecikmeden kalça USG ve gerekirse pediatrik ortopedi konsültasyonu önerilir';
export const GKD_CARRY_OVER_REMINDER =
  '1. ay GKD Kalça USG sonucu teyit edilmedi – Sonucu isteyin / planlayın';
export const FAMILY_HIP_HEALTH_NOTE =
  'Kalça Sağlığı: Bebeğinizi bacakları bitişik ve gergin olacak şekilde sıkıca kundaklamayınız (kundaklama yasağı); bacakları serbest "kurbağa pozisyonunda" (dizler bükük, kalçalar açık) kalmalıdır. Gelişimsel kalça displazisi taraması için 4–6. haftada kalça ultrasonu randevunuzu aksatmayınız.';
export const VACCINE_REACTION_FAMILY_NOTE =
  'Aşı Sonrası Bilgilendirme: Aşı sonrası ilk 24–48 saatte hafif ateş, huzursuzluk ve aşı yerinde kızarıklık/şişlik/hassasiyet olabilir. Aşı yerine soğuk (buzsuz) temiz bez uygulayabilir, sık emzirebilirsiniz; ateş düşürücüyü yalnızca hekiminizin önerdiği dozda veriniz. Ateş ≥39 °C, 48 saati aşan ateş, durmayan tiz ağlama (>3 saat), nöbet, solukluk/morarma, yaygın döküntü veya nefes darlığında derhal başvurunuz.';

type MilestoneJsonItem = {
  id: string;
  domain: WellChildMilestoneDomain;
  text: string;
  matchKeywords: string[];
};
type MilestoneBandJson = {
  hedef_ay: number;
  yas_ay_min: number;
  yas_ay_maks: number;
  maddeler: MilestoneJsonItem[];
};

const CDC2022_BANDS = (
  milestonesJson as unknown as { cdc2022_aylik: MilestoneBandJson[] }
).cdc2022_aylik;

const NEGATION_SUFFIXES = ['muyor', 'müyor', 'mıyor', 'miyor', 'amıyor', 'emiyor'];

function buildNegatedForms(keyword: string): string[] {
  const m = keyword.match(/^(.*?)(uyor|üyor|ıyor|iyor)$/);
  if (!m) return [];
  return NEGATION_SUFFIXES.map((s) => `${m[1]}${s}`);
}

function selectMilestoneBand(ageMonths: number): MilestoneBandJson {
  const found = CDC2022_BANDS.find(
    (b) => ageMonths >= b.yas_ay_min && ageMonths <= b.yas_ay_maks
  );
  if (found) return found;
  return ageMonths < CDC2022_BANDS[0].yas_ay_min
    ? CDC2022_BANDS[0]
    : CDC2022_BANDS[CDC2022_BANDS.length - 1];
}

function parseGestationalWeeks(text: string): number | undefined {
  const m = text.match(/(\d{2})\s*(?:haftalık|hafta|gh)\s*(?:olarak\s*)?(?:doğ|doğan|doğdu|doğmuş|prematüre)/u);
  if (m) {
    const w = parseInt(m[1], 10);
    if (w >= 22 && w <= 42) return w;
  }
  return undefined;
}

function parseBirthWeightGram(text: string): number | undefined {
  const g = text.match(/doğum\s*(?:ağırlığı|kilosu|tartısı)\s*(\d{3,4})\s*(?:g|gr|gram)/u);
  if (g) return parseInt(g[1], 10);
  const kg = text.match(/doğum\s*(?:ağırlığı|kilosu|tartısı)\s*(\d(?:[.,]\d{1,3})?)\s*(?:kg|kilo)/u);
  if (kg) return Math.round(parseFloat(kg[1].replace(',', '.')) * 1000);
  return undefined;
}

const GKD_RISK_REGEX =
  /(makat|ailede\s+(?:gkd|kalça|kalca)|kalça\s+çıkığı\s+öyküsü|gelişimsel\s+kalça\s+displazisi\s+öyküsü|oligohidramn|tortikollis|pes\s+ekinovarus|ekinovarus|ortolani\s*(?:pozitif|\(\+\)|\+)|barlow\s*(?:pozitif|\(\+\)|\+)|abduksiyon\s+kısıtlı)/u;

function detectMaternalHbsAg(textLower: string): MaternalHbsAgStatus {
  if (
    /anne(?:nin|si)?\s+hbsag\s*(?:pozitif|\(\+\)|\+)|hbsag\s*pozitif\s+anne|hepatit\s*b\s+taşıyıcı\s+anne|anne(?:si)?\s+hepatit\s*b\s+taşıyıcı/u.test(
      textLower
    )
  ) {
    return 'pozitif';
  }
  if (/anne(?:nin|si)?\s+hbsag\s*(?:negatif|\(-\)|-)|hbsag\s*negatif\s+anne/u.test(textLower)) {
    return 'negatif';
  }
  return 'bilinmiyor';
}

export interface BuildWellChildProtocolInput {
  ageInMonths: number;
  ageInDays?: number;
  weightKg: number | null;
  weightSource?: WeightSourceBadge;
  gestationalWeeks?: number;
  birthWeightGram?: number;
  isPremature?: boolean;
  transcript?: string;
  historyText?: string;
  completedVaccines?: string[];
  milestoneMarks?: Record<string, 'yapiyor' | 'yapmiyor'>;
  hipUsgStatus?: HipUsgStatusOption;
  maternalHbsAg?: MaternalHbsAgStatus;
  prophylaxisData?: ProphylaxisData;
}

export function buildWellChildProtocol(
  input: BuildWellChildProtocolInput
): WellChildProtocolResult {
  const chronoMonths = Math.max(0, input.ageInMonths);
  const chronoDays = Math.max(0, input.ageInDays ?? Math.round(chronoMonths * 30));
  const textLower = `${input.transcript ?? ''} ${input.historyText ?? ''}`.toLocaleLowerCase('tr-TR');
  const weightSource: WeightSourceBadge = input.weightSource ?? 'FORMDAN';

  const gestationalWeeks = input.gestationalWeeks ?? parseGestationalWeeks(textLower);
  const birthWeightGram = input.birthWeightGram ?? parseBirthWeightGram(textLower);
  const isPremature = Boolean(
    input.isPremature ||
      (gestationalWeeks !== undefined && gestationalWeeks < 37) ||
      /prematüre|erken doğum/u.test(textLower)
  );
  const isLbw = birthWeightGram !== undefined && birthWeightGram < 2500;

  // 1) Düzeltilmiş yaş (yalnızca GH <37 ve kronolojik ≤24 ay)
  let correctedAgeMonths: number | null = null;
  if (gestationalWeeks !== undefined && gestationalWeeks < 37 && chronoMonths <= 24) {
    const correctedDays = Math.max(0, chronoDays - (40 - gestationalWeeks) * 7);
    correctedAgeMonths = Math.round((correctedDays / 30.4) * 10) / 10;
  }
  const milestoneAgeMonthsUsed = correctedAgeMonths ?? chronoMonths;

  // 2) CDC 2022 gelişim basamakları
  const band = selectMilestoneBand(milestoneAgeMonthsUsed);
  const marks = input.milestoneMarks ?? {};
  const milestones: WellChildMilestoneItem[] = band.maddeler.map((m) => {
    let status: WellChildMilestoneStatus = 'sorgulanmadi';
    if (marks[m.id]) {
      status = marks[m.id];
    } else {
      const kwsLower = m.matchKeywords.map((k) => k.toLocaleLowerCase('tr-TR'));
      const negated = kwsLower.some((k) =>
        buildNegatedForms(k).some((neg) => textLower.includes(neg))
      );
      if (negated) status = 'yapmiyor';
      else if (kwsLower.some((k) => textLower.includes(k))) status = 'yapiyor';
    }
    return {
      id: m.id,
      domain: m.domain,
      text: m.text,
      targetMonth: band.hedef_ay,
      status,
      badgeText:
        status === 'yapiyor'
          ? MILESTONE_DOING_BADGE
          : status === 'yapmiyor'
          ? MILESTONE_NOT_DOING_BADGE
          : MILESTONE_UNASKED_BADGE,
    };
  });
  const notDoing = milestones.filter((m) => m.status === 'yapmiyor');
  const milestoneRedFlagWarning =
    notDoing.length > 0
      ? `CDC 2022 gelişim kırmızı bayrağı (${band.hedef_ay}. ay${
          correctedAgeMonths !== null ? ', düzeltilmiş yaş' : ''
        }): ${notDoing
          .map((m) => `${m.domain} – "${m.text}"`)
          .join('; ')} YAPMIYOR olarak işaretlendi — ayrıntılı gelişimsel değerlendirme ve erken müdahale yönlendirmesi önerilir.`
      : null;

  // 3) Profilaksi (D vitamini + elementer demir) — TÜM dozlar data/prophylaxis.json'dan gelir;
  //    verified:false (veya TEST_ONLY) iken doz HESAPLANMAZ ve arayüzde "Veri doğrulanmadı" gösterilir.
  const prophylaxisData = input.prophylaxisData ?? getProphylaxisData();
  const prophylaxisDataStatus = getProphylaxisStatus(prophylaxisData);
  const vitD = buildVitaminDProphylaxisDraft({ ageDays: chronoDays, data: prophylaxisData });

  const pretermOrLbw = isPremature || isLbw;
  const anemiaTreatment =
    /anemi[a-zçğıöşü]*\s+tedavi|demir\s+eksikliği\s+anemisi/u.test(textLower);
  const ironCategory: IronCategory = anemiaTreatment
    ? 'anemia_treatment'
    : pretermOrLbw
    ? 'preterm_or_lbw'
    : 'term_no_anemia';
  const iron = calculateIronProphylaxisDraft({
    weightKg: input.weightKg,
    weightSource,
    ageDays: chronoDays,
    category: ironCategory,
    data: prophylaxisData,
  });
  const ironItem = iron.item;
  const ironMg = ironItem?.dozSonucu.mgPerDose ?? null;
  const ironMl = ironItem?.dozSonucu.mlPerDose ?? null;
  const ironMgKg = ironItem?.dozSonucu.recommendedMgKg ?? null;
  const ironWarning = iron.note;
  const hemogramFerritinReminder =
    chronoMonths >= 9 && chronoMonths < 12.5
      ? '9–12. ay: Demir eksikliği anemisi taraması için Hemogram + Ferritin kontrolü planlanmalıdır.'
      : null;

  // 4) Aşılar (KRONOLOJİK yaş!)
  const vaccineEval = evaluateWellChildVaccineWindow({
    chronologicalAgeMonths: chronoMonths,
    chronologicalAgeDays: chronoDays,
    completedVaccines: input.completedVaccines,
  });

  // 4b) Aşı kaynak bilgisi + HBsAg pozitif anne bebeği istisnası (1. ay sonu Hepatit B 2. doz)
  const vaccineSourceInfo = getVaccineScheduleSourceInfo();
  const maternalHbsAg: MaternalHbsAgStatus =
    input.maternalHbsAg ?? detectMaternalHbsAg(textLower);
  const dueRoutineVaccines = [...vaccineEval.dueRoutineVaccines];
  const catchUpCheckVaccines = [...vaccineEval.catchUpCheckVaccines];
  let routineWindowNoteTr = vaccineEval.routineWindowNoteTr;
  const teyitGerekenNoktalar: WellChildConfirmationPoint[] = [];
  const hbsagException = HBSAG_POSITIVE_MOTHER_EXCEPTION;
  const hepB2Recorded = (input.completedVaccines ?? []).some(
    (c) => /hepatit\s*b.*2/iu.test(c) || c.toLocaleLowerCase('tr-TR') === 'hepb_2'
  );

  if (chronoMonths < 2) {
    if (maternalHbsAg === 'bilinmiyor') {
      teyitGerekenNoktalar.push({
        severity: 'kirmizi',
        text: `🔴 Anne HBsAg durumu bilinmiyor – HBsAg pozitif anne bebeğinde 1. ay sonunda Hepatit B 2. doz istisnası uygulanır; anne HBsAg sonucunu teyit ediniz.`,
      });
    } else if (maternalHbsAg === 'pozitif') {
      teyitGerekenNoktalar.push({
        severity: 'normal',
        text: 'Anne HBsAg pozitif: 1. ay sonunda Hepatit B 2. doz planlanmalıdır (istisna).',
      });
    }
  }
  if (maternalHbsAg === 'pozitif' && hbsagException) {
    const excItem = {
      id: hbsagException.id,
      name: `${hbsagException.asi_adi} (${hbsagException.doz_etiketi})`,
      doseLabel: hbsagException.doz_etiketi,
      targetMonth: hbsagException.hedef_ay,
      status: (hepB2Recorded ? 'yapilmis' : 'bu_ay_yapilacak') as
        | 'yapilmis'
        | 'bu_ay_yapilacak',
      noteTr: hbsagException.not,
    };
    if (chronoMonths >= 1 && chronoMonths < 2) {
      dueRoutineVaccines.push(excItem);
      routineWindowNoteTr = `${routineWindowNoteTr} | İSTİSNA: ${hbsagException.not}`;
    } else if (chronoMonths >= 2 && !hepB2Recorded) {
      catchUpCheckVaccines.push({ ...excItem, status: 'eksik_kontrol' });
    }
  }

  // 5) Taramalar
  const hipUsgStatus: HipUsgStatusOption = input.hipUsgStatus ?? 'girilmedi';
  const highRiskGKD = chronoMonths <= 12 && GKD_RISK_REGEX.test(textLower);
  const gkdHighRiskWarning = highRiskGKD ? GKD_HIGH_RISK_WARNING : null;
  const inHipWindow =
    (chronoDays >= 21 && chronoDays <= 49) || (chronoMonths >= 0.7 && chronoMonths < 1.6);
  const isTwoMonthVisit = chronoMonths >= 1.6 && chronoMonths < 3.5;
  const hipResultMissing =
    hipUsgStatus === 'girilmedi' || hipUsgStatus === 'USG İstendi (4-6. hafta)';

  const requiredScreenings: WellChildScreeningItem[] = [];
  const carryOverReminders: string[] = [];

  if (inHipWindow || (highRiskGKD && chronoMonths < 6 && !isTwoMonthVisit)) {
    requiredScreenings.push({
      id: 'gkd_kalca_usg',
      title: GKD_HIP_USG_TITLE,
      category: 'kalca_gkd',
      statusBadge:
        hipUsgStatus === 'girilmedi'
          ? 'Birincil tarama – 4–6. haftada (3–6 hafta penceresi) planlanmalı'
          : hipUsgStatus,
      highRiskWarning: gkdHighRiskWarning ?? undefined,
    });
  }
  if (isTwoMonthVisit && hipResultMissing) {
    carryOverReminders.push(GKD_CARRY_OVER_REMINDER);
    requiredScreenings.push({
      id: 'gkd_kalca_usg_teyit',
      title: `${GKD_HIP_USG_TITLE} – Sonuç Teyidi`,
      category: 'kalca_gkd',
      statusBadge: GKD_CARRY_OVER_REMINDER,
      highRiskWarning: gkdHighRiskWarning ?? undefined,
    });
  }
  if (chronoMonths >= 0.7 && chronoMonths < 3.5) {
    requiredScreenings.push(
      {
        id: 'isitme_taramasi',
        title: 'Yenidoğan İşitme Taraması (OAE/ABR) Sonuç Teyidi',
        category: 'isitme',
        statusBadge: 'Taburculuk taraması sonucu sorgulanmalı; geçemeyenlerde 1. ayda tekrar/odyoloji',
      },
      {
        id: 'kirmizi_refle',
        title: 'Bilateral Kırmızı Refle (Lökokori / Konjenital Katarakt Taraması)',
        category: 'kirmizi_refle',
        statusBadge: 'Her iki gözde kırmızı refle muayenesi yapılmalı',
      }
    );
  }
  if ((chronoMonths >= 17 && chronoMonths < 20) || (chronoMonths >= 23 && chronoMonths < 27)) {
    requiredScreenings.push({
      id: 'mchat_r',
      title: `M-CHAT-R Otizm Tarama Ölçeği (${chronoMonths < 20 ? '18' : '24'}. ay)`,
      category: 'otizm_mchat',
      statusBadge: 'Aileye M-CHAT-R uygulanmalı; orta/yüksek riskte takip görüşmesi ve sevk',
    });
  }
  if (hemogramFerritinReminder) {
    requiredScreenings.push({
      id: 'hemogram_ferritin',
      title: 'Hemogram + Ferritin (Demir Eksikliği Anemisi Taraması)',
      category: 'anemi_hemogram',
      statusBadge: hemogramFerritinReminder,
    });
  }

  const familyHipHealthPdfNote = chronoMonths < 3.5 ? FAMILY_HIP_HEALTH_NOTE : null;

  return {
    chronologicalAgeMonths: chronoMonths,
    chronologicalAgeDays: chronoDays,
    correctedAgeMonths,
    milestoneAgeMonthsUsed,
    vaccineAgeMonthsUsed: chronoMonths,
    isPremature: pretermOrLbw,
    gestationalWeeks,
    milestones,
    milestoneRedFlagWarning,
    prophylaxis: {
      vitaminD: {
        active: vitD.item !== null,
        usable: vitD.dataStatus.usable,
        iuText: vitD.iuText ?? '—',
        dropEquivalentText: vitD.dropText ?? '—',
        tag: '[Ç]',
        otcDraftItem: vitD.item,
        note: vitD.note,
        summaryLine: vitD.item
          ? `[Ç] D Vitamini (Kolekalsiferol): ${vitD.iuText} — ${vitD.dropText}`
          : `D Vitamini: ${vitD.note ?? PROPHYLAXIS_UNVERIFIED_UI_TEXT}`,
      },
      iron: {
        eligibleNow: ironItem !== null,
        isPretermOrLbwProtocol: ironCategory === 'preterm_or_lbw',
        category: ironCategory,
        selectedMode: iron.modeId,
        mgKgPerDayTarget: ironMgKg,
        dailyElementalMg: ironMg,
        mlPerDose: ironMl,
        dropEquivalentText:
          ironMl !== null
            ? `${formatTrNumber(ironMl)} mL/gün (kutudaki dereceli pipet ile)`
            : '—',
        tag: '[Ç]',
        rxDraftItem: ironItem,
        warningOrStartNote: ironWarning,
        hemogramFerritinReminder,
        summaryLine:
          ironItem && ironMg !== null && ironMl !== null
            ? `[Ç] Elementer Demir (${iron.modeId}): ${formatTrNumber(ironMg)} mg/gün${
                iron.modeKind === 'mg_per_kg_day' && ironMgKg !== null
                  ? ` (${formatTrNumber(ironMgKg)} mg/kg/gün × ${formatTrNumber(input.weightKg ?? 0)} kg)`
                  : ' (sabit doz)'
              } → ${formatTrNumber(ironMl)} mL/gün`
            : `Elementer Demir: ${ironWarning ?? PROPHYLAXIS_UNVERIFIED_UI_TEXT}`,
      },
    },
    prophylaxisDataStatus,
    maternalHbsAgStatus: maternalHbsAg,
    teyitGerekenNoktalar,
    vaccineSourceInfo,
    routineWindowMonth: vaccineEval.routineWindowMonth,
    routineWindowNoteTr,
    dueRoutineVaccines,
    catchUpCheckVaccines,
    specialVaccinesCEHAD: vaccineEval.specialVaccinesCEHAD,
    vaccineReactionFamilyNote: VACCINE_REACTION_FAMILY_NOTE,
    requiredScreenings,
    highRiskGKD,
    gkdHighRiskWarning,
    hipUsgStatus,
    carryOverReminders,
    familyHipHealthPdfNote,
    familySpecialVaccinesPdfNotes: vaccineEval.familySpecialVaccinesPdfNotes,
  };
}
