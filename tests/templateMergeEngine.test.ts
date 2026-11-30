import { describe, expect, it } from 'vitest';
import {
  CLINICAL_TEMPLATES,
  mergeVoiceWithClinicalTemplate,
  TEMPLATE_UNFILLED_PLACEHOLDER,
} from '../services/templateMergeEngine';
import { generateClinicalPackageParallel } from '../services/clinicalPackageOrchestrator';
import { canExportClinicalPackage } from '../shared/approvalGate';
import { assertZeroPiiLeak } from '../shared/piiMasker';
import { ClinicalTemplateId } from '../shared/types';

describe('8 Pediatrik Klinik Şablon ve Sesli Veri Birleştirme Motoru (templateMergeEngine.ts)', () => {
  it('1) "9 aylık bebek, 9 kg, 2 gündür sulu ishal, kan yok, ateşi yok" girdisinde age şablonunu seçer, geçmeyen batın/kulak muayenesini "Belirtilmedi – Hekim doldurur" bırakır ve Reçete B\'ye 20 mg çinko + probiyotik + ORS ekler', () => {
    const out = mergeVoiceWithClinicalTemplate({
      rawTranscript:
        '9 aylık bebek, 9 kg, 2 gündür sulu ishal, kan yok, ateşi yok.',
    });

    expect(out.merge.primaryTemplateId).toBe('age');
    expect(out.merge.clinicalScore.tag).toBe('[Ç]');

    // Diktede geçmeyen batın ve kulak muayene alanları asla uydurulmamalı -> [Ş] Belirtilmedi – Hekim doldurur
    const batinField = out.merge.mergedExamFields.find(
      (f) => f.key === 'batin_muayenesi'
    )!;
    const kulakField = out.merge.mergedExamFields.find(
      (f) => f.key === 'kulak_ek_odak'
    )!;
    expect(batinField.isUnfilled).toBe(true);
    expect(batinField.value).toBe(TEMPLATE_UNFILLED_PLACEHOLDER);
    expect(kulakField.isUnfilled).toBe(true);
    expect(kulakField.value).toBe(TEMPLATE_UNFILLED_PLACEHOLDER);

    // Kan/mukus negatif AGE -> Reçete A'da ampirik antibiyotik yok; Reçete B'de 20 mg çinko + probiyotik + ORS (90 mL) var
    expect(out.receteA).toHaveLength(0);
    const otcIds = out.receteB.map((o) => o.product.id);
    expect(otcIds).toContain('otc_elementer_cinko');
    expect(otcIds).toContain('otc_probiyotik_sboulardii_lgg');
    expect(otcIds).toContain('otc_ors_hipoosmolar');

    const zinc = out.receteB.find(
      (o) => o.product.id === 'otc_elementer_cinko'
    )!;
    expect(zinc.dozSonucu.mgPerDose).toBe(20);
  });

  it('2) "6 aylık sağlam bebek kontrolü, 7.8 kg, anne sütü alıyor" girdisinde well_child şablonunu seçer; verified:false iken profilaksi dozu hesaplamaz ("Veri doğrulanmadı"), aşı/gelişim basamaklarını getirir', () => {
    const out = mergeVoiceWithClinicalTemplate({
      rawTranscript:
        '6 aylık sağlam bebek kontrolü, 7.8 kg, anne sütü alıyor.',
    });

    expect(out.merge.primaryTemplateId).toBe('well_child');
    expect(out.merge.wellChildExtras).toBeDefined();
    expect(out.merge.wellChildProtocol).toBeDefined();

    // data/prophylaxis.json varsayılan olarak verified:false -> doz HESAPLANMAZ!
    expect(out.merge.wellChildProtocol!.prophylaxisDataStatus.usable).toBe(false);
    expect(out.merge.wellChildProtocol!.prophylaxis.vitaminD.otcDraftItem).toBeNull();
    expect(out.merge.wellChildProtocol!.prophylaxis.iron.rxDraftItem).toBeNull();
    expect(out.merge.wellChildExtras!.dVitaminiPlan).toContain('Veri doğrulanmadı');
    expect(out.merge.wellChildExtras!.demirProfilaksiPlan).toContain('Veri doğrulanmadı');
    expect(out.receteA.find((r) => r.drug.id === 'demir_profilaksi_receteli')).toBeUndefined();
    expect(out.receteB.find((o) => o.product.id === 'otc_d_vitamini_profilaksi')).toBeUndefined();

    // Aşı ve gelişim basamakları eklenmiş olmalı
    expect(out.merge.wellChildExtras!.asiOzeti).toContain('Hepatit B');
    expect(out.merge.wellChildExtras!.gelisimBasamaklari.length).toBeGreaterThan(
      3
    );
  });

  it('3) "3 yaşında 15 kg, tüm vücutta basmakla solan kaşıntılı kabarıklıklar, dudakta şişlik yok" girdisinde urticaria şablonunu seçer ve yaş/kg uyumlu 2. kuşak antihistaminik hesaplar', () => {
    const out = mergeVoiceWithClinicalTemplate({
      rawTranscript:
        '3 yaşında 15 kg, tüm vücutta basmakla solan kaşıntılı kabarıklıklar, dudakta şişlik yok.',
    });

    expect(out.merge.primaryTemplateId).toBe('urticaria');

    // Diktede geçen dudakta şişlik yok ve ürtikeryal lezyon alanları [D] etiketiyle dolmalı
    const airwayField = out.merge.mergedExamFields.find(
      (f) => f.key === 'havayolu_anjiyoodem'
    )!;
    const lesionField = out.merge.mergedExamFields.find(
      (f) => f.key === 'urtiker_lezyon'
    )!;
    expect(airwayField.tag).toBe('[D]');
    expect(lesionField.tag).toBe('[D]');

    // Reçete A: Setirizin (2. kuşak H1 antihistaminik) -> 15 kg * 0.25 mg/kg = 3.75 mg -> 0.5 mL ölçek adımıyla 4 mL (4 mg)
    const cetirizine = out.receteA.find(
      (r) => r.drug.id === 'setirizin_pediatrik'
    )!;
    expect(cetirizine).toBeDefined();
    expect(cetirizine.dozSonucu.status).toBe('UYGUN');
    expect(cetirizine.dozSonucu.mlPerDose).toBe(4);
    expect(cetirizine.dozSonucu.mgPerDose).toBe(4);
  });

  it('4) tüm 8 şablonun JSON şema bütünlüğünü, manuel şablon geçişini ve piiMasker / approvalGate kurallarıyla tam uyumunu doğrular', async () => {
    const expectedIds: ClinicalTemplateId[] = [
      'urti',
      'age',
      'bronchiolitis',
      'aom',
      'exanthem',
      'urticaria',
      'conjunctivitis',
      'well_child',
      'tonsillopharyngitis',
      'uti',
      'croup',
    ];
    expect(CLINICAL_TEMPLATES.map((t) => t.id)).toEqual(expectedIds);

    for (const tpl of CLINICAL_TEMPLATES) {
      expect(tpl.title.length).toBeGreaterThan(3);
      expect(tpl.icd10Suggestion.code.length).toBeGreaterThanOrEqual(3);
      expect(tpl.triggerKeywords.length).toBeGreaterThan(0);
      expect(tpl.requiredROS.length).toBeGreaterThan(0);
      expect(tpl.examFields.length).toBeGreaterThan(0);
      expect(tpl.redFlagRules.length).toBeGreaterThan(0);
      expect(tpl.parentCareNotes.length).toBeGreaterThan(0);
    }

    // PII maskeleme + 9 kartlı paket + onay kapısı entegrasyonu
    const pkg = await generateClinicalPackageParallel({
      transcript:
        'Hasta adı Can Yılmaz, TCKN 12345678901, 14 aylık erkek bebek, 10,5 kg, hışıltı ve çekilme var.',
      form: {
        adSoyad: 'Can Yılmaz',
        tcKimlikNo: '12345678901',
      },
      manualTemplateOverride: 'bronchiolitis',
    });

    expect(pkg.templateMerge?.primaryTemplateId).toBe('bronchiolitis');
    expect(Object.keys(pkg.documents)).toHaveLength(6);

    // Şablon birleştirme alanlarında açık PII sızıntısı olmamalı
    const mergeSerialized = JSON.stringify(pkg.templateMerge);
    const piiCheck = assertZeroPiiLeak(mergeSerialized, [
      'Can Yılmaz',
      '12345678901',
    ]);
    expect(piiCheck.safe).toBe(true);

    // Onay kapısı onaysız paketi engellemeye devam etmeli
    const gate = canExportClinicalPackage(pkg);
    expect(gate.allowed).toBe(false);
  });

  it('5) ÜSYE vakasında (10 yaş, 24 kg, 5 gündür ateş) gaita/ishal tetkikleri ve ORS gelmez; ÜSYE tetkikleri, KBB/solunum muayenesi ve alt alta satırlı reçete üretilir', async () => {
    const pkg = await generateClinicalPackageParallel({
      transcript: '10 yaşında, 24 kg, 5 gündür ateş ve burun akıntısı var.',
    });

    expect(pkg.templateMerge?.primaryTemplateId).toBe('urti');

    // Tetkikler ÜSYE ile uyumlu olmalı, kesinlikle gaita/ishal tetkiki olmamalı!
    const labNames = pkg.examTemplate.onerilenTetkikler.map((t) => t.ad).join(' | ');
    expect(labNames).toContain('Strep A');
    expect(labNames).toContain('Hemogram');
    expect(labNames).not.toContain('Gaita');
    expect(labNames).not.toContain('Rotavirüs');

    // Fizik muayene KBB ve solunum odaklı olmalı
    const fm = pkg.documents.fizik_muayene.content;
    expect(fm).toContain('KBB:');
    expect(fm).toContain('Solunum sistemi:');

    // Aile kartında ishal/ORS olmamalı
    expect(pkg.documents.aile_karti.content).not.toContain('ORS');

    // Reçete çıktısı alt alta satırlar halinde olmalı ve Türkiye ticari isimlerini (en fazla 3 muadil) içermeli
    const rxContent = pkg.documents.recete.content;
    expect(rxContent).toContain('\nHesap:');
    expect(rxContent).toContain('\nDurum:');
    expect(rxContent).toContain('\n• ');
    expect(rxContent).toContain('Parasetamol (Calpol, Parol, Tylol)');
    expect(pkg.quickGlance.ilacOnerileri.join('\n')).toContain('Parasetamol (Calpol, Parol, Tylol)');

    // Öksürük tariflenmediği için Pastörize Bal eklenmemeli
    expect(pkg.receteB.some((o) => o.product.id === 'otc_pastorize_bal')).toBe(false);
  });

  it('6) yeni eklenen 3 sık pediatrik şablonu (tonsillopharyngitis, uti, croup) otomatik seçer ve uyumlu skor/tetkik üretir', async () => {
    const tons = await generateClinicalPackageParallel({
      transcript: '6 yaşında, 20 kg, 2 gündür yüksek ateş, boğaz ağrısı ve bademciklerde eksüda var.',
    });
    expect(tons.templateMerge?.primaryTemplateId).toBe('tonsillopharyngitis');
    expect(tons.templateMerge?.clinicalScore.name).toContain('McIsaac');
    expect(tons.examTemplate.onerilenTetkikler.some((l) => l.ad.includes('Strep A'))).toBe(true);

    const uti = await generateClinicalPackageParallel({
      transcript: '4 yaşında kız çocuk, 16 kg, 2 gündür idrar yaparken yanma, sık idrara çıkma ve ateş var.',
    });
    expect(uti.templateMerge?.primaryTemplateId).toBe('uti');
    expect(uti.examTemplate.onerilenTetkikler.some((l) => l.ad.includes('İdrar Kültürü'))).toBe(true);

    const croup = await generateClinicalPackageParallel({
      transcript: '2 yaşında erkek çocuk, 13 kg, gece başlayan havlar tarzda öksürük, ses kısıklığı ve stridor var.',
    });
    expect(croup.templateMerge?.primaryTemplateId).toBe('croup');
    expect(croup.templateMerge?.clinicalScore.name).toContain('Westley');
    expect(croup.examTemplate.onerilenTetkikler.some((l) => l.ad.includes('SpO2'))).toBe(true);

    // Her muayenede sesli verilerle uyumlu en az 2 ön tanı üretilmeli
    expect(tons.moduleA.on_tanilar.length).toBeGreaterThanOrEqual(2);
    expect(uti.moduleA.on_tanilar.length).toBeGreaterThanOrEqual(2);
    expect(croup.moduleA.on_tanilar.length).toBeGreaterThanOrEqual(2);

    const urti = await generateClinicalPackageParallel({
      transcript: '10 yaşında, 24 kg, 5 gündür ateş ve burun akıntısı var.',
    });
    expect(urti.moduleA.on_tanilar.length).toBeGreaterThanOrEqual(2);
    expect(urti.moduleA.hasta_ozeti.ana_sikayet).toContain('Burun akıntısı');

    const wc = await generateClinicalPackageParallel({
      transcript: '6 aylık sağlam bebek kontrolü, 8 kg, anne sütü alıyor.',
    });
    expect(wc.moduleA.on_tanilar.length).toBeGreaterThanOrEqual(2);

    // Manuel şablon geçişinde mevcut hasta verisi + seçilen şablon verileri Hızlı Bakış kutusunda tam birleşmeli
    const switchedToUti = await generateClinicalPackageParallel({
      transcript: '4 yaşında kız çocuk, 16 kg, 3 gündür ateş var.',
      manualTemplateOverride: 'uti',
    });
    expect(switchedToUti.templateMerge?.primaryTemplateId).toBe('uti');
    expect(switchedToUti.quickGlance.onTanilar.length).toBeGreaterThanOrEqual(2);
    expect(switchedToUti.quickGlance.anamnezOzeti).toContain('İdrar Yolu Enfeksiyonu');
    expect(switchedToUti.quickGlance.anamnezOzeti).toContain('16 kg');
    expect(switchedToUti.quickGlance.muayeneBulgulari).toContain('KVAH');
    expect(switchedToUti.quickGlance.istenecekTetkikler.join(' ')).toContain('İdrar Kültürü');
  });
});
