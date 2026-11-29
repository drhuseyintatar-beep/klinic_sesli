import {
  ClinicalDocumentCardData,
  ClinicalPackageResult,
  OtcDraftItem,
  PrescriptionDraftItem,
  WeightSourceBadge,
} from './types';

export const AI_DRAFT_BANNER =
  'TASLAK – Hekim onayı bekleniyor. Bu bir karar destek aracıdır; son karar hekime aittir.';

export const MANDATORY_DOCUMENT_FOOTER =
  'Yapay zekâ destekli taslak; hekim tarafından gözden geçirilmiştir.';

export const MANDATORY_OTC_FAMILY_CARD_NOTE =
  'Bu öneriler hekiminizin onayıyla verilmiştir.';

export const ESTIMATED_WEIGHT_WARNING =
  'TAHMİNİ KİLO – doz öncesi gerçek kiloyu teyit edin. Doz tahmini kiloya göre hesaplandı.';

export const APP_AUTHOR_COPYRIGHT =
  'Bu uygulama Dr. Hüseyin Tatar tarafından hazırlanmıştır. Copyright 2026';

export interface ApprovalGateCheck {
  allowed: boolean;
  reasons: string[];
}

/**
 * Reçete A ve B'nin kilit durumunu değerlendirir:
 * - Aralık dışı veya engelli doz kalemi varsa "Taslak – Kilitli"
 * - Tahmini kilo kullanılmışsa ve hekim "Kiloyu teyit ettim" kutusunu işaretlememişse kilitli
 * - Aktif kalemlerden onaylanmamış ("bekliyor") olan varsa dışa aktarıma kapalı
 */
export function evaluatePrescriptionGate(params: {
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  weightSource: WeightSourceBadge;
  weightConfirmedByDoctor: boolean;
}): ApprovalGateCheck {
  const reasons: string[] = [];

  if (
    params.weightSource === 'TAHMİNİ (WHO P50)' &&
    !params.weightConfirmedByDoctor
  ) {
    reasons.push(
      'Tahmini kilo (WHO P50) kullanıldı: Dışa aktarım öncesi "Kiloyu teyit ettim" onayı zorunludur.'
    );
  }

  if (params.weightSource === 'BELİRTİLMEDİ') {
    reasons.push('Yaş/kilo bilgisi eksik olduğu için reçete taslağı kilitlidir.');
  }

  for (const item of params.receteA) {
    if (item.hekimOnayDurumu === 'reddedildi') continue;
    if (item.dozSonucu.kilitli) {
      reasons.push(
        `Reçete A – ${item.drug.etkin_madde}: Doz aralık dışı veya güvenlik kilidi nedeniyle "Taslak – Kilitli".`
      );
    }
    if (item.drug.antibiyotik_mi && !item.antibiyotikHekimEvetOnayi) {
      reasons.push(
        `Reçete A – ${item.drug.etkin_madde}: Ampirik antibiyotik için hekimin açık "Evet" onayı gereklidir.`
      );
    }
    if (item.hekimOnayDurumu !== 'onaylandi') {
      reasons.push(
        `Reçete A – ${item.drug.etkin_madde}: Kalem bazında hekim onayı bekleniyor.`
      );
    }
  }

  for (const item of params.receteB) {
    if (item.hekimOnayDurumu === 'reddedildi') continue;
    if (item.dozSonucu.kilitli) {
      reasons.push(
        `Reçete B (OTC) – ${item.product.etkin_madde}: Güvenlik/doz kilidi aktif.`
      );
    }
    if (item.hekimOnayDurumu !== 'onaylandi') {
      reasons.push(
        `Reçete B (OTC) – ${item.product.etkin_madde}: Kalem bazında hekim onayı bekleniyor.`
      );
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

/**
 * Tekil belge dışa aktarım kapısı:
 * Belge "onaylandi" olmadan hiçbir koşulda dışa aktarılamaz.
 */
export function canExportDocument(
  doc: ClinicalDocumentCardData,
  pkg?: ClinicalPackageResult
): ApprovalGateCheck {
  const reasons: string[] = [];

  if (doc.status !== 'onaylandi') {
    reasons.push(
      `"${doc.title}" belgesi henüz onaylanmadı ("Onayla" kilidi zorunludur).`
    );
  }

  if (pkg) {
    if (
      pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' &&
      !pkg.kiloTeyitEdildi &&
      (doc.id === 'recete' || doc.id === 'aile_karti')
    ) {
      reasons.push(
        'Tahmini kilo kullanıldığı için "Kiloyu teyit ettim" kutusu işaretlenmeden dışa aktarılamaz.'
      );
    }

    if (doc.id === 'recete') {
      const rxGate = evaluatePrescriptionGate({
        receteA: pkg.receteA,
        receteB: pkg.receteB,
        weightSource: pkg.state.weightAge.kiloKaynagi,
        weightConfirmedByDoctor: pkg.kiloTeyitEdildi,
      });
      reasons.push(...rxGate.reasons);
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

/**
 * Tüm Klinik Paketin PDF / DOCX dışa aktarım kapısı.
 */
export function canExportClinicalPackage(
  pkg: ClinicalPackageResult
): ApprovalGateCheck {
  const reasons: string[] = [];

  if (
    pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' &&
    !pkg.kiloTeyitEdildi
  ) {
    reasons.push(
      'Tahmini kilo (WHO P50) kullanıldı: PDF/dışa aktarım öncesi "Kiloyu teyit ettim" kutusunu işaretleyin.'
    );
  }

  const unapprovedDocs = Object.values(pkg.documents).filter(
    (d) => d.status !== 'onaylandi'
  );
  if (unapprovedDocs.length > 0) {
    reasons.push(
      `Onaylanmamış ${unapprovedDocs.length} belge var (${unapprovedDocs
        .map((d) => d.title)
        .join(', ')}).`
    );
  }

  const rxGate = evaluatePrescriptionGate({
    receteA: pkg.receteA,
    receteB: pkg.receteB,
    weightSource: pkg.state.weightAge.kiloKaynagi,
    weightConfirmedByDoctor: pkg.kiloTeyitEdildi,
  });
  reasons.push(...rxGate.reasons);

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

/**
 * Evde Bakım ve OTC Öneri Kartı PDF kapısı:
 * Aile kartı ve Reçete B kalemleri hekim tarafından onaylanmadan üretilemez.
 */
export function canExportOtcFamilyCard(
  pkg: ClinicalPackageResult
): ApprovalGateCheck {
  const reasons: string[] = [];

  if (
    pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' &&
    !pkg.kiloTeyitEdildi
  ) {
    reasons.push(
      'Tahmini kilo (WHO P50) kullanıldı: Aile kartı PDF öncesi kiloyu teyit edin.'
    );
  }

  if (pkg.documents.aile_karti.status !== 'onaylandi') {
    reasons.push('Aile Kartı belgesi hekim tarafından onaylanmadı.');
  }

  for (const item of pkg.receteB) {
    if (item.hekimOnayDurumu === 'bekliyor') {
      reasons.push(
        `OTC ürün onayı bekleniyor: ${item.product.etkin_madde}.`
      );
    }
    if (item.hekimOnayDurumu === 'onaylandi' && item.dozSonucu.kilitli) {
      reasons.push(
        `OTC ürün kilitli: ${item.product.etkin_madde}.`
      );
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}
