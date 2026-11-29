import { describe, expect, it } from 'vitest';
import { createAuditLog } from '../shared/auditLog';
import {
  approveSingleDocument,
  editDocumentContentByDoctor,
  generateClinicalPackageParallel,
  runLegacySequentialPipeline,
} from '../services/clinicalPackageOrchestrator';
import { computeGrowthEvaluation } from '../services/growthCurveService';
import { OfflineEncounterQueue } from '../services/offlineQueueService';
import { buildPatientHistorySummary } from '../services/patientHistoryService';
import { getPerformanceStats } from '../services/performanceTracker';
import { StyleProfileStore } from '../services/styleLearningService';
import { evaluateVaccinesAndMilestones } from '../services/vaccineMilestoneService';
import {
  applyConfirmedVoiceCommand,
  parseVoiceEditCommand,
  VoiceCommandUndoStack,
} from '../services/voiceCommandService';

describe('5 Yeni Klinik Özellik ve Poliklinik Hız / Dayanıklılık Optimizasyonu', () => {
  it('Özellik 1 (Hekim Üslubu Öğrenme): aynı hekimin 3 onaylı düzenlemesinden sonra yeni taslak öğrenilen kısaltmaları kullanır; klinik içerik ve doz değişmez', async () => {
    const styleStore = new StyleProfileStore('DR_TATAR');
    const audit = createAuditLog();

    // Aynı hekim 3 ayrı muayenede "Genel durumu" ifadesini "GD" olarak kısaltıp onaylar
    for (let i = 0; i < 3; i++) {
      let pkg = await generateClinicalPackageParallel({
        transcript: '5 aylık, 6,4 kg bebek, genel durumu iyi, 2 gündür sulu ishal.',
        styleStore,
        audit,
      });
      const shortened = pkg.documents.fizik_muayene.content.replace(
        /Genel durumu/gi,
        'GD'
      );
      pkg = editDocumentContentByDoctor({
        pkg,
        docId: 'fizik_muayene',
        newContent: shortened,
        audit,
      });
      approveSingleDocument({
        pkg,
        docId: 'fizik_muayene',
        doctorName: 'Dr. Tatar',
        styleStore,
        audit,
      });
    }

    const profile = styleStore.getProfile();
    expect(profile.approvedEditCount).toBe(3);
    expect(profile.abbreviations['genel durumu']?.active).toBe(true);

    // 4. muayenede yeni üretilen taslak doğrudan "GD" kısaltmasını kullanmalı ve doz motoru (64 mg) değişmemeli!
    const fourthPkg = await generateClinicalPackageParallel({
      transcript:
        '5 aylık, 6,4 kg bebek, genel durumu iyi, 3 gündür mukuslu ishal, gaitada bol lökosit.',
      styleStore,
      audit,
    });

    expect(fourthPkg.documents.fizik_muayene.content).toContain('GD');
    const azitro = fourthPkg.receteA.find((r) => r.drug.id === 'azitromisin')!;
    expect(azitro.dozSonucu.mgPerDose).toBe(64);
  });

  it('Özellik 2 (Ses Komutuyla Düzenleme): "kiloyu 6,8 yap" önizleme çıkarır, onay sonrası dozları yeniden hesaplar, kayda yazar ve geri alınabilir', async () => {
    const audit = createAuditLog();
    const undoStack = new VoiceCommandUndoStack();
    const pkg = await generateClinicalPackageParallel({
      transcript:
        '5 aylık, 6 kg 400 g, 3 gündür mukuslu ishal, gaitada bol lökosit.',
      audit,
    });

    const intent = parseVoiceEditCommand('kiloyu 6,8 yap', pkg);
    expect(intent.islem).toBe('kilo_guncelle');
    expect(intent.onizlemeOnce).toContain('6,4 kg');
    expect(intent.onizlemeSonra).toContain('6,8 kg');

    const updated = applyConfirmedVoiceCommand({
      intent,
      pkg,
      doctorName: 'Dr. Test',
      undoStack,
      audit,
    });

    // 6.8 kg * 10 mg/kg = 68 mg -> 68 / 40 = 1.7 mL
    const azitro = updated.receteA.find((r) => r.drug.id === 'azitromisin')!;
    expect(azitro.dozSonucu.mgPerDose).toBe(68);
    expect(azitro.dozSonucu.mlPerDose).toBe(1.7);
    expect(
      audit.getEntries().some((e) => e.action === 'VOICE_COMMAND_APPLIED')
    ).toBe(true);

    // Doğrudan doz sayısı dikte etme engellenmeli
    const blockedDoseCmd = parseVoiceEditCommand(
      'azitromisin dozunu 150 mg yap',
      updated
    );
    expect(blockedDoseCmd.engellendiMi).toBe(true);

    // Belirsiz komutta tek net soru sorulmalı
    const ambig = parseVoiceEditCommand('bunu biraz değiştir', updated);
    expect(ambig.belirsizMi).toBe(true);
    expect(ambig.hekimeTekSoru).toBeTruthy();

    // Geri Al (Undo) çalışmalı
    const reverted = undoStack.pop()!;
    expect(reverted.state.weightAge.kiloKg).toBe(6.4);
  });

  it('Özellik 3 (Hasta Geçmişi Birleştirme): son 3 ayda 2 antibiyotik içeren hastada uyarı üretir', () => {
    const res = buildPatientHistorySummary(
      'HST-101',
      [
        {
          id: 'V1',
          tarih: '2026-10-05',
          yasAy: 4,
          kiloKg: 6.8,
          tanilar: [{ ad: 'Akut Otitis Media', icd10: 'H66.9' }],
          ilaclar: [
            {
              etkinMadde: 'Amoksisilin-Klavulanat',
              antibiyotikMi: true,
              baslangicTarihi: '2026-10-05',
            },
          ],
          belgeBaglantisi: '#v1',
        },
        {
          id: 'V2',
          tarih: '2026-11-15',
          yasAy: 5,
          kiloKg: 6.7,
          tanilar: [{ ad: 'Akut Otitis Media', icd10: 'H66.9' }],
          ilaclar: [
            {
              etkinMadde: 'Seftriakson',
              antibiyotikMi: true,
              baslangicTarihi: '2026-11-15',
            },
          ],
          alerjiler: ['Penisilin şüpheli döküntü'],
          belgeBaglantisi: '#v2',
        },
      ],
      6.4,
      '2026-11-28'
    );

    expect(res.recentAntibiotics).toHaveLength(2);
    expect(
      res.warnings.some((w) => w.includes('Son 3 ayda 2 antibiyotik kürü'))
    ).toBe(true);
    expect(
      res.warnings.some((w) => w.includes('ANİ KİLO KAYBI UYARISI'))
    ).toBe(true);
    expect(
      res.linkedRows.every((r) => r.kaynakEtiketi === 'GEÇMİŞ')
    ).toBe(true);
  });

  it('Özellik 4 (Aşı ve Gelişim Takvimi): 5 aylık hastada geciken (4. ay) ve yaklaşan (6. ay) aşıları "Hekim kararı" telafi notuyla doğru listeler', () => {
    const evalRes = evaluateVaccinesAndMilestones({
      ageMonths: 5,
      completedVaccineIdsOrNames: [
        'hepb_1',
        'bcg_1',
        'altili_karma_1',
        'kpa_1',
      ], // 4. ay DaBT-İPA-Hib 2 ve KPA 2 yapılmamış!
      referenceDateIso: '2026-11-28',
    });

    const delayedIds = evalRes.gecikenAsilar.map((a) => a.id);
    expect(delayedIds).toContain('altili_karma_2');
    expect(delayedIds).toContain('kpa_2');
    expect(
      evalRes.gecikenAsilar.every((a) =>
        a.telafiOnerisiHekimKarari?.includes('Hekim kararı')
      )
    ).toBe(true);

    const upcomingIds = evalRes.yaklasanAsilar.map((a) => a.id);
        expect(upcomingIds).toContain('altili_karma_3');
    expect(upcomingIds).toContain('opa_1');
  });

  it('Özellik 5 (WHO Büyüme Eğrisi): persentil kanalı kaybı (≥2 ana çizgi düşüşü) olan örnekte hekim değerlendirmesi uyarısı ve SVG grafik üretir', () => {
    const growth = computeGrowthEvaluation({
      gender: 'erkek',
      ageMonths: 6,
      currentWeightKg: 6.2, // 6. ay erkek P3=6.4 -> <P3 (kanal 0)
      historyVisits: [
        {
          id: 'G1',
          tarih: '2026-07-28',
          yasAy: 2,
          kiloKg: 6.5, // 2. ay erkek P85=6.3, P97=7.0 -> P85-P97 (kanal 4)
          tanilar: [],
          ilaclar: [],
          belgeBaglantisi: '#g1',
        },
      ],
    });

    expect(
      growth.warnings.some((w) => w.includes('Persentil kanalı kaybı'))
    ).toBe(true);
    expect(
      growth.warnings.every((w) => w.includes('hekim değerlendirmesi'))
    ).toBe(true);
    expect(growth.svgChart).toContain('<svg');
    expect(growth.svgChart).toContain('WHO Yaşa Göre Ağırlık Eğrisi');
  });

  it('Antropometri Persentil Entegrasyonu: diktede boy, kilo ve baş çevresi verildiğinde Fizik Muayene kartına yaş ve cinsiyete göre WHO persentilleri otomatik eklenir', async () => {
    const pkg = await generateClinicalPackageParallel({
      transcript:
        '6 aylık erkek bebek, sağlam bebek kontrolü, tartısı 8 kg, boyu 68 cm, baş çevresi 43,5 cm.',
    });

    const fm = pkg.documents.fizik_muayene.content;
    expect(fm).toContain('Antropometri ve WHO Persentil');
    expect(fm).toContain('Tartı: 8 kg (P');
    expect(fm).toContain('Boy: 68 cm (P');
    expect(fm).toContain('Baş çevresi: 43,5 cm (P');
    expect(fm).toContain('Boya göre tartı:');
  });

  it('Hız ve Dayanıklılık: Yeni paralel akış eski sıralı akıştan daha hızlıdır (ilk çıktı ≤5 sn, tam paket ≤20 sn) ve bağlantı kesintisinde veri kaybı olmaz', async () => {
    const transcript =
      '5 aylık, 6 kg 400 g, 3 gündür mukuslu ishal, otit nedeniyle 3 gündür seftriakson, gaitada bol lökosit.';

    const legacyRun = await runLegacySequentialPipeline({
      transcript,
      simulatedPerCallLatencyMs: 12,
    });

    const parallelStart = performance.now();
    const parallelPkg = await generateClinicalPackageParallel({ transcript });
    const parallelDurationMs = performance.now() - parallelStart;

    const firstOutputLatency =
      parallelPkg.timings.firstOutputMs - parallelPkg.timings.startedAtMs;
    const fullPackageLatency =
      parallelPkg.timings.fullPackageMs - parallelPkg.timings.startedAtMs;

    console.info(
      `[BENCHMARK] Eski Sıralı Akış: ${legacyRun.totalDurationMs.toFixed(
        1
      )} ms | Yeni Paralel İlk Çıktı (Öncelik 1): ${firstOutputLatency.toFixed(
        1
      )} ms | Yeni Paralel Tam 9 Belge: ${parallelDurationMs.toFixed(1)} ms`
    );

    expect(firstOutputLatency).toBeLessThanOrEqual(5000);
    expect(fullPackageLatency).toBeLessThanOrEqual(20000);
    expect(parallelDurationMs).toBeLessThan(legacyRun.totalDurationMs);

    const stats = getPerformanceStats();
    expect(stats.meetsTargets).toBe(true);

    // Çevrimdışı IndexedDB kuyruk dayanıklılığı
    const queue = new OfflineEncounterQueue();
    await queue.saveEncounterLocally({
      id: 'OFFLINE-1',
      createdAtIso: '2026-11-28T20:00:00Z',
      transcript,
      status: 'pending',
    });
    expect(await queue.listPendingItems()).toHaveLength(1);

    const recovered = await queue.flushWhenOnline(async (item) =>
      generateClinicalPackageParallel({ transcript: item.transcript })
    );
    expect(recovered).toHaveLength(1);
    expect(Object.keys(recovered[0].documents)).toHaveLength(6);
    expect(await queue.listPendingItems()).toHaveLength(0);
  });
});
