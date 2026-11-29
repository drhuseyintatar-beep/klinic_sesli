import formularyJson from '../data/formulary.json';
import otcFormularyJson from '../data/otc_formulary.json';
import {
  IronCategory,
  IronModeKind,
  ProphylaxisData,
  ProphylaxisStatus,
  getProphylaxisData,
  getProphylaxisStatus,
} from './prophylaxisData';
import {
  BlockedDrugNotice,
  DoseCalculationResult,
  FormularyDrug,
  OtcDraftItem,
  OtcFormularyProduct,
  PrescriptionDraftItem,
  WeightAgeResolution,
  WeightSourceBadge,
} from '../shared/types';

export const FORMULARY_VERSION = formularyJson.surum;
export const OTC_FORMULARY_VERSION = otcFormularyJson.surum;

export const FORMULARY_DRUGS = formularyJson.ilaclar as unknown as FormularyDrug[];
export const OTC_PRODUCTS = otcFormularyJson.urunler as unknown as OtcFormularyProduct[];

export function formatTrNumber(val: number, maxDecimals = 2): string {
  const rounded =
    Math.round(val * Math.pow(10, maxDecimals)) / Math.pow(10, maxDecimals);
  return rounded.toString().replace('.', ',');
}

export function roundToStep(value: number, step: number): number {
  if (step <= 0) return Math.round(value * 10) / 10;
  const inv = 1 / step;
  return Math.round(value * inv) / inv;
}

export function findFormularyDrugById(drugId: string): FormularyDrug | undefined {
  return FORMULARY_DRUGS.find((d) => d.id === drugId);
}

export function findOtcProductById(productId: string): OtcFormularyProduct | undefined {
  return OTC_PRODUCTS.find((p) => p.id === productId);
}

/**
 * REÇETE A — Saf Deterministik Doz Hesaplama Motoru (LLM asla sayı üretmez).
 */
export function calculateRxDose(params: {
  drug: FormularyDrug;
  weightKg: number | null;
  weightSource: WeightSourceBadge;
  ageDays: number | null;
  selectedFormId?: string;
  durationDaysOverride?: number;
  manualDoseMgOverride?: number;
}): DoseCalculationResult {
  const {
    drug,
    weightKg,
    weightSource,
    ageDays,
    selectedFormId,
    durationDaysOverride,
    manualDoseMgOverride,
  } = params;

  const steps: string[] = [];
  const warnings: string[] = [];
  const redAlerts: string[] = [];
  const durationDays = durationDaysOverride ?? drug.varsayilan_gun;
  const frequencyPerDay = drug.gunluk_bolunme;

  // 1) Engelli ilaç kontrolü (kesinlikle reçeteye giremez!)
  if (drug.engelli) {
    redAlerts.push(
      drug.engelli_gerekcesi ??
        `${drug.etkin_madde} pediatrik yaş grubunda kontrendike/engellidir.`
    );
    return {
      drugId: drug.id,
      etkinMadde: drug.etkin_madde,
      secilenForm: null,
      status: 'ENGELLI',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay,
      durationDays,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Engelli ilaç – hesaplama yapılmaz',
      displayDoseLine: 'ENGELLİ – Pediatrik güvenlik kuralı nedeniyle önerilemez',
      familyPlainDoseLine: 'Kullanılmaz',
      calculationSteps: ['Formüler güvenlik kilidi: engelli = true'],
      warnings,
      redAlerts,
      formularyVersion: FORMULARY_VERSION,
    };
  }

  // 2) Yaş ve kilo varlığı kontrolü
  if (ageDays === null || weightKg === null || weightKg <= 0) {
    redAlerts.push('Yaş/kilo bilgisi eksik – doz hesaplanamadı.');
    return {
      drugId: drug.id,
      etkinMadde: drug.etkin_madde,
      secilenForm: null,
      status: 'EKSIK_YAS_KILO',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay,
      durationDays,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Yaş/kilo bilgisi eksik – doz hesaplanamadı',
      displayDoseLine: 'Taslak – Kilitli (Yaş/kilo eksik)',
      familyPlainDoseLine: 'Hekim tartı kontrolü bekliyor',
      calculationSteps: ['Yaş veya kilo eksik olduğundan hesaplama durduruldu.'],
      warnings,
      redAlerts,
      formularyVersion: FORMULARY_VERSION,
    };
  }

  // 3) Minimum yaş kontrolü
  if (ageDays < drug.min_yas_gun) {
    redAlerts.push(
      `${drug.etkin_madde}: Hasta yaşı (${ageDays} gün), minimum yaş sınırının (${drug.min_yas_gun} gün) altındadır.`
    );
    return {
      drugId: drug.id,
      etkinMadde: drug.etkin_madde,
      secilenForm: null,
      status: 'YAS_ALTI_ENGELLI',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay,
      durationDays,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: `Minimum yaş altı (${ageDays} gün < ${drug.min_yas_gun} gün)`,
      displayDoseLine: 'ENGELLİ – Minimum yaş sınırı altında',
      familyPlainDoseLine: 'Yaşa uygun değil',
      calculationSteps: [`Minimum yaş kontrolü: ${ageDays} gün < ${drug.min_yas_gun} gün`],
      warnings,
      redAlerts,
      formularyVersion: FORMULARY_VERSION,
    };
  }

  // 4) Yüksek riskli / dar terapötik aralıklı ilaçlarda tahmini kilo YASAKTIR!
  if (drug.yuksek_risk && weightSource === 'TAHMİNİ (WHO P50)') {
    redAlerts.push(
      `${drug.etkin_madde} yüksek riskli / dar terapötik aralıklı ilaçtır: Tahmini kilo (WHO P50) ile doz hesaplanamaz; gerçek tartı zorunludur!`
    );
    return {
      drugId: drug.id,
      etkinMadde: drug.etkin_madde,
      secilenForm: null,
      status: 'GERCEK_KILO_ZORUNLU',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay,
      durationDays,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Yüksek riskli ilaç – gerçek tartı zorunlu',
      displayDoseLine: 'Taslak – Kilitli (Gerçek kilo zorunlu)',
      familyPlainDoseLine: 'Gerçek tartı bekleniyor',
      calculationSteps: ['Yüksek riskli ilaç + tahmini kilo -> hesaplama reddedildi.'],
      warnings,
      redAlerts,
      formularyVersion: FORMULARY_VERSION,
    };
  }

  // 5) Ürün formu zorunlu kontrolü (çok formlu ürünlerde şurup/süspansiyon/damla karışmasın)
  const effectiveFormId =
    selectedFormId ?? (drug.formlar.length === 1 ? drug.formlar[0].form_id : undefined);
  const secilenForm = drug.formlar.find((f) => f.form_id === effectiveFormId) ?? null;

  if (!secilenForm || !secilenForm.konsantrasyon_mg_ml) {
    redAlerts.push(
      `${drug.etkin_madde} birden fazla forma sahiptir; konsantrasyon hatasını önlemek için ürün formu seçimi zorunludur.`
    );
    return {
      drugId: drug.id,
      etkinMadde: drug.etkin_madde,
      secilenForm: null,
      status: 'FORM_SECIMI_ZORUNLU',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay,
      durationDays,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Ürün formu seçimi bekleniyor',
      displayDoseLine: 'Taslak – Kilitli (Ürün formu seçiniz)',
      familyPlainDoseLine: 'Form seçimi bekleniyor',
      calculationSteps: ['Çok formlu ürün -> açık form_id seçilmedi.'],
      warnings,
      redAlerts,
      formularyVersion: FORMULARY_VERSION,
    };
  }

  // 6) Deterministik hedef mg/kg/doz belirleme
  let targetMgKgPerDose: number | null = null;
  let rangeMgKgPerDose: [number, number] | undefined;
  let rawEngineMgPerDose = 0;

  if (drug.doz_baz === 'sabit_mg_gun' && typeof drug.sabit_mg_gun === 'number') {
    // Örn. Çinko sülfat: <6 ay (180 gün) 10 mg/gün, >=6 ay 20 mg/gün
    const dailyMg =
      drug.id === 'cinko_sulfat_receteli' && ageDays >= 180 ? 20 : drug.sabit_mg_gun;
    rawEngineMgPerDose = dailyMg / frequencyPerDay;
    steps.push(`Yaşa göre sabit günlük doz: ${dailyMg} mg/gün ÷ ${frequencyPerDay} = ${rawEngineMgPerDose} mg/doz`);
  } else if (drug.doz_baz === 'mg_kg_doz' && drug.mg_kg_doz !== undefined) {
    if (Array.isArray(drug.mg_kg_doz)) {
      rangeMgKgPerDose = drug.mg_kg_doz;
      targetMgKgPerDose = (drug.mg_kg_doz[0] + drug.mg_kg_doz[1]) / 2;
      steps.push(
        `Aralık [${drug.mg_kg_doz[0]}–${drug.mg_kg_doz[1]} mg/kg/doz] ortası alındı: ${formatTrNumber(
          targetMgKgPerDose
        )} mg/kg/doz`
      );
    } else {
      targetMgKgPerDose = drug.mg_kg_doz;
    }
    rawEngineMgPerDose = weightKg * targetMgKgPerDose;
    steps.push(
      `mg = ${formatTrNumber(weightKg)} kg × ${formatTrNumber(
        targetMgKgPerDose
      )} mg/kg = ${formatTrNumber(rawEngineMgPerDose)} mg`
    );
  } else if (drug.doz_baz === 'mg_kg_gun' && drug.mg_kg_gun !== undefined) {
    let targetMgKgDay: number;
    if (Array.isArray(drug.mg_kg_gun)) {
      rangeMgKgPerDose = [
        drug.mg_kg_gun[0] / frequencyPerDay,
        drug.mg_kg_gun[1] / frequencyPerDay,
      ];
      targetMgKgDay = (drug.mg_kg_gun[0] + drug.mg_kg_gun[1]) / 2;
    } else {
      targetMgKgDay = drug.mg_kg_gun;
    }
    targetMgKgPerDose = targetMgKgDay / frequencyPerDay;
    rawEngineMgPerDose = (weightKg * targetMgKgDay) / frequencyPerDay;
    steps.push(
      `Günlük mg = ${formatTrNumber(weightKg)} kg × ${formatTrNumber(
        targetMgKgDay
      )} mg/kg/gün ÷ ${frequencyPerDay} doz = ${formatTrNumber(rawEngineMgPerDose)} mg/doz`
    );
  }

  // 7) Maksimum tek doz ve günlük doz tavan kontrolü (motor çıktısı)
  let maxDoseCapped = false;
  let engineMgPerDose = rawEngineMgPerDose;

  if (engineMgPerDose > drug.maks_tek_doz_mg) {
    engineMgPerDose = drug.maks_tek_doz_mg;
    maxDoseCapped = true;
    warnings.push(
      `Hesaplanan tek doz (${formatTrNumber(rawEngineMgPerDose)} mg) maksimum tek doz sınırını (${drug.maks_tek_doz_mg} mg) aştığı için ${drug.maks_tek_doz_mg} mg ile sınırlandırıldı.`
    );
    steps.push(`Maksimum tek doz tavanı uygulandı: ${drug.maks_tek_doz_mg} mg`);
  }

  if (engineMgPerDose * frequencyPerDay > drug.maks_gunluk_doz_mg) {
    engineMgPerDose = drug.maks_gunluk_doz_mg / frequencyPerDay;
    maxDoseCapped = true;
    warnings.push(
      `Günlük toplam doz maksimum günlük sınırı (${drug.maks_gunluk_doz_mg} mg/gün) aştığı için sınırlandırıldı.`
    );
  }

  const engineRawMl = engineMgPerDose / secilenForm.konsantrasyon_mg_ml;
  const engineRoundedMl = roundToStep(engineRawMl, secilenForm.olcek_adimi_ml);
  const engineFinalMg =
    Math.round(engineRoundedMl * secilenForm.konsantrasyon_mg_ml * 100) / 100;

  // 8) Elle düzenleme (manual override) veya aralık dışı kontrolü
  let manualOverrideActive = false;
  let finalMlPerDose = engineRoundedMl;
  let finalMgPerDose = engineFinalMg;
  let kilitli = false;
  let status: DoseCalculationResult['status'] = maxDoseCapped
    ? 'MAKS_DOZ_SINIRLANDI'
    : 'UYGUN';

  if (typeof manualDoseMgOverride === 'number' && manualDoseMgOverride > 0) {
    manualOverrideActive = true;
    // Maksimum doz aşımı kesin olarak ENGELLENİR ve reçete kilitlenir!
    if (
      manualDoseMgOverride > drug.maks_tek_doz_mg ||
      manualDoseMgOverride * frequencyPerDay > drug.maks_gunluk_doz_mg
    ) {
      kilitli = true;
      status = 'ARALIK_DISI_KILITLI';
      redAlerts.push(
        `MAKSİMUM DOZ AŞIMI ENGELLENDİ: Girilen doz (${formatTrNumber(
          manualDoseMgOverride
        )} mg/doz; günlük ${formatTrNumber(
          manualDoseMgOverride * frequencyPerDay
        )} mg) formüler maksimum sınırını (tek doz maks ${
          drug.maks_tek_doz_mg
        } mg / günlük maks ${drug.maks_gunluk_doz_mg} mg) aşıyor! Reçete "Taslak – Kilitli" durumuna alındı.`
      );
      finalMgPerDose = manualDoseMgOverride;
      finalMlPerDose = roundToStep(
        manualDoseMgOverride / secilenForm.konsantrasyon_mg_ml,
        secilenForm.olcek_adimi_ml
      );
    } else {
      finalMlPerDose = roundToStep(
        manualDoseMgOverride / secilenForm.konsantrasyon_mg_ml,
        secilenForm.olcek_adimi_ml
      );
      finalMgPerDose =
        Math.round(finalMlPerDose * secilenForm.konsantrasyon_mg_ml * 100) / 100;

      // Terapötik aralık dışı kontrolü
      if (rangeMgKgPerDose) {
        const manualMgKg = finalMgPerDose / weightKg;
        if (
          manualMgKg < rangeMgKgPerDose[0] * 0.85 ||
          manualMgKg > rangeMgKgPerDose[1] * 1.15
        ) {
          kilitli = true;
          status = 'ARALIK_DISI_KILITLI';
          redAlerts.push(
            `ARALIK DIŞI DOZ UYARISI: Elle girilen doz (${formatTrNumber(
              manualMgKg
            )} mg/kg/doz), güvenli formüler aralığının [${rangeMgKgPerDose[0]}–${
              rangeMgKgPerDose[1]
            } mg/kg/doz] dışındadır. Reçete "Taslak – Kilitli" tutuldu.`
          );
        }
      } else if (targetMgKgPerDose !== null) {
        const manualMgKg = finalMgPerDose / weightKg;
        if (
          manualMgKg < targetMgKgPerDose * 0.7 ||
          manualMgKg > targetMgKgPerDose * 1.25
        ) {
          kilitli = true;
          status = 'ARALIK_DISI_KILITLI';
          redAlerts.push(
            `ARALIK DIŞI DOZ UYARISI: Elle girilen doz (${formatTrNumber(
              manualMgKg
            )} mg/kg/doz), hedef dozdan (${formatTrNumber(
              targetMgKgPerDose
            )} mg/kg/doz) belirgin sapma gösteriyor. Reçete "Taslak – Kilitli" tutuldu.`
          );
        }
      }
    }
  }

  // 9) Yuvarlama sonrası mg/kg tekrar kontrolü
  const actualMgKgPostRounding =
    weightKg > 0 ? Math.round((finalMgPerDose / weightKg) * 100) / 100 : null;
  steps.push(
    `mL = ${formatTrNumber(engineMgPerDose)} mg ÷ ${secilenForm.konsantrasyon_mg_ml} mg/mL = ${formatTrNumber(
      engineRawMl
    )} mL → ölçek adımına (${secilenForm.olcek_adimi_ml} mL) yuvarlandı: ${formatTrNumber(
      finalMlPerDose
    )} mL (${formatTrNumber(finalMgPerDose)} mg)`
  );
  if (actualMgKgPostRounding !== null && drug.doz_baz !== 'sabit_mg_gun') {
    steps.push(
      `Yuvarlama sonrası gerçek doz kontrolü: ${formatTrNumber(
        actualMgKgPostRounding
      )} mg/kg/doz`
    );
  }

  if (finalMgPerDose > drug.maks_tek_doz_mg * 1.02) {
    kilitli = true;
    status = 'ARALIK_DISI_KILITLI';
    redAlerts.push('Yuvarlama sonrası maksimum tek doz sınırı aşıldı – Taslak Kilitli.');
  }

  const dailyTotalMg = Math.round(finalMgPerDose * frequencyPerDay * 100) / 100;
  const totalMlNeeded = finalMlPerDose * frequencyPerDay * durationDays;
  const estimatedBottlesOrBoxes = secilenForm.ambalaj_ml
    ? Math.max(1, Math.ceil(totalMlNeeded / secilenForm.ambalaj_ml))
    : 1;

  const mgKgLabel =
    targetMgKgPerDose !== null
      ? `${formatTrNumber(weightKg)} kg × ${formatTrNumber(targetMgKgPerDose)} mg/kg = ${formatTrNumber(
          rawEngineMgPerDose
        )} mg`
      : `Sabit doz ${formatTrNumber(rawEngineMgPerDose)} mg`;

  const rangeSuffix = rangeMgKgPerDose
    ? ` [Aralık: ${rangeMgKgPerDose[0]}–${rangeMgKgPerDose[1]} mg/kg]`
    : '';

  const formulaSummaryLine = `${mgKgLabel} → ${formatTrNumber(finalMlPerDose)} mL (${secilenForm.konsantrasyon_etiketi})${rangeSuffix}`;
  const displayDoseLine = `Doz: ${formatTrNumber(finalMgPerDose)} mg (${formatTrNumber(
    finalMlPerDose
  )} mL) × ${frequencyPerDay}/gün × ${durationDays} gün`;
  const familyPlainDoseLine = `Günde ${frequencyPerDay} kez, her seferinde ${formatTrNumber(
    finalMlPerDose
  )} mL (${durationDays} gün boyunca; kutudaki dereceli ölçek/enjektör ile ölçünüz).`;

  return {
    drugId: drug.id,
    etkinMadde: drug.etkin_madde,
    secilenForm,
    status,
    kilitli,
    mgPerDose: finalMgPerDose,
    mlPerDose: finalMlPerDose,
    dailyTotalMg,
    frequencyPerDay,
    durationDays,
    estimatedBottlesOrBoxes,
    recommendedMgKg: targetMgKgPerDose,
    rangeMgKg: rangeMgKgPerDose,
    actualMgKgPostRounding,
    maxDoseCapped,
    manualOverrideActive,
    engineSuggestedMgPerDose: engineFinalMg,
    engineSuggestedMlPerDose: engineRoundedMl,
    kiloUsedKg: weightKg,
    kiloSource: weightSource,
    formulaSummaryLine,
    displayDoseLine,
    familyPlainDoseLine,
    calculationSteps: steps,
    warnings,
    redAlerts,
    formularyVersion: FORMULARY_VERSION,
  };
}

/**
 * REÇETE B (OTC) — Saf Deterministik Doz Hesaplama Motoru.
 */
export function calculateOtcDose(params: {
  product: OtcFormularyProduct;
  weightKg: number | null;
  weightSource: WeightSourceBadge;
  ageDays: number | null;
  hasDehydrationOrBloodyStool?: boolean;
  selectedFormId?: string;
}): DoseCalculationResult {
  const {
    product,
    weightKg,
    weightSource,
    ageDays,
    hasDehydrationOrBloodyStool,
    selectedFormId,
  } = params;

  const warnings: string[] = [];
  const redAlerts: string[] = [];
  const steps: string[] = [];

  // 1) Ruhsat durumu doğrulanamayan ürün kesinlikle öneriye alınmaz!
  if (product.ruhsat_satis_durumu === 'Doğrulanmadı') {
    redAlerts.push(
      `${product.etkin_madde}: TİTCK ruhsat durumu "Doğrulanmadı" – öneriye alınmaz.`
    );
    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm: null,
      status: 'DOGRULANMADI_ENGELLI',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Doğrulanmadı – öneriye alınmaz',
      displayDoseLine: 'DOĞRULANMADI – Ruhsat kaydı teyit edilemedi',
      familyPlainDoseLine: 'Kullanılmaz',
      calculationSteps: ['Ruhsat durumu = Doğrulanmadı'],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  // 2) Engelli OTC ürün kontrolü (<2 yaş soğuk algınlığı, loperamid vb.)
  if (product.engelli) {
    redAlerts.push(
      product.engelli_gerekcesi ?? `${product.etkin_madde} pediatride engellidir.`
    );
    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm: null,
      status: 'ENGELLI',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Engelli ürün – hesaplama yapılmaz',
      displayDoseLine: 'ENGELLİ – Güvenlik kuralı nedeniyle önerilmez',
      familyPlainDoseLine: 'Kullanılmaz',
      calculationSteps: ['OTC güvenlik kilidi: engelli = true'],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  // 3) Yaş kontrolü
  if (ageDays === null) {
    redAlerts.push('Yaş bilgisi eksik – OTC uygunluk ve doz kontrolü yapılamadı.');
    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm: null,
      status: 'EKSIK_YAS_KILO',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Yaş/kilo bilgisi eksik',
      displayDoseLine: 'Taslak – Kilitli (Yaş bilgisi eksik)',
      familyPlainDoseLine: 'Hekim kontrolü bekliyor',
      calculationSteps: ['Yaş bilgisi eksik'],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  if (ageDays < product.min_yas_gun) {
    redAlerts.push(
      `${product.etkin_madde}: Minimum yaş sınırı (${product.min_yas_etiketi}) altında olduğundan gizlendi/engellendi.`
    );
    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm: null,
      status: 'YAS_ALTI_ENGELLI',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: `Minimum yaş altı (${ageDays} gün < ${product.min_yas_gun} gün)`,
      displayDoseLine: 'ENGELLİ – Minimum yaş altında',
      familyPlainDoseLine: 'Yaşa uygun değil',
      calculationSteps: [`Minimum yaş kontrolü: ${ageDays} gün < ${product.min_yas_gun} gün`],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  // Dehidratasyonda kontrendike kontrolü (örn. İbuprofen ishal/dehidratasyonda engelli!)
  if (product.dehidratasyonda_kontrendike && hasDehydrationOrBloodyStool) {
    redAlerts.push(
      `${product.etkin_madde}: İshal/dehidratasyon veya kanlı dışkı varlığında akut böbrek hasarı ve GIS kanama riski nedeniyle kontrendikedir.`
    );
    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm: null,
      status: 'ENGELLI',
      kilitli: true,
      mgPerDose: null,
      mlPerDose: null,
      dailyTotalMg: null,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: null,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: 'Dehidratasyon/ishal kontrendikasyonu',
      displayDoseLine: 'ENGELLİ – Dehidratasyonda kontrendike',
      familyPlainDoseLine: 'Kullanılmaz',
      calculationSteps: ['Dehidratasyonda kontrendike kuralı aktif'],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  const secilenForm =
    product.formlar.find((f) => f.form_id === selectedFormId) ?? product.formlar[0];

  // mg/kg bazlı OTC (örn. Parasetamol / İbuprofen)
  if (product.doz_tipi === 'mg_kg_doz' && product.mg_kg_doz && secilenForm.konsantrasyon_mg_ml) {
    if (!weightKg || weightKg <= 0) {
      return {
        drugId: product.id,
        etkinMadde: product.etkin_madde,
        secilenForm,
        status: 'EKSIK_YAS_KILO',
        kilitli: true,
        mgPerDose: null,
        mlPerDose: null,
        dailyTotalMg: null,
        frequencyPerDay: product.gunluk_siklik,
        durationDays: product.sure_siniri_gun,
        estimatedBottlesOrBoxes: null,
        recommendedMgKg: null,
        maxDoseCapped: false,
        manualOverrideActive: false,
        kiloUsedKg: weightKg,
        kiloSource: weightSource,
        formulaSummaryLine: 'Kilo bilgisi eksik – doz hesaplanamadı',
        displayDoseLine: 'Taslak – Kilitli (Kilo eksik)',
        familyPlainDoseLine: 'Tartı bekleniyor',
        calculationSteps: ['Kilo eksik'],
        warnings,
        redAlerts: ['Kilo bilgisi eksik – doz hesaplanamadı'],
        formularyVersion: OTC_FORMULARY_VERSION,
      };
    }

    const range: [number, number] | undefined = Array.isArray(product.mg_kg_doz)
      ? product.mg_kg_doz
      : undefined;
    const targetMgKg = Array.isArray(product.mg_kg_doz)
      ? (product.mg_kg_doz[0] + product.mg_kg_doz[1]) / 2
      : product.mg_kg_doz;

    let rawMg = weightKg * targetMgKg;
    let maxCapped = false;
    if (product.maks_tek_doz_mg && rawMg > product.maks_tek_doz_mg) {
      rawMg = product.maks_tek_doz_mg;
      maxCapped = true;
    }

    const mlRounded = roundToStep(
      rawMg / secilenForm.konsantrasyon_mg_ml,
      secilenForm.olcek_adimi_ml
    );
    const finalMg =
      Math.round(mlRounded * secilenForm.konsantrasyon_mg_ml * 100) / 100;

    steps.push(
      `${formatTrNumber(weightKg)} kg × ${formatTrNumber(targetMgKg)} mg/kg = ${formatTrNumber(
        rawMg
      )} mg → ${formatTrNumber(mlRounded)} mL (${secilenForm.konsantrasyon_etiketi})`
    );

    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm,
      status: maxCapped ? 'MAKS_DOZ_SINIRLANDI' : 'UYGUN',
      kilitli: false,
      mgPerDose: finalMg,
      mlPerDose: mlRounded,
      dailyTotalMg: Math.round(finalMg * product.gunluk_siklik * 100) / 100,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: 1,
      recommendedMgKg: targetMgKg,
      rangeMgKg: range,
      actualMgKgPostRounding: Math.round((finalMg / weightKg) * 100) / 100,
      maxDoseCapped: maxCapped,
      manualOverrideActive: false,
      engineSuggestedMgPerDose: finalMg,
      engineSuggestedMlPerDose: mlRounded,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: `${formatTrNumber(weightKg)} kg × ${formatTrNumber(
        targetMgKg
      )} mg/kg = ${formatTrNumber(rawMg)} mg → ${formatTrNumber(mlRounded)} mL (${
        secilenForm.konsantrasyon_etiketi
      })`,
      displayDoseLine: `Doz: ${formatTrNumber(finalMg)} mg (${formatTrNumber(
        mlRounded
      )} mL) × ${product.gunluk_siklik}/gün (gerektiğinde, maks ${product.sure_siniri_gun} gün)`,
      familyPlainDoseLine: `Gerektiğinde günde en fazla ${
        product.gunluk_siklik
      } kez, her seferinde ${formatTrNumber(
        mlRounded
      )} mL (dereceli ölçek/enjektör ile, en fazla ${product.sure_siniri_gun} gün).`,
      calculationSteps: steps,
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  // Yaşa kademeli elementel mg (örn. Elementel Çinko: <6 ay 10 mg/gün, ≥6 ay 20 mg/gün, 10–14 gün)
  if (
    product.doz_tipi === 'yas_kademeli_mg' &&
    product.yas_kademeli_doz &&
    secilenForm.konsantrasyon_mg_ml
  ) {
    const isSixMonthsOrOlder = ageDays >= 180;
    const dailyMg = isSixMonthsOrOlder
      ? product.yas_kademeli_doz.alti_ay_ustu_mg_gun
      : product.yas_kademeli_doz.alti_ay_alti_mg_gun;
    const mlPerDose = roundToStep(
      dailyMg / secilenForm.konsantrasyon_mg_ml,
      secilenForm.olcek_adimi_ml
    );
    const ageBandLabel = isSixMonthsOrOlder ? '≥6 ay' : '<6 ay';
    const summaryLine = `${ageBandLabel} protokolü: ${dailyMg} mg/gün → ${formatTrNumber(
      mlPerDose
    )} mL (${secilenForm.konsantrasyon_etiketi}) × 10–14 gün`;

    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm,
      status: 'UYGUN',
      kilitli: false,
      mgPerDose: dailyMg,
      mlPerDose,
      dailyTotalMg: dailyMg,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: 1,
      recommendedMgKg: null,
      maxDoseCapped: false,
      manualOverrideActive: false,
      engineSuggestedMgPerDose: dailyMg,
      engineSuggestedMlPerDose: mlPerDose,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: summaryLine,
      displayDoseLine: `Doz: ${dailyMg} mg (${formatTrNumber(
        mlPerDose
      )} mL) × 1/gün × 10–14 gün`,
      familyPlainDoseLine: `Günde 1 kez ${formatTrNumber(
        mlPerDose
      )} mL (${dailyMg} mg elementel çinko), 10–14 gün boyunca kutudaki ölçekle veriniz.`,
      calculationSteps: [summaryLine],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  // ORS: 10 mL/kg her sulu dışkı sonrası (deterministik kilo hesabı)
  if (product.doz_tipi === 'sase_plani') {
    const mlPerStool =
      weightKg && weightKg > 0
        ? roundToStep(weightKg * 10, 5)
        : product.sabit_doz_ml ?? 60;
    const summaryLine =
      weightKg && weightKg > 0
        ? `${formatTrNumber(weightKg)} kg × 10 mL/kg = ${formatTrNumber(
            mlPerStool
          )} mL (her sulu dışkılama sonrası; 1 saşe / 200 mL su)`
        : 'Her sulu dışkılama sonrası 50–100 mL hazırlanan ORS çözeltisi';

    return {
      drugId: product.id,
      etkinMadde: product.etkin_madde,
      secilenForm,
      status: 'UYGUN',
      kilitli: false,
      mgPerDose: null,
      mlPerDose: mlPerStool,
      dailyTotalMg: null,
      frequencyPerDay: product.gunluk_siklik,
      durationDays: product.sure_siniri_gun,
      estimatedBottlesOrBoxes: 1,
      recommendedMgKg: 10,
      maxDoseCapped: false,
      manualOverrideActive: false,
      kiloUsedKg: weightKg,
      kiloSource: weightSource,
      formulaSummaryLine: summaryLine,
      displayDoseLine: `Doz: Her sulu dışkı sonrası ${formatTrNumber(
        mlPerStool
      )} mL ORS × ${product.sure_siniri_gun} gün`,
      familyPlainDoseLine: `1 saşeyi 200 mL kaynatılmış ılıtılmış suda eritiniz; her sulu kaka sonrasında yaklaşık ${formatTrNumber(
        mlPerStool
      )} mL kaşıkla/küçük yudumlarla içiriniz.`,
      calculationSteps: [summaryLine],
      warnings,
      redAlerts,
      formularyVersion: OTC_FORMULARY_VERSION,
    };
  }

  // Sabit / damla / topikal destek ürünler
  const planDesc =
    product.sabit_doz_aciklama ?? `Günde ${product.gunluk_siklik} kez × ${product.sure_siniri_gun} gün`;
  return {
    drugId: product.id,
    etkinMadde: product.etkin_madde,
    secilenForm,
    status: 'UYGUN',
    kilitli: false,
    mgPerDose: null,
    mlPerDose: product.sabit_doz_ml ?? null,
    dailyTotalMg: null,
    frequencyPerDay: product.gunluk_siklik,
    durationDays: product.sure_siniri_gun,
    estimatedBottlesOrBoxes: 1,
    recommendedMgKg: null,
    maxDoseCapped: false,
    manualOverrideActive: false,
    kiloUsedKg: weightKg,
    kiloSource: weightSource,
    formulaSummaryLine: `${secilenForm.ad} — ${secilenForm.konsantrasyon_etiketi}`,
    displayDoseLine: `Doz: ${planDesc} (süre sınırı: ${product.sure_siniri_gun} gün)`,
    familyPlainDoseLine: planDesc,
    calculationSteps: [planDesc],
    warnings,
    redAlerts,
    formularyVersion: OTC_FORMULARY_VERSION,
  };
}

/**
 * Reçete A'daki bir ilaç ile Reçete B'deki (OTC) bir ürün arasında etkin madde
 * veya terapötik sınıf mükerrerliği (ör. çift sistemik çinko, çift antipiretik,
 * çift antihistaminik) olup olmadığını kontrol eder.
 */
export function detectRxAndOtcOverlap(
  rxDrug: FormularyDrug,
  otcProduct: OtcFormularyProduct
): { overlaps: boolean; reason?: string } {
  const rxIng = rxDrug.etkin_madde.toLocaleLowerCase('tr-TR');
  const otcIng = otcProduct.etkin_madde.toLocaleLowerCase('tr-TR');
  const rxClass = rxDrug.ilac_sinifi.toLocaleLowerCase('tr-TR');
  const otcCat = otcProduct.kategori.toLocaleLowerCase('tr-TR');

  // 1) Doğrudan aynı etkin madde (örn. Parasetamol <-> Parasetamol)
  if (
    otcProduct.doz_tipi !== 'topikal' &&
    (rxIng.includes(otcIng) || otcIng.includes(rxIng))
  ) {
    return {
      overlaps: true,
      reason: `"${otcProduct.etkin_madde}" etkin maddesi Reçete A'da zaten mevcut (${rxDrug.etkin_madde}).`,
    };
  }

  // 2) Sistemik Çinko mükerrerliği (topikal çinko oksit pişik kremi hariç!)
  const rxIsSystemicZinc =
    rxDrug.yol === 'PO' &&
    (rxDrug.id.includes('cinko') || rxIng.includes('elementel çinko') || rxIng.includes('çinko sülfat'));
  const otcIsSystemicZinc =
    otcProduct.doz_tipi !== 'topikal' &&
    (otcProduct.id.includes('cinko') || otcIng.includes('elementel çinko'));
  if (rxIsSystemicZinc && otcIsSystemicZinc) {
    return {
      overlaps: true,
      reason: `Sistemik elementel çinko Reçete A'da (${rxDrug.etkin_madde}) yer aldığı için çift çinko dozunu önlemek üzere mükerrer tespit edildi.`,
    };
  }

  // 3) Antipiretik / Analjezik sınıf çakışması
  const rxIsAntipyretic = rxClass.includes('antipiretik') || rxIng.includes('parasetamol') || rxIng.includes('ibuprofen');
  const otcIsAntipyretic =
    otcProduct.doz_tipi === 'mg_kg_doz' &&
    (otcCat.includes('antipiretik') || otcIng.includes('parasetamol') || otcIng.includes('ibuprofen'));
  if (rxIsAntipyretic && otcIsAntipyretic) {
    return {
      overlaps: true,
      reason: `Reçete A'da antipiretik (${rxDrug.etkin_madde}) varken Reçete B'de ikinci antipiretik (${otcProduct.etkin_madde}) çakışması saptandı.`,
    };
  }

  // 4) Sistemik Antihistaminik sınıf çakışması
  const rxIsAntihistamine =
    rxClass.includes('antihistaminik') ||
    /(setirizin|desloratadin|levosetirizin|hidroksizin|klorfeniramin)/.test(rxIng);
  const otcIsAntihistamine =
    otcCat.includes('antihistaminik') ||
    /(setirizin|desloratadin|levosetirizin|hidroksizin|klorfeniramin|difenhidramin)/.test(otcIng);
  if (rxIsAntihistamine && otcIsAntihistamine) {
    return {
      overlaps: true,
      reason: `Reçete A ve Reçete B arasında mükerrer antihistaminik çakışması saptandı.`,
    };
  }

  return { overlaps: false };
}

/**
 * Reçete B'ye otomatik eklenen OTC önerilerinden Reçete A ile mükerrer olanları ayıklar.
 */
export function deduplicateOtcAgainstReceteA(params: {
  receteA: PrescriptionDraftItem[];
  candidateOtcItems: OtcDraftItem[];
}): {
  filteredOtcItems: OtcDraftItem[];
  skippedDuplicates: string[];
} {
  const activeRx = params.receteA.filter((i) => i.hekimOnayDurumu !== 'reddedildi');
  const filteredOtcItems: OtcDraftItem[] = [];
  const skippedDuplicates: string[] = [];

  for (const otc of params.candidateOtcItems) {
    const conflictRx = activeRx.find(
      (rx) => detectRxAndOtcOverlap(rx.drug, otc.product).overlaps
    );
    if (conflictRx) {
      const detail = detectRxAndOtcOverlap(conflictRx.drug, otc.product).reason!;
      skippedDuplicates.push(detail);
      continue;
    }
    filteredOtcItems.push(otc);
  }

  return { filteredOtcItems, skippedDuplicates };
}

/**
 * Önceki ilaçlar (örn. seftriakson), alerjiler ve Reçete A ↔ Reçete B etkin madde tekrarı / etkileşim kontrolü.
 */
export function evaluateMedicationConflicts(params: {
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  priorMedications: string[];
  allergies: string[];
}): {
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  crossWarnings: string[];
} {
  const crossWarnings: string[] = [];
  const priorLower = params.priorMedications.map((m) => m.toLowerCase());
  const allergyLower = params.allergies.map((a) => a.toLowerCase());

  const hadCeftriaxone = priorLower.some((m) => m.includes('seftriakson'));
  const hadAnyAntibiotic = priorLower.some((m) =>
    /(seftriakson|amoksisilin|klavulanat|azitromisin|sefiksim|antibiyotik)/.test(m)
  );

  const updatedA = params.receteA.map((item) => {
    const warnings = [...item.cakismaUyarilari];

    // Önceki antibiyotik / seftriakson çakışması
    if (item.drug.antibiyotik_mi && hadAnyAntibiotic) {
      warnings.push(
        `Önceki antibiyotik kullanımı (${params.priorMedications.join(
          ', '
        )}) mevcut: Tekrar/ardışık antibiyotik başlanmadan önce antibiyotik ilişkili ishal olasılığını ve dışkı kültürü gerekliliğini değerlendiriniz.`
      );
    }
    if (item.drug.ilac_sinifi === 'sefalosporin_antibiyotik' && hadCeftriaxone) {
      warnings.push(
        'ÇAKIŞMA UYARISI: Yakın zamanda seftriakson (3. kuşak sefalosporin) kullanım öyküsü var; ardışık sefalosporin kullanımı ishali ağırlaştırabilir!'
      );
    }

    // Alerji kontrolü
    for (const al of allergyLower) {
      if (
        (al.includes('penisilin') || al.includes('beta-laktam')) &&
        (item.drug.ilac_sinifi.includes('betalaktam') ||
          item.drug.ilac_sinifi.includes('sefalosporin'))
      ) {
        warnings.push(
          `ALERJİ UYARISI: Hastada "${al}" alerji kaydı var; ${item.drug.etkin_madde} çapraz reaksiyon açısından kontrendike olabilir!`
        );
      }
      if (item.drug.etkin_madde.toLowerCase().includes(al)) {
        warnings.push(
          `ALERJİ UYARISI: Hastada doğrudan ${item.drug.etkin_madde} alerjisi kayıtlı!`
        );
      }
    }

    return {
      ...item,
      cakismaUyarilari: Array.from(new Set(warnings)),
    };
  });

  // Reçete A ve B arasında etkin madde / sınıf tekrarı (çift çinko, antipiretik, antihistaminik vb.)
  const activeRxItems = updatedA.filter((i) => i.hekimOnayDurumu !== 'reddedildi');

  const updatedB = params.receteB.map((otcItem) => {
    const warnings = [...otcItem.cakismaUyarilari];

    for (const rxItem of activeRxItems) {
      const overlap = detectRxAndOtcOverlap(rxItem.drug, otcItem.product);
      if (overlap.overlaps) {
        const msg = `MÜKERRER ETKİN MADDE / SINIF UYARISI: ${overlap.reason} Çift doz riskini önlemek için yalnızca birini seçiniz.`;
        warnings.push(msg);
        crossWarnings.push(msg);
      }
    }

    return {
      ...otcItem,
      cakismaUyarilari: Array.from(new Set(warnings)),
    };
  });

  return {
    receteA: updatedA,
    receteB: updatedB,
    crossWarnings: Array.from(new Set(crossWarnings)),
  };
}

/**
 * LLM tarafından aday gösterilen ID listesini doğrular:
 * - Formülerde olmayan ID'leri kesin olarak eler ve engelli listesine yazar.
 * - Yaş altı, doğrulanmamış ve engelli ürünleri filtreleyip "engelliIlaclar" listesine gerekçesiyle ekler.
 */
export function buildSafeDualPrescriptionDraft(params: {
  candidateRxIds: Array<{ drugId: string; onTaniId?: string; formId?: string }>;
  candidateOtcIds: Array<{ productId: string; onTaniId?: string; formId?: string }>;
  weightAge: WeightAgeResolution;
  priorMedications: string[];
  allergies: string[];
  hasDehydrationOrBloodyStool: boolean;
  alwaysShowPediatricBlockedReference?: boolean;
}): {
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  blockedNotices: BlockedDrugNotice[];
  crossWarnings: string[];
} {
  const blockedNotices: BlockedDrugNotice[] = [];
  const receteARaw: PrescriptionDraftItem[] = [];
  const receteBRaw: OtcDraftItem[] = [];

  const seenRx = new Set<string>();
  for (const cand of params.candidateRxIds) {
    if (seenRx.has(cand.drugId)) continue;
    seenRx.add(cand.drugId);

    const drug = findFormularyDrugById(cand.drugId);
    if (!drug) {
      blockedNotices.push({
        id: `NON_FORMULARY_RX_${cand.drugId}`,
        etkinMadde: cand.drugId,
        kaynak: 'REÇETE_A',
        sebepKodu: 'ENGELLI',
        gerekce: `Formüler dışı ilaç önerisi ("${cand.drugId}") güvenlik duvarı tarafından engellendi.`,
      });
      continue;
    }

    const doz = calculateRxDose({
      drug,
      weightKg: params.weightAge.kiloKg,
      weightSource: params.weightAge.kiloKaynagi,
      ageDays: params.weightAge.yasGun,
      selectedFormId: cand.formId ?? drug.formlar[0]?.form_id,
    });

    if (doz.status === 'ENGELLI' || doz.status === 'YAS_ALTI_ENGELLI') {
      blockedNotices.push({
        id: `BLOCKED_RX_${drug.id}`,
        etkinMadde: drug.etkin_madde,
        kaynak: 'REÇETE_A',
        sebepKodu: doz.status === 'ENGELLI' ? 'ENGELLI' : 'YAS_ALTI',
        gerekce: doz.redAlerts[0] ?? drug.engelli_gerekcesi ?? 'Pediatrik güvenlik engeli',
      });
      continue;
    }

    receteARaw.push({
      kalemId: `RX-${drug.id}`,
      iliskiliOnTaniId: cand.onTaniId,
      drug,
      secilenFormId: cand.formId ?? drug.formlar[0]?.form_id ?? '',
      dozSonucu: doz,
      yol: drug.yol,
      antibiyotikHekimEvetOnayi: false, // Antibiyotik yalnızca hekim açıkça "Evet" işaretlerse aktifleşir
      kulturAntibiyogramNotu: drug.kultur_notu_zorunlu
        ? 'Ampirik antibiyotik başlama kararı hekime aittir; dışkı kültürü/antibiyogram sonucu çıkana kadar klinik tabloya göre değerlendirilmeli ve sonuçla daraltılmalıdır.'
        : undefined,
      cakismaUyarilari: [],
      hekimOnayDurumu: 'bekliyor',
      elleDuzenlendiMi: false,
    });
  }

  const seenOtc = new Set<string>();
  for (const cand of params.candidateOtcIds) {
    if (seenOtc.has(cand.productId)) continue;
    seenOtc.add(cand.productId);

    const product = findOtcProductById(cand.productId);
    if (!product) {
      blockedNotices.push({
        id: `NON_FORMULARY_OTC_${cand.productId}`,
        etkinMadde: cand.productId,
        kaynak: 'REÇETE_B',
        sebepKodu: 'ENGELLI',
        gerekce: `OTC formüler dışı ürün önerisi ("${cand.productId}") güvenlik duvarı tarafından engellendi.`,
      });
      continue;
    }

    const doz = calculateOtcDose({
      product,
      weightKg: params.weightAge.kiloKg,
      weightSource: params.weightAge.kiloKaynagi,
      ageDays: params.weightAge.yasGun,
      hasDehydrationOrBloodyStool: params.hasDehydrationOrBloodyStool,
      selectedFormId: cand.formId ?? product.formlar[0]?.form_id,
    });

    if (
      doz.status === 'ENGELLI' ||
      doz.status === 'YAS_ALTI_ENGELLI' ||
      doz.status === 'DOGRULANMADI_ENGELLI'
    ) {
      blockedNotices.push({
        id: `BLOCKED_OTC_${product.id}`,
        etkinMadde: product.etkin_madde,
        kaynak: 'REÇETE_B',
        sebepKodu:
          doz.status === 'DOGRULANMADI_ENGELLI'
            ? 'DOGRULANMADI'
            : doz.status === 'YAS_ALTI_ENGELLI'
            ? 'YAS_ALTI'
            : 'ENGELLI',
        gerekce:
          doz.redAlerts[0] ?? product.engelli_gerekcesi ?? 'OTC güvenlik/yaş engeli',
      });
      continue;
    }

    const ticariMetin =
      product.ticari_urun_ornekleri.length > 0
        ? `Örnek ürün: ${product.ticari_urun_ornekleri
            .slice(0, 3)
            .join(', ')} — örnek ürün, eşdeğerleri olabilir (${product.ruhsat_satis_durumu})`
        : `Eşdeğer TİTCK ruhsatlı ürün (${product.ruhsat_satis_durumu})`;

    receteBRaw.push({
      kalemId: `OTC-${product.id}`,
      iliskiliOnTaniId: cand.onTaniId,
      product,
      secilenFormId: cand.formId ?? product.formlar[0]?.form_id ?? '',
      dozSonucu: doz,
      ornekUrunNotu: ticariMetin,
      cakismaUyarilari: [],
      hekimOnayDurumu: 'bekliyor',
      elleDuzenlendiMi: false,
    });
  }

  // Bebek ishal vakalarında standart kontrendike/engelli ilaç uyarılarını şeffaf biçimde engelli listesinde göster
  if (params.alwaysShowPediatricBlockedReference !== false) {
    for (const blockedDrug of FORMULARY_DRUGS.filter((d) => d.engelli)) {
      if (!blockedNotices.some((b) => b.id === `BLOCKED_RX_${blockedDrug.id}`)) {
        blockedNotices.push({
          id: `BLOCKED_RX_${blockedDrug.id}`,
          etkinMadde: blockedDrug.etkin_madde,
          kaynak: 'REÇETE_A',
          sebepKodu: 'ENGELLI',
          gerekce: blockedDrug.engelli_gerekcesi ?? 'Pediatride kontrendike/engelli',
        });
      }
    }
    for (const blockedOtc of OTC_PRODUCTS.filter(
      (p) => p.engelli || p.ruhsat_satis_durumu === 'Doğrulanmadı'
    )) {
      if (!blockedNotices.some((b) => b.id === `BLOCKED_OTC_${blockedOtc.id}`)) {
        blockedNotices.push({
          id: `BLOCKED_OTC_${blockedOtc.id}`,
          etkinMadde: blockedOtc.etkin_madde,
          kaynak: 'REÇETE_B',
          sebepKodu:
            blockedOtc.ruhsat_satis_durumu === 'Doğrulanmadı'
              ? 'DOGRULANMADI'
              : 'ENGELLI',
          gerekce:
            blockedOtc.engelli_gerekcesi ??
            'Pediatrik OTC güvenlik kuralı gereği önerilmez',
        });
      }
    }
  }

  const conflictChecked = evaluateMedicationConflicts({
    receteA: receteARaw,
    receteB: receteBRaw,
    priorMedications: params.priorMedications,
    allergies: params.allergies,
  });

  return {
    receteA: conflictChecked.receteA,
    receteB: conflictChecked.receteB,
    blockedNotices,
    crossWarnings: conflictChecked.crossWarnings,
  };
}

/**
 * LLM serbest metninde herhangi bir ilaç için yanlış mg veya mL sayısı üretilmişse
 * deterministik doz motorunun çıktısıyla doğrular ve motor değeriyle düzeltir!
 */
export function sanitizeLlmNumbersInText(
  llmText: string,
  calculatedResults: DoseCalculationResult[]
): { sanitizedText: string; corrections: string[] } {
  let output = llmText;
  const corrections: string[] = [];

  for (const res of calculatedResults) {
    // Yalnızca mg ve mL dozu hesaplanan sistemik ilaç kalemlerini doğrula (saşe sulandırma hacmi olan "200 mL su" gibi ifadeleri bozma)
    if (res.mgPerDose === null || res.mlPerDose === null) continue;
    const drugNameParts = res.etkinMadde
      .split(/[\s+/()-]+/)
      .filter((w) => w.length >= 4 && w.toLocaleLowerCase('tr-TR') !== 'oral');
    if (drugNameParts.length === 0) continue;

    const primaryToken = drugNameParts[0];
    // "|" veya satır sonu ile ayrılmış kendi segmenti içinde denetle
    const segmentRegex = new RegExp(
      `([^\\n|]*${primaryToken}[^\\n|]*)`,
      'gi'
    );

    output = output.replace(segmentRegex, (segment) => {
      let updatedSegment = segment;

      const expectedMgStr = formatTrNumber(res.mgPerDose!);
      updatedSegment = updatedSegment.replace(
        /(\d+(?:[.,]\d+)?)\s*mg(?!\s*\/\s*(?:\d+\s*ml|kg))/gi,
        (fullMatch, numPart: string) => {
          const parsed = parseFloat(numPart.replace(',', '.'));
          if (Math.abs(parsed - res.mgPerDose!) > 0.05) {
            corrections.push(
              `${res.etkinMadde}: LLM metnindeki "${fullMatch}" değeri doz motoru çıktısı olan "${expectedMgStr} mg" ile düzeltildi.`
            );
            return `${expectedMgStr} mg`;
          }
          return fullMatch;
        }
      );

      const expectedMlStr = formatTrNumber(res.mlPerDose!);
      updatedSegment = updatedSegment.replace(
        /(?<!\/\s*)(\d+(?:[.,]\d+)?)\s*ml\b/gi,
        (fullMatch, numPart: string) => {
          const parsed = parseFloat(numPart.replace(',', '.'));
          if (Math.abs(parsed - res.mlPerDose!) > 0.05) {
            corrections.push(
              `${res.etkinMadde}: LLM metnindeki "${fullMatch}" değeri doz motoru çıktısı olan "${expectedMlStr} mL" ile düzeltildi.`
            );
            return `${expectedMlStr} mL`;
          }
          return fullMatch;
        }
      );

      return updatedSegment;
    });
  }

  return { sanitizedText: output, corrections };
}

export const IRON_PROPHYLAXIS_DRUG_ID = 'demir_profilaksi_receteli';
export const VITAMIN_D_OTC_ID = 'otc_d_vitamini_profilaksi';

export interface IronProphylaxisResult {
  item: PrescriptionDraftItem | null;
  modeId: string | null;
  modeKind: IronModeKind | null;
  category: IronCategory;
  note: string | null;
  dataStatus: ProphylaxisStatus;
}

/**
 * Elementer demir profilaksisi — saf deterministik hesap. TÜM sayılar `data/prophylaxis.json`dan gelir.
 * İki mod: (a) fixed_mg_day, (b) mg_per_kg_day; hangisinin aktif olduğu dosyadaki `active` alanından okunur.
 * verified:false iken hiçbir doz hesaplanmaz.
 */
export function calculateIronProphylaxisDraft(params: {
  weightKg: number | null;
  weightSource: WeightSourceBadge;
  ageDays: number | null;
  category: IronCategory;
  data?: ProphylaxisData;
}): IronProphylaxisResult {
  const data = params.data ?? getProphylaxisData();
  const dataStatus = getProphylaxisStatus(data);
  const base = {
    item: null,
    modeId: null,
    modeKind: null,
    category: params.category,
    dataStatus,
  };
  if (!dataStatus.usable) return { ...base, note: dataStatus.message };

  const iron = data.items.iron;
  const mode = iron.modes.find((m) => m.active && m.appliesTo === params.category);
  if (!mode) {
    return {
      ...base,
      note: `Dosyada "${params.category}" kategorisi için aktif demir modu tanımlı değil; doz hesaplanmadı.`,
    };
  }
  if (params.ageDays === null) {
    return { ...base, note: 'Yaş bilgisi eksik – demir profilaksisi hesaplanamadı.' };
  }
  if (params.ageDays < mode.minAgeDays) {
    return {
      ...base,
      modeId: mode.id,
      modeKind: mode.mode,
      note: `Dosyadaki başlangıç yaşı (${mode.minAgeDays} gün) öncesi – demir profilaksisine henüz başlanmaz.`,
    };
  }
  if (params.ageDays > mode.maxAgeDays) {
    return {
      ...base,
      modeId: mode.id,
      modeKind: mode.mode,
      note: `Dosyadaki üst yaş sınırı (${mode.maxAgeDays} gün) aşıldı – bu mod için doz hesaplanmadı.`,
    };
  }

  const formId = `demir_profilaksi_${mode.id}`;
  const drug: FormularyDrug = {
    id: IRON_PROPHYLAXIS_DRUG_ID,
    etkin_madde: 'Elementer Demir (Profilaksi / prophylaxis.json)',
    ticari_ornekler: [],
    endikasyonlar: [],
    doz_baz: mode.mode === 'fixed_mg_day' ? 'sabit_mg_gun' : 'mg_kg_doz',
    sabit_mg_gun: mode.mode === 'fixed_mg_day' ? mode.mgPerDay : undefined,
    mg_kg_doz: mode.mode === 'mg_per_kg_day' ? mode.mgPerKgPerDay : undefined,
    gunluk_bolunme: 1,
    varsayilan_gun: 30,
    maks_tek_doz_mg: mode.maxMgPerDay,
    maks_gunluk_doz_mg: mode.maxMgPerDay,
    yol: 'PO',
    formlar: [
      {
        form_id: formId,
        ad: iron.product.label,
        tip: 'damla',
        konsantrasyon_mg_ml: iron.product.concentrationMgPerMl,
        konsantrasyon_etiketi: `${formatTrNumber(iron.product.concentrationMgPerMl)} mg/mL`,
        olcek_adimi_ml: iron.product.scaleStepMl,
      },
    ],
    min_yas_gun: mode.minAgeDays,
    kontrendikasyonlar: ['Hemokromatozis / hemosiderozis', 'Demir yüklenmesi olan anemiler'],
    etkilesimler: ['cinko_preparatlari', 'kalsiyum_sut_urunleri'],
    ilac_sinifi: 'demir_profilaksi',
    antibiyotik_mi: false,
    yuksek_risk: false,
    engelli: false,
    kaynak_notu: `Kaynak: ${data.source.name} (${data.source.edition}) – ${data.source.url}`,
  };
  const doz = calculateRxDose({
    drug,
    weightKg: params.weightKg,
    weightSource: params.weightSource,
    ageDays: params.ageDays,
    selectedFormId: formId,
  });
  return {
    ...base,
    item: {
      kalemId: `RX-${IRON_PROPHYLAXIS_DRUG_ID}`,
      drug,
      secilenFormId: formId,
      dozSonucu: doz,
      yol: drug.yol,
      antibiyotikHekimEvetOnayi: false,
      cakismaUyarilari: [],
      hekimOnayDurumu: 'bekliyor',
      elleDuzenlendiMi: false,
    },
    modeId: mode.id,
    modeKind: mode.mode,
    note: null,
  };
}

export interface VitaminDProphylaxisResult {
  item: OtcDraftItem | null;
  iuText: string | null;
  dropText: string | null;
  note: string | null;
  dataStatus: ProphylaxisStatus;
}

/**
 * D vitamini profilaksisi — yaş üst sınırı ve doz aralığı `data/prophylaxis.json`dan gelir.
 * Dosyada tanımlı yaş kuralı yoksa (ör. 12 ay üstü) KAYNAKSIZ VARSAYILAN KULLANILMAZ.
 */
export function buildVitaminDProphylaxisDraft(params: {
  ageDays: number | null;
  data?: ProphylaxisData;
}): VitaminDProphylaxisResult {
  const data = params.data ?? getProphylaxisData();
  const dataStatus = getProphylaxisStatus(data);
  const none = { item: null, iuText: null, dropText: null, dataStatus };
  if (!dataStatus.usable) return { ...none, note: dataStatus.message };
  if (params.ageDays === null) {
    return { ...none, note: 'Yaş bilgisi eksik – D vitamini profilaksisi hesaplanamadı.' };
  }
  const vd = data.items.vitaminD;
  const rule = vd.ageRules.find(
    (r) => params.ageDays! >= r.minAgeDays && params.ageDays! <= r.maxAgeDays
  );
  if (!rule) {
    return {
      ...none,
      note: `Dosyada ${params.ageDays}. gün için D vitamini doz aralığı tanımlı değil; kaynaksız varsayılan kullanılmaz, doz hesaplanmadı.`,
    };
  }
  const product = findOtcProductById(VITAMIN_D_OTC_ID);
  if (!product) return { ...none, note: 'D vitamini OTC ürün kaydı bulunamadı.' };

  const range = (a: number, b: number, unit: string) =>
    a === b ? `${formatTrNumber(a)} ${unit}` : `${formatTrNumber(a)}–${formatTrNumber(b)} ${unit}`;
  const iuText = range(rule.iuPerDayMin, rule.iuPerDayMax, 'IU/gün');
  const dropText = `${range(
    rule.iuPerDayMin / vd.product.iuPerDrop,
    rule.iuPerDayMax / vd.product.iuPerDrop,
    'damla'
  )} (${vd.product.label}; ${formatTrNumber(vd.product.iuPerDrop)} IU/damla)`;

  const baseDose = calculateOtcDose({
    product,
    weightKg: null,
    weightSource: 'BELİRTİLMEDİ',
    ageDays: params.ageDays,
  });
  const dozSonucu: DoseCalculationResult = {
    ...baseDose,
    status: 'UYGUN',
    kilitli: false,
    formulaSummaryLine: `[Ç] prophylaxis.json (${data.source.name}, ${data.source.edition}): ${iuText} → ${dropText}`,
    displayDoseLine: `Doz: ${iuText} (${dropText}) × 1/gün`,
    familyPlainDoseLine: `Her gün 1 kez ${iuText} D vitamini (${dropText}) veriniz; ürün etiketindeki IU/damla miktarını kontrol ediniz.`,
    calculationSteps: [`Kaynak: ${data.source.name} (${data.source.edition}): ${iuText}`],
  };
  return {
    item: {
      kalemId: `OTC-${product.id}`,
      product,
      secilenFormId: product.formlar[0]?.form_id ?? '',
      dozSonucu,
      ornekUrunNotu: `Örnek ürün: ${product.ticari_urun_ornekleri.join(', ')} — örnek ürün, eşdeğerleri olabilir (${product.ruhsat_satis_durumu})`,
      kaynakSorguRozeti: 'Sağlam Çocuk Profilaksisi (doğrulanmış veri dosyası)',
      cakismaUyarilari: [],
      hekimOnayDurumu: 'bekliyor',
      elleDuzenlendiMi: false,
    },
    iuText,
    dropText,
    note: null,
    dataStatus,
  };
}

/**
 * Hekim kiloyu tek yerden değiştirdiğinde ("Kilo Düzenle") tüm Reçete A ve B dozlarını anında yeniden hesaplar.
 */
export function recalculateDualPrescriptionsForNewWeight(params: {
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  newWeightKg: number;
  newWeightSource: WeightSourceBadge;
  ageDays: number | null;
  hasDehydrationOrBloodyStool: boolean;
}): {
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
} {
  const updatedA = params.receteA.map((item) => {
    const newDose = calculateRxDose({
      drug: item.drug,
      weightKg: params.newWeightKg,
      weightSource: params.newWeightSource,
      ageDays: params.ageDays,
      selectedFormId: item.secilenFormId,
      durationDaysOverride: item.dozSonucu.durationDays,
      manualDoseMgOverride: item.elleDuzenlendiMi ? item.elleDuzenlenenMg : undefined,
    });
    return {
      ...item,
      dozSonucu: newDose,
      hekimOnayDurumu: 'bekliyor' as const, // Kilo değiştiği için yeniden hekim onayı gerekir
    };
  });

  const updatedB = params.receteB.map((item) => {
    const newDose = calculateOtcDose({
      product: item.product,
      weightKg: params.newWeightKg,
      weightSource: params.newWeightSource,
      ageDays: params.ageDays,
      hasDehydrationOrBloodyStool: params.hasDehydrationOrBloodyStool,
      selectedFormId: item.secilenFormId,
    });
    return {
      ...item,
      dozSonucu: newDose,
      hekimOnayDurumu: 'bekliyor' as const,
    };
  });

  return { receteA: updatedA, receteB: updatedB };
}
