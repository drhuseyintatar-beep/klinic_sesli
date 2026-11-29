import { describe, expect, it } from 'vitest';
import {
  approveEntireClinicalPackage,
  generateClinicalPackageParallel,
} from '../services/clinicalPackageOrchestrator';
import { exportOtcFamilyCardPdfHtml } from '../shared/exportService';
import { evaluateLiveChecklist } from '../src/services/liveChecklistTracker';
import {
  calculateRxDose,
  findFormularyDrugById,
} from '../utils/doseEngine';
import {
  buildOtcRecommendationsFromChecklist,
  RED_FLAG_OTC_LOCK_BANNER,
} from '../utils/otcRecommendationEngine';

describe('Semptom-OTC Eşleştirme Motoru ve Reçete A/B Tutarlılık Testleri (otcRecommendationEngine.ts)', () => {
  it('1) 8 aylık ishalli ve kan/mukus negatif bebekte Reçete B\'ye otomatik 20 mg elementel çinko + probiyotik + ORS eklenir', () => {
    const checklist = evaluateLiveChecklist({
      finalTranscript:
        '8 aylık erkek bebek, tartısı 8,5 kg. 2 gündür sulu ishal var, kan yok, mukus yok, emmesi iyi, bilinen alerji yok.',
    });

    const res = buildOtcRecommendationsFromChecklist({ checklist });
    expect(res.redFlagLockActive).toBe(false);

    const ids = res.recommendedOtcItems.map((i) => i.product.id);
    expect(ids).toContain('otc_elementer_cinko');
    expect(ids).toContain('otc_probiyotik_sboulardii_lgg');
    expect(ids).toContain('otc_ors_hipoosmolar');

    // ≥6 ay (8 aylık = 240 gün) -> Elementel çinko 20 mg/gün (10 mL) × 10–14 gün olmalı
    const zincItem = res.recommendedOtcItems.find(
      (i) => i.product.id === 'otc_elementer_cinko'
    )!;
    expect(zincItem.dozSonucu.mgPerDose).toBe(20);
    expect(zincItem.dozSonucu.mlPerDose).toBe(10);
    expect(zincItem.kaynakSorguRozeti).toBe(
      'Kaynak: İshal Sorgusu ✓ Kan/Mukus Yok'
    );

    // ORS: 8,5 kg * 10 mL/kg = 85 mL
    const orsItem = res.recommendedOtcItems.find(
      (i) => i.product.id === 'otc_ors_hipoosmolar'
    )!;
    expect(orsItem.dozSonucu.mlPerDose).toBe(85);
  });

  it('2) kanlı dışkı seçildiğinde/algılandığında ishal OTC önerileri otomatik kilitlenir ve acil klinik değerlendirme uyarısı döner', () => {
    const checklist = evaluateLiveChecklist({
      finalTranscript:
        '8 aylık kız bebek, tartısı 8,2 kg, sabahtan beri kanlı ishal mevcut.',
      rosOverrides: {
        hasDiarrhea: true,
        stool_character: 'bloody_or_mucoid',
      },
    });

    const res = buildOtcRecommendationsFromChecklist({ checklist });
    expect(res.redFlagLockActive).toBe(true);
    expect(res.redFlagBannerMessage).toBe(RED_FLAG_OTC_LOCK_BANNER);
    expect(res.recommendedOtcItems).toHaveLength(0);
    expect(res.suppressedFlows[0].flow).toBe('ishal');
  });

  it('3) 9 aylık öksürüklü bebekte serum fizyolojik ve oda nemlendirme eklenip bal <12 ay botulizm kuralıyla engellenir; 24 aylık çocukta ise bal eklenir', () => {
    // A) 9 aylık bebek (<12 ay = 270 gün)
    const infant9m = evaluateLiveChecklist({
      finalTranscript:
        '9 aylık erkek bebek, 9 kg, 3 gündür öksürük var, retraksiyon yok, siyanoz yok, emmesi iyi, alerji yok.',
    });
    const res9m = buildOtcRecommendationsFromChecklist({ checklist: infant9m });

    const ids9m = res9m.recommendedOtcItems.map((i) => i.product.id);
    expect(ids9m).toContain('otc_serum_fizyolojik');
    expect(ids9m).toContain('otc_oda_nemlendirme_destegi');
    expect(ids9m).not.toContain('otc_pastorize_bal');

    const honeyBlocked = res9m.blockedItems.find(
      (b) => b.id === 'BLOCKED_OTC_otc_pastorize_bal'
    );
    expect(honeyBlocked).toBeDefined();
    expect(honeyBlocked?.gerekce.toLocaleLowerCase('tr-TR')).toContain(
      'botulizm'
    );

    // B) 24 aylık çocuk (≥12 ay = 720 gün)
    const child24m = evaluateLiveChecklist({
      finalTranscript:
        '24 aylık kız bebek, 12,5 kg, 2 gündür öksürük var, retraksiyon yok, morarma yok, alerji yok.',
    });
    const res24m = buildOtcRecommendationsFromChecklist({ checklist: child24m });
    const ids24m = res24m.recommendedOtcItems.map((i) => i.product.id);
    expect(ids24m).toContain('otc_serum_fizyolojik');
    expect(ids24m).toContain('otc_oda_nemlendirme_destegi');
    expect(ids24m).toContain('otc_pastorize_bal');
  });

  it('4) ateş ve basmakla solan döküntü akışlarını destekler; Reçete A\'da çinko varsa çift çinko mükerrerliğini engeller ve Aile Kartı PDF\'e geri başvuru kriterlerini yazar', async () => {
    // Ateş + basmakla solan döküntü
    const rashFeverChecklist = evaluateLiveChecklist({
      finalTranscript:
        '18 aylık erkek çocuk, 11,5 kg, ateşi 38,4 derece, genel durumu iyi aktif, basmakla solan döküntü var, mukoza tutulumu yok, alerji yok.',
    });
    const rashFeverRes = buildOtcRecommendationsFromChecklist({
      checklist: rashFeverChecklist,
    });
    const rfIds = rashFeverRes.recommendedOtcItems.map((i) => i.product.id);
    expect(rfIds).toContain('otc_ilik_kompres_sivi_destegi');
    expect(rfIds).toContain('otc_hipoalerjenik_bariyer_nemlendirici');

    // Çift çinko engelleme (Reçete A'da cinko_sulfat_receteli varken Reçete B'ye otc_elementer_cinko eklenmemeli)
    const rxZincDrug = findFormularyDrugById('cinko_sulfat_receteli')!;
    const rxZincDose = calculateRxDose({
      drug: rxZincDrug,
      weightKg: 8.5,
      weightSource: 'SESTEN',
      ageDays: 240,
      selectedFormId: 'cinko_surup_10_5',
    });
    const diarrheaChecklist = evaluateLiveChecklist({
      finalTranscript:
        '8 aylık bebek, 8,5 kg, 2 gündür sulu ishal, kan yok, mukus yok, alerji yok.',
    });
    const dedupRes = buildOtcRecommendationsFromChecklist({
      checklist: diarrheaChecklist,
      existingReceteA: [
        {
          kalemId: 'RX-cinko',
          drug: rxZincDrug,
          secilenFormId: 'cinko_surup_10_5',
          dozSonucu: rxZincDose,
          yol: 'PO',
          antibiyotikHekimEvetOnayi: false,
          cakismaUyarilari: [],
          hekimOnayDurumu: 'bekliyor',
          elleDuzenlendiMi: false,
        },
      ],
    });
    expect(
      dedupRes.recommendedOtcItems.some(
        (i) => i.product.id === 'otc_elementer_cinko'
      )
    ).toBe(false);
    expect(dedupRes.skippedRxDuplicates.length).toBeGreaterThan(0);

    // Uçtan uca paket + onaylı Aileye Özel Evde Bakım ve OTC Öneri Kartı PDF geri başvuru kriterleri
    const pkg = await generateClinicalPackageParallel({
      transcript:
        '8 aylık erkek bebek, 8,5 kg, 2 gündür sulu ishal, kan yok, mukus yok, emmesi iyi, bilinen alerji yok.',
    });
    const { pkg: approvedPkg } = approveEntireClinicalPackage({ pkg });
    const pdf = exportOtcFamilyCardPdfHtml(approvedPkg);
    expect(pdf.ok).toBe(true);
    expect(pdf.html).toContain('Kaynak: İshal Sorgusu ✓ Kan/Mukus Yok');
    expect(pdf.html).toContain(
      'Beklemeden Acile / Hekime Geri Başvuru Kriterleri (Kırmızı Bayraklar)'
    );
  });
});
