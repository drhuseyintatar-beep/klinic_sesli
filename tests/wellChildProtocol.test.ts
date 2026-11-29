import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { generateClinicalPackageParallel } from '../services/clinicalPackageOrchestrator';
import { mergeVoiceWithClinicalTemplate } from '../services/templateMergeEngine';
import {
  getVaccineScheduleSourceInfo,
  validateVaccineScheduleMetadata,
} from '../services/vaccineMilestoneService';
import { buildWellChildProtocol } from '../services/wellChildProtocolService';
import { exportOtcFamilyCardPdfHtml } from '../shared/exportService';
import { WellChildQuickPanel } from '../src/components/WellChildQuickPanel';
import {
  PROPHYLAXIS_UNVERIFIED_UI_TEXT,
  ProphylaxisData,
  getProphylaxisData,
  getProphylaxisStatus,
  setProphylaxisDataOverrideForTests,
  validateProphylaxisData,
} from '../utils/prophylaxisData';

/** Yalnızca birim testleri için sentetik TEST_ONLY profilaksi verisi (klinik değer değildir!). */
function makeVerifiedTestOnlyProphylaxis(
  overrides?: Partial<ProphylaxisData['items']>
): ProphylaxisData {
  return {
    schemaVersion: 1,
    verified: true,
    verifiedBy: 'TEST_ONLY_FIXTURE',
    verifiedAt: '2026-11-29',
    source: {
      name: 'TEST_ONLY_FIXTURE',
      edition: '2026',
      url: 'https://example.invalid/test-only',
    },
    items: {
      vitaminD: overrides?.vitaminD ?? {
        testOnly: true,
        product: { label: 'TEST_ONLY D3 Damla', iuPerDrop: 100 },
        ageRules: [
          { minAgeDays: 0, maxAgeDays: 364, iuPerDayMin: 300, iuPerDayMax: 300 },
        ],
      },
      iron: overrides?.iron ?? {
        testOnly: true,
        product: {
          label: 'TEST_ONLY Demir Damla',
          concentrationMgPerMl: 10,
          scaleStepMl: 0.1,
        },
        modes: [
          {
            id: 'term_fixed',
            mode: 'fixed_mg_day',
            appliesTo: 'term_no_anemia',
            active: true,
            minAgeDays: 120,
            maxAgeDays: 364,
            mgPerDay: 9,
            maxMgPerDay: 15,
          },
          {
            id: 'preterm_per_kg',
            mode: 'mg_per_kg_day',
            appliesTo: 'preterm_or_lbw',
            active: true,
            minAgeDays: 60,
            maxAgeDays: 364,
            mgPerKgPerDay: 2,
            maxMgPerDay: 20,
          },
          {
            id: 'anemia_per_kg',
            mode: 'mg_per_kg_day',
            appliesTo: 'anemia_treatment',
            active: true,
            minAgeDays: 60,
            maxAgeDays: 730,
            mgPerKgPerDay: 3,
            maxMgPerDay: 30,
          },
        ],
      },
    },
  };
}

afterEach(() => {
  setProphylaxisDataOverrideForTests(null);
});

describe('Prophylaxis Veri Dosyası (data/prophylaxis.json) & Doğrulama Kilidi', () => {
  it('varsayılan data/prophylaxis.json şema olarak geçerli ama verified:false olduğu için doz HESAPLAMAZ ve UI "Veri doğrulanmadı" gösterir', () => {
    const raw = getProphylaxisData();
    expect(validateProphylaxisData(raw)).toEqual([]);
    expect(raw.verified).toBe(false);

    const status = getProphylaxisStatus(raw);
    expect(status.usable).toBe(false);
    expect(status.message).toContain(PROPHYLAXIS_UNVERIFIED_UI_TEXT);

    const p = buildWellChildProtocol({
      ageInMonths: 6,
      ageInDays: 180,
      weightKg: 8,
      weightSource: 'SESTEN',
      gestationalWeeks: 39,
    });
    expect(p.prophylaxisDataStatus.usable).toBe(false);
    expect(p.prophylaxis.vitaminD.otcDraftItem).toBeNull();
    expect(p.prophylaxis.iron.rxDraftItem).toBeNull();
    expect(p.prophylaxis.vitaminD.summaryLine).toContain('Veri doğrulanmadı');
    expect(p.prophylaxis.iron.summaryLine).toContain('Veri doğrulanmadı');

    // UI kontrolü: "Veri doğrulanmadı" görünmeli ve aktarım düğmesi devre dışı olmalı
    render(
      React.createElement(WellChildQuickPanel, {
        protocol: p,
        onMarkMilestone: () => {},
        onSelectHipUsgStatus: () => {},
        onTransferProphylaxisToPrescriptions: () => {},
      })
    );
    expect(screen.getByTestId('wc-prophylaxis-unverified').textContent).toContain(
      'Veri doğrulanmadı'
    );
    expect(
      (screen.getByTestId('wc-transfer-prophylaxis-btn') as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it('demir iki modu dosyadan okur: (a) sabit mg/gün (term anemisiz), (b) mg/kg/gün (preterm/<2500g ve anemi tedavisi); pasif mod hesaplamaz', () => {
    const testData = makeVerifiedTestOnlyProphylaxis();
    setProphylaxisDataOverrideForTests(testData);

    // (a) Term anemisiz 6 ay -> fixed_mg_day (9 mg/gün sabit, kilodan bağımsız)
    const term = buildWellChildProtocol({
      ageInMonths: 6,
      ageInDays: 180,
      weightKg: 8,
      weightSource: 'SESTEN',
      gestationalWeeks: 39,
    });
    expect(term.prophylaxis.iron.category).toBe('term_no_anemia');
    expect(term.prophylaxis.iron.selectedMode).toBe('term_fixed');
    expect(term.prophylaxis.iron.dailyElementalMg).toBe(9);
    expect(term.prophylaxis.iron.mlPerDose).toBe(0.9);

    // (b1) Preterm 32 hf, 4 ay, 5 kg -> mg_per_kg_day (2 mg/kg = 10 mg/gün)
    const preterm = buildWellChildProtocol({
      ageInMonths: 4,
      ageInDays: 120,
      weightKg: 5,
      weightSource: 'SESTEN',
      gestationalWeeks: 32,
    });
    expect(preterm.prophylaxis.iron.category).toBe('preterm_or_lbw');
    expect(preterm.prophylaxis.iron.selectedMode).toBe('preterm_per_kg');
    expect(preterm.prophylaxis.iron.dailyElementalMg).toBe(10);
    expect(preterm.prophylaxis.iron.mlPerDose).toBe(1);

    // (b2) Anemi tedavisi -> mg_per_kg_day (3 mg/kg × 8 kg = 24 mg/gün)
    const anemia = buildWellChildProtocol({
      ageInMonths: 8,
      ageInDays: 240,
      weightKg: 8,
      weightSource: 'SESTEN',
      transcript: 'demir eksikliği anemisi tedavisi planlandı',
    });
    expect(anemia.prophylaxis.iron.category).toBe('anemia_treatment');
    expect(anemia.prophylaxis.iron.selectedMode).toBe('anemia_per_kg');
    expect(anemia.prophylaxis.iron.dailyElementalMg).toBe(24);

    // Dosyada term modu active:false yapılınca doz hesaplanmamalı
    const inactiveTermData = makeVerifiedTestOnlyProphylaxis({
      iron: {
        ...testData.items.iron,
        modes: testData.items.iron.modes.map((m) =>
          m.id === 'term_fixed' ? { ...m, active: false } : m
        ),
      },
    });
    setProphylaxisDataOverrideForTests(inactiveTermData);
    const disabled = buildWellChildProtocol({
      ageInMonths: 6,
      ageInDays: 180,
      weightKg: 8,
      gestationalWeeks: 39,
    });
    expect(disabled.prophylaxis.iron.rxDraftItem).toBeNull();
  });

  it('D vitamini yaş üst sınırı ve doz aralığını dosyadan okur; 12 ay üstü için dosyada kural yoksa kaynaksız varsayılan kullanmaz', () => {
    const testData = makeVerifiedTestOnlyProphylaxis();
    setProphylaxisDataOverrideForTests(testData);

    const infant = buildWellChildProtocol({
      ageInMonths: 6,
      ageInDays: 180,
      weightKg: 8,
    });
    expect(infant.prophylaxis.vitaminD.active).toBe(true);
    expect(infant.prophylaxis.vitaminD.iuText).toBe('300 IU/gün');
    expect(infant.prophylaxis.vitaminD.dropEquivalentText).toContain('3 damla');

    // 14 ay (420 gün): dosyadaki maxAgeDays=364 aşıldı -> kaynaksız varsayılan YOK, doz null!
    const toddler = buildWellChildProtocol({
      ageInMonths: 14,
      ageInDays: 420,
      weightKg: 10,
    });
    expect(toddler.prophylaxis.vitaminD.active).toBe(false);
    expect(toddler.prophylaxis.vitaminD.otcDraftItem).toBeNull();
    expect(toddler.prophylaxis.vitaminD.note).toContain('kaynaksız varsayılan kullanılmaz');
  });
});

describe('Sağlam Çocuk Protokolü — Gelişim, Aşı, HBsAg İstisnası ve GKD', () => {
  it('6 aylık term bebekte 6. ay CDC 2022 maddeleri, 6\'lı Karma-3 + OPA-1 ve takvim üstveri alanları (yıl + son doğrulama) gelir', () => {
    const src = getVaccineScheduleSourceInfo();
    expect(src.kaynakSurumYili).toBeGreaterThanOrEqual(2025);
    expect(src.sonDogrulama).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(validateVaccineScheduleMetadata({ kaynak: 'Eksik' }).length).toBe(2);

    const p = buildWellChildProtocol({
      ageInMonths: 6,
      ageInDays: 180,
      weightKg: 8,
      weightSource: 'SESTEN',
      gestationalWeeks: 39,
      transcript: 'sağlam bebek kontrolü, desteksiz oturuyor, heceliyor',
    });

    expect(p.milestones.length).toBeGreaterThanOrEqual(4);
    expect(p.milestones[0].targetMonth).toBe(6);
    expect(new Set(p.milestones.map((m) => m.domain)).size).toBe(4);
    expect(p.milestones.find((m) => m.domain === 'Hareket/Fiziksel')!.badgeText).toBe(
      '[D] YAPIYOR'
    );
    expect(p.milestones.find((m) => m.status === 'sorgulanmadi')!.badgeText).toBe(
      '[Ş] Sorgulanmadı – Hekim işaretler'
    );

    const names = p.dueRoutineVaccines.map((v) => v.name).join(' | ');
    expect(names).toContain("6'lı Karma - 3. doz");
    expect(names).toContain('OPA (1. doz)');
  });

  it('32 haftalık doğan 4 aylık (kronolojik) bebek: aşılar 4. aya göre, gelişim düzeltilmiş 2. aya göre', () => {
    const p = buildWellChildProtocol({
      ageInMonths: 4,
      ageInDays: 120,
      weightKg: 5,
      weightSource: 'SESTEN',
      gestationalWeeks: 32,
    });

    expect(p.correctedAgeMonths).not.toBeNull();
    expect(Math.round(p.correctedAgeMonths!)).toBe(2);
    expect(p.milestones[0].targetMonth).toBe(2);
    expect(p.vaccineAgeMonthsUsed).toBe(4);

    const names = p.dueRoutineVaccines.map((v) => v.name).join(' | ');
    expect(names).toContain("6'lı Karma - 2. doz");
    expect(names).toContain('KPA (2. doz)');
  });

  it('1 aylık bebekte rutin aşı listesi boş, GKD Kalça USG eklenir; anne HBsAg bilinmiyorsa kırmızı teyit notu çıkar, HBsAg pozitifte 1. ay Hepatit B 2. doz istisnası eklenir', async () => {
    // 1) Anne HBsAg negatif -> 1. ay aşı yok, kırmızı teyit yok
    const neg = buildWellChildProtocol({
      ageInMonths: 1,
      ageInDays: 35,
      weightKg: 4.2,
      transcript: '1 aylık sağlam bebek kontrolü, anne HBsAg negatif',
    });
    expect(neg.dueRoutineVaccines).toHaveLength(0);
    expect(neg.dueRoutineVaccines.some((v) => v.name.includes('Hepatit B'))).toBe(false);
    expect(neg.teyitGerekenNoktalar).toHaveLength(0);
    expect(
      neg.requiredScreenings.some((s) => s.title === 'GKD Kalça Ultrasonografisi (Graf Yöntemi)')
    ).toBe(true);

    // 2) Anne HBsAg bilinmiyor -> "Teyit gereken noktalar"a KIRMIZI uyarı eklenir
    const unk = buildWellChildProtocol({
      ageInMonths: 1,
      ageInDays: 35,
      weightKg: 4.2,
      transcript: '1 aylık sağlam bebek kontrolü',
    });
    expect(unk.maternalHbsAgStatus).toBe('bilinmiyor');
    expect(
      unk.teyitGerekenNoktalar.some(
        (t) => t.severity === 'kirmizi' && t.text.includes('Anne HBsAg durumu bilinmiyor')
      )
    ).toBe(true);

    const pkgUnk = await generateClinicalPackageParallel({
      transcript: '1 aylık sağlam bebek kontrolü, 4.2 kg.',
    });
    expect(
      pkgUnk.moduleA.hekim_teyidi_gereken_noktalar.some((n) =>
        n.includes('Anne HBsAg durumu bilinmiyor')
      )
    ).toBe(true);

    // 3) Anne HBsAg pozitif -> 1. ay sonu Hepatit B 2. doz istisnası eklenir!
    const pos = buildWellChildProtocol({
      ageInMonths: 1,
      ageInDays: 35,
      weightKg: 4.2,
      transcript: '1 aylık sağlam bebek kontrolü, anne HBsAg pozitif',
    });
    expect(pos.maternalHbsAgStatus).toBe('pozitif');
    expect(
      pos.dueRoutineVaccines.some(
        (v) => v.id === 'hbsag_pozitif_anne_hepb_2' && v.name.includes('Hepatit B')
      )
    ).toBe(true);
  });

  it('2 aylık bebekte rutin BCG + 6\'lı Karma-1 + KPA-1 ile ÇEHAD Rotavirüs-1 + MenB-1 + MenACWY-1 listelenir; 1. ay USG sonucu girilmediyse devir hatırlatıcısı çıkar', () => {
    const p = buildWellChildProtocol({ ageInMonths: 2, ageInDays: 62, weightKg: 5 });
    const routine = p.dueRoutineVaccines.map((v) => v.name).join(' | ');
    expect(routine).toContain('BCG (1. doz)');
    expect(routine).toContain("6'lı Karma - 1. doz");
    expect(routine).toContain('KPA (1. doz)');

    const specialIds = p.specialVaccinesCEHAD.map((v) => v.id);
    expect(specialIds).toEqual(
      expect.arrayContaining(['cehad_rotavirus_1', 'cehad_menb_1', 'cehad_menacwy_1'])
    );
    expect(p.carryOverReminders).toContain(
      '1. ay GKD Kalça USG sonucu teyit edilmedi – Sonucu isteyin / planlayın'
    );

    const confirmed = buildWellChildProtocol({
      ageInMonths: 2,
      ageInDays: 62,
      weightKg: 5,
      hipUsgStatus: 'Graf Tip Ia/Ib (Normal)',
    });
    expect(confirmed.carryOverReminders).toHaveLength(0);
  });

  it('4 aylık (17 haftalık) hiç Rotavirüs yapılmamış bebekte Rotavirüs başlangıcı yaş sınırı nedeniyle engellenir; prematürede kronolojik yaş kullanılır', () => {
    const p = buildWellChildProtocol({ ageInMonths: 4, ageInDays: 119, weightKg: 6.5 });
    const rota = p.specialVaccinesCEHAD.find((v) => v.id.startsWith('cehad_rotavirus'))!;
    expect(rota.status).toBe('yas_siniri_engelli');
    expect(rota.lockWarningTr).toContain('başlanmaz');

    const preterm = buildWellChildProtocol({
      ageInMonths: 4,
      ageInDays: 119,
      weightKg: 5,
      gestationalWeeks: 32,
    });
    expect(
      preterm.specialVaccinesCEHAD.find((v) => v.id.startsWith('cehad_rotavirus'))!.status
    ).toBe('yas_siniri_engelli');
  });

  it('diktede "makat gelişi doğdu" geçince highRiskGKD uyarısı tetiklenir', () => {
    const p = buildWellChildProtocol({
      ageInMonths: 1,
      ageInDays: 30,
      weightKg: 4.1,
      transcript: '1 aylık bebek, makat gelişi doğdu',
    });
    expect(p.highRiskGKD).toBe(true);
    expect(p.gkdHighRiskWarning).toContain('Yüksek GKD riski');
  });

  it('18. ayda M-CHAT-R, 9–12. ayda hemogram + ferritin hatırlatıcısı eklenir; "yapmıyor" kırmızı bayrak üretir', () => {
    const p18 = buildWellChildProtocol({ ageInMonths: 18, ageInDays: 540, weightKg: 11 });
    expect(p18.requiredScreenings.some((s) => s.id === 'mchat_r')).toBe(true);

    const p10 = buildWellChildProtocol({ ageInMonths: 10, ageInDays: 300, weightKg: 9 });
    expect(p10.prophylaxis.iron.hemogramFerritinReminder).toContain('Hemogram + Ferritin');

    const bad = buildWellChildProtocol({
      ageInMonths: 9,
      ageInDays: 275,
      weightKg: 8.5,
      transcript: 'desteksiz oturmuyor',
      milestoneMarks: { cdc_9m_mot_1: 'yapmiyor' },
    });
    expect(bad.milestoneRedFlagWarning).toContain('YAPMIYOR');
  });
});

describe('Sağlam Çocuk – Şablon Birleştirme, Reçete ve Aile Kartı PDF', () => {
  it('doğrulanmış TEST_ONLY profilaksi verisiyle well_child şablonu D vitaminini Reçete B, demiri Reçete A olarak ekler', () => {
    setProphylaxisDataOverrideForTests(makeVerifiedTestOnlyProphylaxis());
    const out = mergeVoiceWithClinicalTemplate({
      rawTranscript: '6 aylık sağlam bebek kontrolü, 8 kg, anne sütü alıyor.',
    });
    expect(out.merge.primaryTemplateId).toBe('well_child');
    expect(out.merge.wellChildProtocol).toBeDefined();
    const iron = out.receteA.find((r) => r.drug.id === 'demir_profilaksi_receteli')!;
    expect(iron.dozSonucu.mgPerDose).toBe(9);
    expect(out.receteB.some((o) => o.product.id === 'otc_d_vitamini_profilaksi')).toBe(true);
  });

  it('1 ve 2 aylık bebek aile kartı PDF çıktılarında kalça USG + kundaklama yasağı ve ÇEHAD/Rotavirüs notu yer alır', async () => {
    const pkg = await generateClinicalPackageParallel({
      transcript: '2 aylık sağlam bebek kontrolü, 5 kg, makat gelişi doğdu.',
    });
    const approved = {
      ...pkg,
      documents: {
        ...pkg.documents,
        aile_karti: { ...pkg.documents.aile_karti, status: 'onaylandi' as const },
      },
      receteB: pkg.receteB.map((o) => ({ ...o, hekimOnayDurumu: 'onaylandi' as const })),
    };
    const res = exportOtcFamilyCardPdfHtml(approved);
    expect(res.ok).toBe(true);
    expect(res.html).toContain('Rotavirüs');
    expect(res.html).toContain('15. haftadan önce');

    const pkg1 = await generateClinicalPackageParallel({
      transcript: '1 aylık sağlam bebek kontrolü, 4.2 kg.',
    });
    const approved1 = {
      ...pkg1,
      documents: {
        ...pkg1.documents,
        aile_karti: { ...pkg1.documents.aile_karti, status: 'onaylandi' as const },
      },
      receteB: pkg1.receteB.map((o) => ({ ...o, hekimOnayDurumu: 'onaylandi' as const })),
    };
    const res1 = exportOtcFamilyCardPdfHtml(approved1);
    expect(res1.ok).toBe(true);
    expect(res1.html).toContain('kundaklama yasağı');
    expect(res1.html).toContain('kalça ultrason');
  });
});
