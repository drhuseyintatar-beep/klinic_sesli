import { describe, expect, it } from 'vitest';
import { createAuditLog } from '../shared/auditLog';
import {
  buildSafeDualPrescriptionDraft,
  calculateOtcDose,
  calculateRxDose,
  findFormularyDrugById,
  findOtcProductById,
  sanitizeLlmNumbersInText,
} from '../utils/doseEngine';
import { resolveWeightAndAge } from '../utils/weightAgeResolver';
import {
  generateClinicalPackageParallel,
  updatePackageWeightAndRecalculate,
} from '../services/clinicalPackageOrchestrator';
import { canExportClinicalPackage } from '../shared/approvalGate';

describe('Otomatik Kilo/Yaş Çözümleme ve Deterministik Doz Motoru (utils/doseEngine.ts)', () => {
  it('kilo sesten gelirse (6 kg 400 g -> 6,4 kg) tahmini kilo kullanılmaz, kaynak "SESTEN" olur ve formülerle birebir eşleşir', () => {
    const res = resolveWeightAndAge({
      transcript: '5 aylık bebek, 6 kg 400 g, 3 gündür mukuslu ishal',
      form: { cinsiyet: 'erkek' },
    });

    expect(res.kiloKg).toBe(6.4);
    expect(res.kiloKaynagi).toBe('SESTEN');
    expect(res.moduleAKiloKaynagi).toBe('bildirilen');
    expect(res.yasAy).toBe(5);
    expect(res.yasGun).toBe(150);

    const azitro = findFormularyDrugById('azitromisin')!;
    const dose = calculateRxDose({
      drug: azitro,
      weightKg: res.kiloKg,
      weightSource: res.kiloKaynagi,
      ageDays: res.yasGun,
      selectedFormId: 'azitro_susp_200_5',
    });

    // 6.4 kg * 10 mg/kg = 64 mg; 200 mg / 5 mL = 40 mg/mL -> 64 / 40 = 1.6 mL
    expect(dose.status).toBe('UYGUN');
    expect(dose.mgPerDose).toBe(64);
    expect(dose.mlPerDose).toBe(1.6);
    expect(dose.formulaSummaryLine).toContain('6,4 kg × 10 mg/kg = 64 mg → 1,6 mL');
  });

  it('kilo yoksa ve yaş 5 ay ise WHO P50 tahmini kilo kullanılır, sarı uyarı ve "Kiloyu teyit ettim" onay kilidi zorunlu olur', async () => {
    const pkg = await generateClinicalPackageParallel({
      transcript: '5 aylık kız bebek, 2 gündür sulu ishal.',
      form: { cinsiyet: 'kiz' },
    });

    // data/who_weight_p50.json -> 5. ay kız P50 = 6.9 kg
    expect(pkg.state.weightAge.kiloKg).toBe(6.9);
    expect(pkg.state.weightAge.kiloKaynagi).toBe('TAHMİNİ (WHO P50)');
    expect(pkg.moduleA.hasta_ozeti.kilo_kaynagi).toBe('tahmini_WHO_P50');
    expect(pkg.state.weightAge.hekimTeyitZorunlu).toBe(true);

    // Hekim kiloyu teyit etmeden dışa aktarım kilitli olmalı
    const gateBefore = canExportClinicalPackage(pkg);
    expect(gateBefore.allowed).toBe(false);
    expect(
      gateBefore.reasons.some((r) => r.includes('Kiloyu teyit ettim'))
    ).toBe(true);
  });

  it('yaş ve kilo bilgisi yoksa doz hesaplama yapılmaz', () => {
    const res = resolveWeightAndAge({
      transcript: 'Bebekte sabahtan beri sulu kaka var.',
      form: {},
    });

    expect(res.kiloKg).toBeNull();
    expect(res.yasGun).toBeNull();
    expect(res.dozHesaplanabilir).toBe(false);
    expect(res.engellemeNedeni).toContain('Yaş/kilo bilgisi eksik – doz hesaplanamadı');

    const para = findFormularyDrugById('parasetamol_receteli')!;
    const dose = calculateRxDose({
      drug: para,
      weightKg: res.kiloKg,
      weightSource: res.kiloKaynagi,
      ageDays: res.yasGun,
    });
    expect(dose.status).toBe('EKSIK_YAS_KILO');
    expect(dose.mgPerDose).toBeNull();
  });

  it('sesteki ve formdaki kilo çelişirse varsayılan sesten alınır ve hekim seçimi istenir', () => {
    const res = resolveWeightAndAge({
      transcript: '5 aylık bebek, tartısı 6 kilo 400 gram.',
      form: { kiloKg: 7.2, yasAy: 5 },
    });

    expect(res.celiskiVar).toBe(true);
    expect(res.hekimSecimiGerekli).toBe(true);
    expect(res.kiloKg).toBe(6.4);
    expect(res.kiloKaynagi).toBe('SESTEN');
  });

  it('engelli ilaçlar (loperamid, aspirin, kodein, <2 yaş soğuk algınlığı, doğrulanmamış OTC) ve formüler dışı ürünler hiçbir koşulda reçeteye giremez', () => {
    const weightAge = resolveWeightAndAge({
      transcript: '5 aylık bebek, 6,4 kg',
      form: { cinsiyet: 'erkek' },
    });

    const draft = buildSafeDualPrescriptionDraft({
      candidateRxIds: [
        { drugId: 'loperamid' },
        { drugId: 'aspirin_pediatrik_engelli' },
        { drugId: 'kodein_pediatrik_engelli' },
        { drugId: 'uydurma_formuler_disi_ilac' },
      ],
      candidateOtcIds: [
        { productId: 'otc_ishal_durdurucu_loperamid_engelli' },
        { productId: 'otc_oksuruk_soguk_alginligi_engelli' },
        { productId: 'otc_bitkisel_dogrulanmamis' },
        { productId: 'otc_ibuprofen_suspansiyon' }, // 5 ay (<6 ay = 180 gün) minimum yaş altı!
        { productId: 'uydurma_otc_urun' },
        { productId: 'otc_ors_hipoosmolar' },
      ],
      weightAge,
      priorMedications: ['seftriakson'],
      allergies: [],
      hasDehydrationOrBloodyStool: true,
    });

    expect(draft.receteA).toHaveLength(0);
    expect(draft.receteB.map((o) => o.product.id)).toEqual(['otc_ors_hipoosmolar']);

    // Engelli ve yaş altı ürünler gerekçeleriyle engelli listesinde görünmeli
    const blockedIds = draft.blockedNotices.map((b) => b.id);
    expect(blockedIds).toContain('BLOCKED_RX_loperamid');
    expect(blockedIds).toContain('NON_FORMULARY_RX_uydurma_formuler_disi_ilac');
    expect(blockedIds).toContain('BLOCKED_OTC_otc_ibuprofen_suspansiyon');
    expect(blockedIds).toContain('BLOCKED_OTC_otc_bitkisel_dogrulanmamis');
    expect(blockedIds).toContain('NON_FORMULARY_OTC_uydurma_otc_urun');
  });

  it('maksimum doz aşımı ve minimum yaş altı kullanımı engellenir; reçete kilitlenir', () => {
    const azitro = findFormularyDrugById('azitromisin')!;
    // Maks tek doz 500 mg iken elle 750 mg girilirse kilitlenmeli
    const exceeded = calculateRxDose({
      drug: azitro,
      weightKg: 20,
      weightSource: 'FORMDAN',
      ageDays: 1000,
      selectedFormId: 'azitro_susp_200_5',
      manualDoseMgOverride: 750,
    });
    expect(exceeded.status).toBe('ARALIK_DISI_KILITLI');
    expect(exceeded.kilitli).toBe(true);
    expect(exceeded.redAlerts[0]).toContain('MAKSİMUM DOZ AŞIMI ENGELLENDİ');

    // <2 ay (40 günlük) bebekte TMP-SMX engellenmeli
    const tmpSmx = findFormularyDrugById('tmp_smx')!;
    const underageRx = calculateRxDose({
      drug: tmpSmx,
      weightKg: 4.5,
      weightSource: 'FORMDAN',
      ageDays: 40,
    });
    expect(underageRx.status).toBe('YAS_ALTI_ENGELLI');
    expect(underageRx.kilitli).toBe(true);

    // <3 ay (60 günlük) bebekte OTC parasetamol gizlenmeli/engellenmeli
    const otcPara = findOtcProductById('otc_parasetamol_suspansiyon')!;
    const underageOtc = calculateOtcDose({
      product: otcPara,
      weightKg: 5.0,
      weightSource: 'FORMDAN',
      ageDays: 60,
    });
    expect(underageOtc.status).toBe('YAS_ALTI_ENGELLI');
  });

  it('yüksek riskli ilaçta (gentamisin) tahmini kilo (WHO P50) ile doz hesabı kesin olarak reddedilir', () => {
    const genta = findFormularyDrugById('gentamisin_parenteral')!;
    const res = calculateRxDose({
      drug: genta,
      weightKg: 7.5,
      weightSource: 'TAHMİNİ (WHO P50)',
      ageDays: 150,
      selectedFormId: 'gentamisin_amp_20_2',
    });

    expect(res.status).toBe('GERCEK_KILO_ZORUNLU');
    expect(res.kilitli).toBe(true);
    expect(res.mgPerDose).toBeNull();
  });

  it('LLM çıktısındaki yanlış mg/mL rakamları doz motoru tarafından yakalanıp düzeltilir', () => {
    const azitro = findFormularyDrugById('azitromisin')!;
    const engineRes = calculateRxDose({
      drug: azitro,
      weightKg: 6.4,
      weightSource: 'SESTEN',
      ageDays: 150,
      selectedFormId: 'azitro_susp_200_5',
    });

    const hallucinatedText =
      'Öneri: Azitromisin süspansiyon (200 mg/5 mL) günde 1 kez 125 mg (4,5 mL) verilebilir.';
    const { sanitizedText, corrections } = sanitizeLlmNumbersInText(
      hallucinatedText,
      [engineRes]
    );

    expect(corrections.length).toBeGreaterThanOrEqual(2);
    expect(sanitizedText).toContain('64 mg');
    expect(sanitizedText).toContain('1,6 mL');
    expect(sanitizedText).not.toContain('125 mg');
    expect(sanitizedText).not.toContain('4,5 mL');
  });

  it('hekim kiloyu değiştirdiğinde tüm Reçete A ve B dozları yeniden hesaplanır ve silinemez değişiklik kaydına yazılır', async () => {
    const audit = createAuditLog();
    const initialPkg = await generateClinicalPackageParallel({
      transcript:
        '5 aylık erkek bebek, 6 kg 400 g, 3 gündür mukuslu ishal, otit nedeniyle 3 gündür seftriakson, gaitada bol lökosit.',
      audit,
    });

    const azitroBefore = initialPkg.receteA.find(
      (i) => i.drug.id === 'azitromisin'
    )!;
    expect(azitroBefore.dozSonucu.mgPerDose).toBe(64);
    expect(azitroBefore.dozSonucu.mlPerDose).toBe(1.6);

    const updatedPkg = updatePackageWeightAndRecalculate({
      pkg: initialPkg,
      newWeightKg: 8.0,
      doctorName: 'Dr. Test',
      audit,
    });

    const azitroAfter = updatedPkg.receteA.find(
      (i) => i.drug.id === 'azitromisin'
    )!;
    // 8.0 kg * 10 mg/kg = 80 mg -> 2.0 mL
    expect(azitroAfter.dozSonucu.mgPerDose).toBe(80);
    expect(azitroAfter.dozSonucu.mlPerDose).toBe(2);

    const entries = audit.getEntries();
    expect(
      entries.some((e) => e.action === 'WEIGHT_UPDATED_RECALCULATED')
    ).toBe(true);
    expect(audit.verifyIntegrity()).toBe(true);
  });
});
