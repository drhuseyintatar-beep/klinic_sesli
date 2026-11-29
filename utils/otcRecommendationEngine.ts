import {
  DynamicRosFindings,
  LiveChecklistEvaluation,
} from '../src/services/liveChecklistTracker';
import {
  BlockedDrugNotice,
  OtcDraftItem,
  PrescriptionDraftItem,
  WeightSourceBadge,
} from '../shared/types';
import {
  calculateOtcDose,
  deduplicateOtcAgainstReceteA,
  findOtcProductById,
} from './doseEngine';

export const RED_FLAG_OTC_LOCK_BANNER =
  'Kırmızı bayrak bulgusu nedeniyle evde destek tedavisi yerine acil klinik değerlendirme önceliklendirildi';

export interface OtcChecklistEngineInput {
  checklist: LiveChecklistEvaluation;
  weightSource?: WeightSourceBadge;
  existingReceteA?: PrescriptionDraftItem[];
  extraAllergies?: string[];
}

export interface OtcChecklistEngineResult {
  recommendedOtcItems: OtcDraftItem[];
  blockedItems: BlockedDrugNotice[];
  suppressedFlows: Array<{
    flow: 'ishal' | 'oksuruk' | 'ates' | 'dokuntu';
    reason: string;
  }>;
  redFlagLockActive: boolean;
  redFlagBannerMessage: string | null;
  skippedRxDuplicates: string[];
}

function buildOtcDraftCard(params: {
  productId: string;
  ageDays: number | null;
  weightKg: number | null;
  weightSource: WeightSourceBadge;
  allergiesLower: string[];
  hasDehydrationOrBloodyStool: boolean;
  sourceBadge: string;
}): { item?: OtcDraftItem; blocked?: BlockedDrugNotice } {
  const product = findOtcProductById(params.productId);
  if (!product) {
    return {
      blocked: {
        id: `NON_FORMULARY_OTC_${params.productId}`,
        etkinMadde: params.productId,
        kaynak: 'REÇETE_B',
        sebepKodu: 'ENGELLI',
        gerekce: `Formüler dışı ürün (${params.productId}) engellendi.`,
      },
    };
  }

  // Hasta alerji kontrolü
  const ingLower = product.etkin_madde.toLocaleLowerCase('tr-TR');
  const matchingAllergy = params.allergiesLower.find(
    (al) =>
      al.length >= 3 &&
      !al.includes('yok') &&
      (ingLower.includes(al) ||
        (al.includes('bal') && product.id === 'otc_pastorize_bal') ||
        (al.includes('çinko') && product.id === 'otc_elementer_cinko') ||
        (al.includes('maya') && product.id === 'otc_probiyotik_sboulardii_lgg'))
  );

  if (matchingAllergy) {
    return {
      blocked: {
        id: `ALLERGY_BLOCKED_OTC_${product.id}`,
        etkinMadde: product.etkin_madde,
        kaynak: 'REÇETE_B',
        sebepKodu: 'KONTRENDIKE',
        gerekce: `Hastada "${matchingAllergy}" alerji kaydı bulunduğundan ${product.etkin_madde} engellendi.`,
      },
    };
  }

  const dozSonucu = calculateOtcDose({
    product,
    weightKg: params.weightKg,
    weightSource: params.weightSource,
    ageDays: params.ageDays,
    hasDehydrationOrBloodyStool: params.hasDehydrationOrBloodyStool,
    selectedFormId: product.formlar[0]?.form_id,
  });

  if (
    dozSonucu.status === 'ENGELLI' ||
    dozSonucu.status === 'YAS_ALTI_ENGELLI' ||
    dozSonucu.status === 'DOGRULANMADI_ENGELLI'
  ) {
    const botulismNote =
      product.id === 'otc_pastorize_bal' &&
      params.ageDays !== null &&
      params.ageDays < 365
        ? '<12 ay bebeklerde Clostridium botulinum sporlarına bağlı infantil botulizm riski nedeniyle pastörize bal kesinlikle önerilmez / engellenmiştir.'
        : undefined;

    return {
      blocked: {
        id: `BLOCKED_OTC_${product.id}`,
        etkinMadde: product.etkin_madde,
        kaynak: 'REÇETE_B',
        sebepKodu:
          dozSonucu.status === 'YAS_ALTI_ENGELLI' ? 'YAS_ALTI' : 'ENGELLI',
        gerekce:
          botulismNote ??
          dozSonucu.redAlerts[0] ??
          product.engelli_gerekcesi ??
          'Yaş/güvenlik sınırı nedeniyle engellendi.',
      },
    };
  }

  const ornekUrunNotu =
    product.ticari_urun_ornekleri.length > 0
      ? `Örnek ürün: ${product.ticari_urun_ornekleri.join(
          ', '
        )} — örnek ürün, eşdeğerleri olabilir (${product.ruhsat_satis_durumu})`
      : `TİTCK ruhsatlı / onaylı destek (${product.ruhsat_satis_durumu})`;

  return {
    item: {
      kalemId: `OTC-${product.id}`,
      product,
      secilenFormId: product.formlar[0]?.form_id ?? '',
      dozSonucu,
      ornekUrunNotu,
      kaynakSorguRozeti: params.sourceBadge,
      cakismaUyarilari: [],
      hekimOnayDurumu: 'bekliyor',
      elleDuzenlendiMi: false,
    },
  };
}

/**
 * Semptom-OTC Eşleştirme Kural Motoru (`buildOtcRecommendationsFromChecklist`):
 * Canlı kontrol listesindeki (`liveChecklistTracker.ts`) yaş, kilo, alerji ve dinamik ROS
 * bulgularını deterministik olarak Reçete B önerilerine dönüştürür; kırmızı bayrakta otomatik kilitler.
 */
export function buildOtcRecommendationsFromChecklist(
  input: OtcChecklistEngineInput
): OtcChecklistEngineResult {
  const { checklist } = input;
  const ros: DynamicRosFindings = checklist.ros;
  const ageDays = checklist.detectedAgeDays;
  const weightKg = checklist.detectedWeightKg;
  const weightSource: WeightSourceBadge =
    input.weightSource ?? (weightKg !== null ? 'SESTEN' : 'BELİRTİLMEDİ');

  const allergiesLower = [
    ...checklist.detectedAllergies,
    ...(input.extraAllergies ?? []),
  ].map((a) => a.toLocaleLowerCase('tr-TR').replace(/\s+alerjisi$/, '').trim());

  const candidateItems: OtcDraftItem[] = [];
  const blockedItems: BlockedDrugNotice[] = [];
  const suppressedFlows: OtcChecklistEngineResult['suppressedFlows'] = [];

  const pushCandidate = (productId: string, sourceBadge: string, hasDehydration = false) => {
    if (candidateItems.some((c) => c.product.id === productId)) return;
    const built = buildOtcDraftCard({
      productId,
      ageDays,
      weightKg,
      weightSource,
      allergiesLower,
      hasDehydrationOrBloodyStool: hasDehydration,
      sourceBadge,
    });
    if (built.item) candidateItems.push(built.item);
    if (built.blocked && !blockedItems.some((b) => b.id === built.blocked!.id)) {
      blockedItems.push(built.blocked);
    }
  };

  // 1) İSHAL AKIŞI
  const diarrheaActive = ros.hasDiarrhea || ros.stool_character !== 'unknown';
  if (diarrheaActive) {
    const diarrheaRedFlag =
      ros.stool_character === 'bloody_or_mucoid' ||
      ros.dehydration_signs === 'severe';

    if (diarrheaRedFlag) {
      suppressedFlows.push({
        flow: 'ishal',
        reason:
          ros.stool_character === 'bloody_or_mucoid'
            ? 'Kanlı/mukuslu dışkı kırmızı bayrağı nedeniyle otomatik ishal OTC paketi baskılandı.'
            : 'Ağır dehidratasyon bulgusu nedeniyle otomatik ishal OTC paketi baskılandı.',
      });
    } else if (
      ros.stool_character === 'normal_watery_negative_blood_mucus' &&
      ros.dehydration_signs !== 'severe'
    ) {
      const badge = 'Kaynak: İshal Sorgusu ✓ Kan/Mukus Yok';
      pushCandidate('otc_elementer_cinko', badge);
      pushCandidate('otc_probiyotik_sboulardii_lgg', badge);
      pushCandidate('otc_ors_hipoosmolar', badge);
    }
  }

  // 2) ÖKSÜRÜK AKIŞI
  const coughActive =
    ros.hasCough ||
    ros.respiratory_effort === 'positive_retractions_tachypnea' ||
    ros.cyanosis_feeding === 'positive_cyanosis_or_poor_feeding';

  if (coughActive) {
    const coughRedFlag =
      ros.respiratory_effort === 'positive_retractions_tachypnea' ||
      ros.cyanosis_feeding === 'positive_cyanosis_or_poor_feeding';

    if (coughRedFlag) {
      suppressedFlows.push({
        flow: 'oksuruk',
        reason:
          'Solunum sıkıntısı / retraksiyon / siyanoz veya beslenememe kırmızı bayrağı nedeniyle öksürük OTC önerileri baskılandı.',
      });
    } else if (
      ros.respiratory_effort === 'negative' &&
      ros.cyanosis_feeding === 'negative'
    ) {
      const badge = 'Kaynak: Öksürük Sorgusu ✓ Retraksiyon/Siyanoz Yok';
      pushCandidate('otc_serum_fizyolojik', badge);
      pushCandidate('otc_oda_nemlendirme_destegi', badge);
      // Pastörize bal: ≥12 ay ise eklenir, <12 ay ise botulizm uyarısıyla otomatik engellenir!
      pushCandidate('otc_pastorize_bal', badge);
    }
  }

  // 3) ATEŞ AKIŞI
  if (ros.hasFever) {
    const feverRedFlag =
      checklist.isInfantUnder3Months ||
      (ageDays !== null && ageDays < 90) ||
      ros.fever_activity === 'lethargic_poor';

    if (feverRedFlag) {
      suppressedFlows.push({
        flow: 'ates',
        reason: checklist.isInfantUnder3Months
          ? '<3 ay bebekte ateş kırmızı bayrağı nedeniyle evde OTC izlemi baskılandı.'
          : 'Letarji / genel durum bozukluğu kırmızı bayrağı nedeniyle evde ateş desteği baskılandı.',
      });
    } else if (ros.fever_activity === 'good_active') {
      const badge = 'Kaynak: Ateş Sorgusu ✓ Genel Aktivite İyi & ≥3 Ay';
      pushCandidate('otc_ilik_kompres_sivi_destegi', badge);
    }
  }

  // 4) DÖKÜNTÜ AKIŞI
  const rashActive =
    ros.hasRash ||
    ros.blanching_test !== 'unknown' ||
    ros.mucosal_drug === 'positive_mucosal_or_drug_reaction';

  if (rashActive) {
    const rashRedFlag =
      ros.blanching_test === 'non_blanching_petechiae_purpura' ||
      ros.mucosal_drug === 'positive_mucosal_or_drug_reaction';

    if (rashRedFlag) {
      suppressedFlows.push({
        flow: 'dokuntu',
        reason:
          'Basmakla solmayan döküntü (peteşi/purpura) veya mukoza/ilaç reaksiyonu kırmızı bayrağı nedeniyle döküntü OTC önerisi baskılandı.',
      });
    } else if (
      ros.blanching_test === 'blanching' &&
      ros.mucosal_drug === 'negative'
    ) {
      const badge = 'Kaynak: Döküntü Sorgusu ✓ Basmakla Soluyor & Mukoza Negatif';
      pushCandidate('otc_hipoalerjenik_bariyer_nemlendirici', badge);
    }
  }

  // Reçete A ile mükerrer etken madde / sınıf kontrolü (örn. çift çinko, çift antipiretik, çift antihistaminik)
  const dedup = deduplicateOtcAgainstReceteA({
    receteA: input.existingReceteA ?? [],
    candidateOtcItems: candidateItems,
  });

  const redFlagLockActive = suppressedFlows.length > 0;

  return {
    recommendedOtcItems: dedup.filteredOtcItems,
    blockedItems,
    suppressedFlows,
    redFlagLockActive,
    redFlagBannerMessage: redFlagLockActive ? RED_FLAG_OTC_LOCK_BANNER : null,
    skippedRxDuplicates: dedup.skippedDuplicates,
  };
}
