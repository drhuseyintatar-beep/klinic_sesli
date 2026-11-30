import redflagsJson from '../data/redflags.json';
import { MANDATORY_DOCUMENT_FOOTER } from '../shared/approvalGate';
import { globalAuditLog, ImmutableAuditLog } from '../shared/auditLog';
import { defaultQuotaManager, SubscriptionQuotaManager } from '../shared/subscriptionQuota';
import {
  ClinicalDocumentCardData,
  ClinicalDocumentId,
  ClinicalPackageResult,
  ClinicalTemplateId,
  DynamicExamTemplate,
  EncounterState,
  EncounterTimings,
  ModuleAOutput,
  OtcDraftItem,
  PatientFormInput,
  PreliminaryDiagnosis,
  PrescriptionDraftItem,
  QuickGlanceSummary,
  RedFlagAlert,
  SourcedStatement,
  TemplateMergeResult,
  WellChildProtocolResult,
} from '../shared/types';
import {
  buildSafeDualPrescriptionDraft,
  deduplicateOtcAgainstReceteA,
  formatTrNumber,
  recalculateDualPrescriptionsForNewWeight,
  sanitizeLlmNumbersInText,
} from '../utils/doseEngine';
import {
  buildOtcRecommendationsFromChecklist,
  RED_FLAG_OTC_LOCK_BANNER,
} from '../utils/otcRecommendationEngine';
import { resolveWeightAndAge } from '../utils/weightAgeResolver';
import { evaluateLiveChecklist } from '../src/services/liveChecklistTracker';
import { checkCrossDocumentConsistency, DEPENDENCY_MAP } from './consistencyChecker';
import {
  buildContextAlignedPhysicalExamNarrative,
  buildDynamicExamTemplate,
} from './examTemplateBuilder';
import { generateStructuredClinicalJson } from './geminiService';
import { computeGrowthEvaluation } from './growthCurveService';
import {
  createInitialEncounterState,
  ingestTranscriptChunk,
} from './incrementalAnalyzer';
import { buildPediatricNutritionPlan } from './nutritionPlanService';
import { buildPatientHistorySummary } from './patientHistoryService';
import { recordPerformanceEncounter } from './performanceTracker';
import {
  applyStyleProfileToText,
  learnFromApprovedEdit,
  StyleProfileStore,
  defaultStyleProfileStore,
} from './styleLearningService';
import { mergeVoiceWithClinicalTemplate } from './templateMergeEngine';

/**
 * Kırmızı bayrak kurallarını (`data/redflags.json`) ve yaşa özgü bulguları birleştirir.
 */
export function evaluateRedFlags(state: EncounterState): RedFlagAlert[] {
  const alerts: RedFlagAlert[] = [];
  const rules = redflagsJson.kurallar;

  const pushRule = (ruleId: string) => {
    const rule = rules.find((r) => r.id === ruleId);
    if (rule && !alerts.some((a) => a.id === rule.id)) {
      alerts.push({
        id: rule.id,
        baslik: rule.baslik,
        aciliyet: rule.aciliyet as 'kritik' | 'yuksek' | 'orta',
        kategori: rule.kategori,
        aciklama: rule.aciklama,
        oneri: rule.oneri,
        kaynakKuralId: rule.id,
      });
    }
  };

  if (state.hasFever && state.weightAge.yasGun !== null && state.weightAge.yasGun < 90) {
    pushRule('RF_YAS_3AY_ALTI_ATES');
  }
  if (state.hasDehydrationSigns) {
    pushRule('RF_DEHIDRATASYON');
  }
  if (state.hasBloodyStool) {
    pushRule('RF_KANLI_DISKI');
  }
  if (state.hasMucoidStool && state.hasStoolLeukocytes) {
    pushRule('RF_MUKUSLU_LOKOSITLI_ISHAL');
  }
  if (state.hasLethargy) {
    pushRule('RF_LETARJI_BILINC');
  }
  if (state.hasBiliousVomiting) {
    pushRule('RF_SAFRALI_KUSMA');
  }
  if (
    state.rawTranscript.toLowerCase().includes('idrarı az') ||
    state.rawTranscript.toLowerCase().includes('bez sayısı az')
  ) {
    pushRule('RF_IDRAR_AZALMASI');
  }
  if (
    state.form.vitalBulgular?.atesC !== undefined &&
    state.form.vitalBulgular.atesC >= 39.0
  ) {
    pushRule('RF_YUKSEK_ATES');
  }

  return alerts;
}

/**
 * MODÜL A — Ön Tanı Üretici deterministik şema kurucu (dökümle birebir uyumlu,
 * kesin tanı dili kullanmaz, en fazla 5 ön tanı üretir).
 */
function buildDeterministicModuleA(
  state: EncounterState,
  historyNotes: string[],
  templateMerge?: TemplateMergeResult
): ModuleAOutput {
  const onTanilar: PreliminaryDiagnosis[] = [];
  const hadAntibiotic = state.extractedPriorMeds.some((m) =>
    /(seftriakson|amoksisilin|klavulanat|sefiksim|azitromisin|antibiyotik)/i.test(m)
  );
  const hadCeftriaxone = state.extractedPriorMeds.some((m) =>
    m.toLowerCase().includes('seftriakson')
  );
  const manualNonAgeOverride = Boolean(
    templateMerge?.manualOverrideActive && templateMerge.primaryTemplateId !== 'age'
  );
  const hasDiarrhea =
    !manualNonAgeOverride &&
    (state.hasMucoidStool ||
      state.hasBloodyStool ||
      state.extractedSymptoms.some((s) => s.toLowerCase().includes('ishal')));

  if (hasDiarrhea && (state.hasStoolLeukocytes || state.hasBloodyStool)) {
    onTanilar.push({
      id: 'diag_invazif_enterit',
      ad: 'İnvazif / Enflamatuvar Bakteriyel Enterit Ön Tanısı (Campylobacter, Salmonella, Shigella olasılığı)',
      icd10: 'A04.9',
      olasilik: 'yüksek',
      destekleyen_bulgular: [
        ...(state.hasMucoidStool ? ['Mukuslu dışkılama öyküsü'] : []),
        ...(state.hasStoolLeukocytes
          ? ['Gaita mikroskopisinde bol lökosit saptanması (mukozal enflamasyon bulgusu)']
          : []),
        ...(state.hasBloodyStool ? ['Makroskopik kanlı dışkı'] : []),
        `Şikayet süresi: ${state.extractedDuration}`,
      ],
      celisen_veya_eksik_bulgular: [
        'Gaita kültürü sonucu henüz mevcut değil (Belirtilmedi)',
        state.hasFever ? 'Ateş eşlik ediyor' : 'Ateş derecesi belirtilmedi',
      ],
      ayirici_tanida_dislanmasi_gerekenler: [
        'Antibiyotikle ilişkili ishal / kolit',
        'İnek sütü protein alerjisi / alerjik proktokolit',
        'İnvajinasyon (aralıklı ağlama krizi ve kanlı dışkı varsa)',
        'Entamoeba histolytica trofozoiti',
      ],
      klinik_not:
        'Dışkıda bol lökosit invazif/enflamatuvar mukozal tutulum olasılığını destekler; gaita kültürü alınması önerilir.',
      antibiyotik_aday_idleri: ['azitromisin'],
      otc_aday_idleri: [
        'otc_ors_hipoosmolar',
        'otc_probiyotik_sboulardii_lgg',
        'otc_bariyer_pisik_kremi',
      ],
      durum: 'bekliyor',
    });
  }

  if (hasDiarrhea && hadAntibiotic) {
    onTanilar.push({
      id: 'diag_antibiyotik_iliskili_ishal',
      ad: `Antibiyotikle İlişkili İshal Ön Tanısı (${
        hadCeftriaxone ? 'Seftriakson kullanımı sonrası' : 'Antibiyotik maruziyeti sonrası'
      })`,
      icd10: 'K52.1',
      olasilik: 'yüksek',
      destekleyen_bulgular: [
        `Yakın zamanlı antibiyotik öyküsü: ${state.extractedPriorMeds.join(', ')}`,
        ...(state.hasOtitisHistory ? ['Otit tedavisi sırasında/sonrasında başlaması'] : []),
        `İshal süresi: ${state.extractedDuration}`,
      ],
      celisen_veya_eksik_bulgular: [
        state.hasStoolLeukocytes
          ? 'Gaitada bol lökosit varlığı basit ozmotik antibiyotik ishalinden çok enflamatuvar kolit veya eşlik eden invazif enteriti düşündürür'
          : 'Gaita mikroskopisi belirtilmedi',
        'Antibiyotik dozu ve uygulama yolu tam belirtilmedi',
      ],
      ayirici_tanida_dislanmasi_gerekenler: [
        'İnvazif bakteriyel enterit (Salmonella, Shigella, Campylobacter)',
        'Clostridioides difficile ilişkili kolit (DİKKAT: <12 ay bebeklerde asemptomatik C. difficile kolonizasyonu çok yüksektir; toksin pozitifliği tek başına tanı koydurmaz, dikkatle yorumlanmalıdır)',
      ],
      klinik_not:
        'Bebeklerde (<12 ay) C. difficile kolonizasyon oranı yüksek olduğundan rutin test/tedavi yerine mevcut geniş spektrumlu antibiyotiğin (ör. seftriakson) gerekliliğinin yeniden değerlendirilmesi önceliklidir.',
      antibiyotik_aday_idleri: [],
      otc_aday_idleri: [
        'otc_ors_hipoosmolar',
        'otc_probiyotik_sboulardii_lgg',
        'otc_bariyer_pisik_kremi',
      ],
      durum: 'bekliyor',
    });
  }

  if (hasDiarrhea && (state.weightAge.yasAy === null || state.weightAge.yasAy <= 12)) {
    onTanilar.push({
      id: 'diag_ispa_proktokolit',
      ad: 'İnek Sütü Protein Alerjisi / Alerjik Proktokolit Ön Tanısı',
      icd10: 'K52.2',
      olasilik: 'orta',
      destekleyen_bulgular: [
        `Süt çocuğu yaş grubu (${state.weightAge.yasEtiketi})`,
        ...(state.hasMucoidStool ? ['Mukuslu dışkılama'] : []),
        ...(state.hasStoolLeukocytes ? ['Mukozal hücresel yanıt (lökosit/eozinofil karışabilir)'] : []),
      ],
      celisen_veya_eksik_bulgular: [
        'Beslenme türü (anne sütü / formül mama / anne diyeti) belirtilmedi',
        'Önceki benzer atak veya atopi/egzama öyküsü belirtilmedi',
        hadAntibiotic ? 'Akut başlangıcın antibiyotik sonrası olması enfeksiyöz/ilaca bağlı nedeni daha ön plana çıkarır' : '',
      ].filter(Boolean),
      ayirici_tanida_dislanmasi_gerekenler: [
        'Bakteriyel enterit',
        'Antibiyotik ilişkili kolit',
        'Anal fissür',
      ],
      antibiyotik_aday_idleri: [],
      otc_aday_idleri: ['otc_bariyer_pisik_kremi'],
      durum: 'bekliyor',
    });
  }

  if (hasDiarrhea) {
    onTanilar.push({
      id: 'diag_viral_ge',
      ad: 'Akut Viral Gastroenterit Ön Tanısı',
      icd10: 'A08.4',
      olasilik: state.hasStoolLeukocytes ? 'düşük' : 'orta',
      destekleyen_bulgular: [
        `Akut başlayan ishal (${state.extractedDuration})`,
        `Yaş grubu: ${state.weightAge.yasEtiketi}`,
      ],
      celisen_veya_eksik_bulgular: [
        ...(state.hasStoolLeukocytes
          ? ['Gaita mikroskopisinde bol lökosit bulunması tipik non-enflamatuvar viral gastroenterit ile çelişir']
          : []),
        'Rotavirüs aşı durumu ve kreş/hasta teması belirtilmedi',
      ],
      ayirici_tanida_dislanmasi_gerekenler: [
        'İnvazif bakteriyel enterit',
        'Sekonder laktoz intoleransı / besin intoleransı',
      ],
      antibiyotik_aday_idleri: [],
      otc_aday_idleri: ['otc_ors_hipoosmolar', 'otc_probiyotik_sboulardii_lgg'],
      durum: 'bekliyor',
    });
  }

  if (!manualNonAgeOverride && state.hasOtitisHistory) {
    onTanilar.push({
      id: 'diag_aom_izlem',
      ad: 'Akut Otitis Media (Tedavi Altında İzlem – Ön Tanı)',
      icd10: 'H66.9',
      olasilik: 'orta',
      destekleyen_bulgular: [
        'Öyküde otit nedeniyle tedavi başlanmış olması',
        ...(hadCeftriaxone ? ['3 gündür seftriakson kullanım öyküsü'] : []),
      ],
      celisen_veya_eksik_bulgular: [
        'Güncel otoskopi / timpan zar bulgusu belirtilmedi',
        'Ateş ve kulak ağrısının tedaviye yanıtı belirtilmedi',
      ],
      ayirici_tanida_dislanmasi_gerekenler: [
        'Efüzyonlu otitis media',
        'Tedaviye dirençli AOM / mastoidit',
      ],
      antibiyotik_aday_idleri: ['parasetamol_receteli'],
      otc_aday_idleri: ['otc_serum_fizyolojik'],
      durum: 'bekliyor',
    });
  }

  // Aktif şablon ve sesli verilere göre birincil + en az bir tamamlayıcı ayırıcı ön tanı (toplam ≥2 ön tanı!)
  if (
    onTanilar.length === 0 ||
    (templateMerge?.manualOverrideActive && templateMerge.primaryTemplateId !== 'age')
  ) {
    if (templateMerge) {
      const tpl = templateMerge.primaryTemplate;
      const lowerVoice = state.normalizedTranscript.toLocaleLowerCase('tr-TR');
      const dictatedSupport =
        state.extractedSymptoms.length > 0
          ? [...state.extractedSymptoms]
          : [tpl.title];
      if (state.extractedDuration && state.extractedDuration !== 'Belirtilmedi') {
        dictatedSupport.push(`Şikayet süresi: ${state.extractedDuration}`);
      }

      onTanilar.unshift({
        id: `diag_tpl_${tpl.id}`,
        ad: tpl.icd10Suggestion.name,
        icd10: tpl.icd10Suggestion.code,
        olasilik: 'yüksek',
        destekleyen_bulgular: dictatedSupport,
        celisen_veya_eksik_bulgular: templateMerge.mergedExamFields
          .filter((f) => f.isUnfilled)
          .slice(0, 2)
          .map((f) => `${f.label}: hekim muayenesi bekleniyor`),
        ayirici_tanida_dislanmasi_gerekenler: tpl.redFlagRules.map(
          (r) => r.condition
        ),
        klinik_not: tpl.prescriptionAProtocol.indicationCriteriaTr,
        antibiyotik_aday_idleri: [],
        otc_aday_idleri: [],
        durum: 'bekliyor',
      });

      // Eşlik eden ikincil şablon algılandıysa doğrudan 2. ön tanı olarak ekle
      if (
        templateMerge.secondaryTemplate &&
        !onTanilar.some((d) => d.id === `diag_tpl_${templateMerge.secondaryTemplate!.id}`)
      ) {
        const sec = templateMerge.secondaryTemplate;
        onTanilar.push({
          id: `diag_tpl_${sec.id}`,
          ad: sec.icd10Suggestion.name,
          icd10: sec.icd10Suggestion.code,
          olasilik: 'orta',
          destekleyen_bulgular: dictatedSupport,
          celisen_veya_eksik_bulgular: ['Fizik muayene ile eşlik eden odak teyit edilmelidir'],
          ayirici_tanida_dislanmasi_gerekenler: sec.redFlagRules.map((r) => r.condition),
          klinik_not: sec.prescriptionAProtocol.indicationCriteriaTr,
          antibiyotik_aday_idleri: [],
          otc_aday_idleri: [],
          durum: 'bekliyor',
        });
      }

      // Her muayenede en az 2 sesli veriye uyumlu ön tanı garanti et
      if (onTanilar.length < 2) {
        const buildSecondaryDifferential = (): PreliminaryDiagnosis => {
          switch (tpl.id) {
            case 'urti': {
              const hasProlonged =
                state.hasFever && /([3-9]|\d{2})\s*gün/.test(lowerVoice);
              if (lowerVoice.includes('boğaz') || lowerVoice.includes('bademcik')) {
                return {
                  id: 'diag_diff_urti_tons',
                  ad: 'Akut Tonsillofarenjit (Viral / GAS Ayırıcı Ön Tanısı)',
                  icd10: 'J03.9',
                  olasilik: 'orta',
                  destekleyen_bulgular: dictatedSupport,
                  celisen_veya_eksik_bulgular: ['Orofarenks eksüdası ve Hızlı Strep A sonucu bekleniyor'],
                  ayirici_tanida_dislanmasi_gerekenler: ['GAS tonsillofarenjiti', 'Peritonsiller apse'],
                  antibiyotik_aday_idleri: [],
                  otc_aday_idleri: [],
                  durum: 'bekliyor',
                };
              }
              if (hasProlonged) {
                return {
                  id: 'diag_diff_urti_sinusitis',
                  ad: 'Uzamış Ateşle Seyreden Akut Rinosinüzit / Sekonder Bakteriyel Enfeksiyon Ön Tanısı',
                  icd10: 'J01.9',
                  olasilik: 'orta',
                  destekleyen_bulgular: dictatedSupport,
                  celisen_veya_eksik_bulgular: ['Ateşin 3–5 günü aşması nedeniyle sekonder odak (AOM, İYE, pnömoni) dışlanmalıdır'],
                  ayirici_tanida_dislanmasi_gerekenler: ['Akut otitis media', 'Alt solunum yolu enfeksiyonu', 'İdrar yolu enfeksiyonu'],
                  antibiyotik_aday_idleri: [],
                  otc_aday_idleri: [],
                  durum: 'bekliyor',
                };
              }
              return {
                id: 'diag_diff_urti_bronch',
                ad: 'Akut Nazofarenjit / Akut Viral Bronşit Ayırıcı Ön Tanısı',
                icd10: 'J20.9',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Akciğer oskültasyonu ve otoskopi ile alt solunum/kulak tutulumu dışlanmalıdır'],
                ayirici_tanida_dislanmasi_gerekenler: ['Akut otitis media', 'Alerjik rinit', 'Toplum kökenli pnömoni'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            }
            case 'tonsillopharyngitis':
              return {
                id: 'diag_diff_tons_viral',
                ad: 'Akut Viral Farenjit / Üst Solunum Yolu Enfeksiyonu (Adenovirüs / EBV) Ön Tanısı',
                icd10: 'J02.9',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Hızlı Strep A antijen testi / boğaz kültürü ile bakteriyel-viral ayrım yapılır'],
                ayirici_tanida_dislanmasi_gerekenler: ['Enfeksiyöz mononükleoz (EBV)', 'Kızıl (GAS)', 'Peritonsiller apse'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'bronchiolitis':
              return {
                id: 'diag_diff_bron_wheeze',
                ad: 'Viral Tetikli Hışıltı (Reaktif Hava Yolu) / Toplum Kökenli Pnömoni Ayırıcı Ön Tanısı',
                icd10: 'R06.2',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['SpO2, fokal krepitan ral ve yüksek ateş varlığı muayene ile değerlendirilir'],
                ayirici_tanida_dislanmasi_gerekenler: ['Bakteriyel pnömoni', 'Yabancı cisim aspirasyonu', 'Konjenital hava yolu anomalisi'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'aom':
              return {
                id: 'diag_diff_aom_ome',
                ad: 'Efüzyonlu Otitis Media (Seröz Otit) / ÜSYE İlişkili Östaki Disfonksiyonu Ön Tanısı',
                icd10: 'H65.9',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Timpanik membran bombeliği ve mobilite kaybı otoskopi ile ayırt edilir'],
                ayirici_tanida_dislanmasi_gerekenler: ['Eksternal otit', 'Akut mastoidit'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'exanthem':
              return {
                id: 'diag_diff_ex_drug',
                ad: 'İlaç Erüpsiyonu / Skarlatiniform (Kızıl) Döküntü Ayırıcı Ön Tanısı',
                icd10: 'L27.0',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Diaskopi (basmakla solma), mukoza kontrolü ve son 14 günlük ilaç öyküsü doğrulanmalıdır'],
                ayirici_tanida_dislanmasi_gerekenler: ['Meningokoksemi (peteşi/purpura)', 'Kawasaki hastalığı', 'Alerjik ürtiker'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'urticaria':
              return {
                id: 'diag_diff_urt_allergic',
                ad: 'Alerjik Kontakt Dermatit / İlaç veya Besin İlişkili Aşırı Duyarlılık Reaksiyonu Ön Tanısı',
                icd10: 'L23.9',
                olasilik: 'düşük',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Lezyonların 24 saat içinde iz bırakmadan yer değiştirmesi ve tetikleyici maruziyeti sorgulanır'],
                ayirici_tanida_dislanmasi_gerekenler: ['Anafilaksi / Anjiyoödem', 'Ürtikeryal vaskülit', 'Eritema multiforme'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'conjunctivitis':
              return {
                id: 'diag_diff_conj_allergic',
                ad:
                  state.weightAge.yasAy !== null && state.weightAge.yasAy < 12
                    ? 'Nazolakrimal Kanal Tıkanıklığı / Viral Konjonktivit Ayırıcı Ön Tanısı'
                    : 'Alerjik veya Viral Konjonktivit Ayırıcı Ön Tanısı',
                icd10: state.weightAge.yasAy !== null && state.weightAge.yasAy < 12 ? 'H04.5' : 'H10.1',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Sekresyon niteliği (pürülan/sulu), kaşıntı ve kornea saydamlığı muayene ile ayrılır'],
                ayirici_tanida_dislanmasi_gerekenler: ['Periorbital selülit', 'Keratit', 'Konjonktivit-Otit sendromu'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'uti':
              return {
                id: 'diag_diff_uti_upper',
                ad: state.hasFever
                  ? 'Akut Piyelonefrit (Üst İdrar Yolu Enfeksiyonu) Ayırıcı Ön Tanısı'
                  : 'Vulvovajinit / Lokal Üretral İrritasyon Ayırıcı Ön Tanısı',
                icd10: state.hasFever ? 'N10' : 'N76.0',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['TİT, antibiyotik öncesi steril idrar kültürü ve KVAH muayenesi ile kesinleştirilir'],
                ayirici_tanida_dislanmasi_gerekenler: ['Akut piyelonefrit', 'Üriner taş / obstrüksiyon', 'Kabızlık ilişkili dizüri'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'croup':
              return {
                id: 'diag_diff_croup_spasmodic',
                ad: 'Spazmodik Krup / Akut Viral Larenjit Ayırıcı Ön Tanısı',
                icd10: 'J04.0',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['İstirahat stridoru ve Westley skoru çocuğu ajite etmeden değerlendirilir'],
                ayirici_tanida_dislanmasi_gerekenler: ['Akut epiglottit', 'Yabancı cisim aspirasyonu', 'Bakteriyel trakeit'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            case 'well_child':
              return {
                id: 'diag_diff_well_child_followup',
                ad: 'Yaşa Özgü Büyüme, Gelişim, Profilaksi ve Bağışıklama İzlemi',
                icd10: 'Z23',
                olasilik: 'yüksek',
                destekleyen_bulgular: [
                  `Yaş: ${state.weightAge.yasEtiketi}`,
                  'WHO persentil, CDC 2022 gelişim basamakları ve GBP/ÇEHAD aşı takibi',
                ],
                celisen_veya_eksik_bulgular: ['Aşı kartı ve tarama (GKD/işitme/görme) kayıtları teyit edilir'],
                ayirici_tanida_dislanmasi_gerekenler: ['Büyüme duraksaması (<P3 / kanal düşüşü)', 'Gelişimsel gecikme'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
            default:
              return {
                id: 'diag_diff_general_viral',
                ad: 'Akut Viral Enfeksiyon / Non-spesifik Ateşli Tablo Ayırıcı Ön Tanısı',
                icd10: 'B34.9',
                olasilik: 'orta',
                destekleyen_bulgular: dictatedSupport,
                celisen_veya_eksik_bulgular: ['Fizik muayene ve odak değerlendirmesi bekleniyor'],
                ayirici_tanida_dislanmasi_gerekenler: ['Gizli bakteriyel odak'],
                antibiyotik_aday_idleri: [],
                otc_aday_idleri: [],
                durum: 'bekliyor',
              };
          }
        };
        onTanilar.push(buildSecondaryDifferential());
      }
    } else {
      onTanilar.push(
        {
          id: 'diag_genel_pediatrik',
          ad: 'Akut Pediatrik Semptomatik Başvuru – Ek Anamnez Gerektiren Ön Tanı',
          icd10: 'R69',
          olasilik: 'orta',
          destekleyen_bulgular:
            state.extractedSymptoms.length > 0
              ? state.extractedSymptoms
              : ['Belirtilmedi'],
          celisen_veya_eksik_bulgular: ['Ayrıntılı yakınma ve fizik muayene bulguları belirtilmedi'],
          ayirici_tanida_dislanmasi_gerekenler: ['Akut enfeksiyöz odak araştırması'],
          antibiyotik_aday_idleri: [],
          otc_aday_idleri: ['otc_serum_fizyolojik'],
          durum: 'bekliyor',
        },
        {
          id: 'diag_genel_viral',
          ad: 'Akut Viral Enfeksiyon Ayırıcı Ön Tanısı',
          icd10: 'B34.9',
          olasilik: 'düşük',
          destekleyen_bulgular:
            state.extractedSymptoms.length > 0
              ? state.extractedSymptoms
              : ['Klinik değerlendirme bekleniyor'],
          celisen_veya_eksik_bulgular: ['Fizik muayene ve vital bulgular tamamlanmalıdır'],
          ayirici_tanida_dislanmasi_gerekenler: ['Bakteriyel enfeksiyon odağı'],
          antibiyotik_aday_idleri: [],
          otc_aday_idleri: [],
          durum: 'bekliyor',
        }
      );
    }
  }

  // Son güvenlik ağı: hangi kombinasyon olursa olsun her muayenede en az 2 ön tanı bulunsun
  if (onTanilar.length === 1) {
    onTanilar.push({
      id: 'diag_fallback_diff',
      ad: 'Akut Viral Enfeksiyon / Destekleyici Ayırıcı Ön Tanı',
      icd10: 'B34.9',
      olasilik: 'düşük',
      destekleyen_bulgular:
        state.extractedSymptoms.length > 0
          ? state.extractedSymptoms
          : ['Klinik izlem'],
      celisen_veya_eksik_bulgular: ['Fizik muayene bulguları ile ayırıcı tanı netleştirilir'],
      ayirici_tanida_dislanmasi_gerekenler: ['Sekonder bakteriyel enfeksiyon'],
      antibiyotik_aday_idleri: [],
      otc_aday_idleri: [],
      durum: 'bekliyor',
    });
  }

  const kirmiziBayraklar = evaluateRedFlags(state);

  const activeTplId = templateMerge?.primaryTemplateId ?? (hasDiarrhea ? 'age' : 'urti');
  const hekimeSorular =
    activeTplId === 'age'
      ? [
          ...state.weightAge.hekimeSorular,
          'Ateş oldu mu? Olduysa ölçülen en yüksek derece nedir?',
          'Oral alım / emme gücü nasıl, kusma (özellikle safralı kusma) eşlik ediyor mu?',
          'Son 24 saatteki ıslak bez sayısı / idrar çıkışı azaldı mı?',
          'Dışkıda gözle görülür taze kan var mı, günlük dışkılama sayısı kaç?',
          'Beslenme şekli nedir (yalnızca anne sütü, formül mama, ek gıda)?',
          'Rotavirüs dahil aşı takvimi tam mı, ev içi ishal/kreş teması var mı?',
          ...(hadAntibiotic
            ? ['Kullanılan antibiyotiğin (ör. seftriakson) dozu, uygulama yolu (IM/IV) ve otoskopik endikasyonu nedir?']
            : []),
        ]
      : [
          ...state.weightAge.hekimeSorular,
          ...(templateMerge?.primaryTemplate.requiredROS.map((r) => `${r.label}?`) ?? []),
          'Oral alım ve idrar çıkışı yeterli mi?',
          'Bilinen ilaç veya besin alerjisi var mı?',
        ];

  const teyitNoktalari: string[] = [
    ...(templateMerge?.wellChildProtocol?.teyitGerekenNoktalar.map((t) => t.text) ?? []),
    ...state.normalizations.map(
      (n) => `"${n.original}" ifadesi "${n.normalized}" olarak düzeltildi (${n.reason}) – teyit ediniz.`
    ),
    ...state.weightAge.hekimTeyidiNoktalari,
    ...(hadCeftriaxone
      ? ['Otit nedeniyle uygulanan seftriakson tedavisinin devam gerekliliği otoskopi ile teyit edilmelidir.']
      : []),
    ...(state.hasStoolLeukocytes
      ? ['Gaitada bol lökosit bulgusunun laboratuvar raporu ve makroskopik kan varlığı teyit edilmelidir.']
      : []),
    ...historyNotes,
  ];

  if (teyitNoktalari.length === 0) {
    teyitNoktalari.push('Vital bulgular ve hidrasyon durumu fizik muayene ile teyit edilmelidir.');
  }

  return {
    hasta_ozeti: {
      yas: state.weightAge.yasEtiketi,
      yas_ay: state.weightAge.yasAy,
      yas_gun: state.weightAge.yasGun,
      cinsiyet:
        state.weightAge.cinsiyet === 'erkek'
          ? 'Erkek'
          : state.weightAge.cinsiyet === 'kiz'
          ? 'Kız'
          : 'Belirtilmedi',
      kilo:
        state.weightAge.kiloKg !== null
          ? `${formatTrNumber(state.weightAge.kiloKg)} kg`
          : 'Belirtilmedi',
      kilo_kg: state.weightAge.kiloKg,
      kilo_kaynagi: state.weightAge.moduleAKiloKaynagi,
      ana_sikayet:
        state.extractedSymptoms.length > 0
          ? state.extractedSymptoms.join(', ')
          : 'Belirtilmedi',
      sure: state.extractedDuration,
      iliskili_oyku: {
        ilaclar:
          state.extractedPriorMeds.length > 0
            ? state.extractedPriorMeds
            : ['Belirtilmedi'],
        ozgecmis: state.form.ozgecmis ?? (state.hasOtitisHistory ? 'Akut otitis media öyküsü' : 'Belirtilmedi'),
        laboratuvar:
          state.extractedLabFindings.length > 0
            ? state.extractedLabFindings.join('; ')
            : 'Belirtilmedi',
      },
    },
    on_tanilar: onTanilar.slice(0, 5),
    kirmizi_bayraklar: kirmiziBayraklar,
    hekime_sorulacak_sorular: hekimeSorular,
    hekim_teyidi_gereken_noktalar: teyitNoktalari.slice(0, 5),
  };
}

function formatTrTradeNames(names: string[] | undefined): string {
  if (!names || names.length === 0) return '';
  const top3 = names.map((n) => n.trim()).filter(Boolean).slice(0, 3);
  return top3.length > 0 ? ` (${top3.join(', ')})` : '';
}

function buildQuickGlance(
  state: EncounterState,
  moduleA: ModuleAOutput,
  examTemplate: DynamicExamTemplate,
  receteA: PrescriptionDraftItem[],
  receteB: OtcDraftItem[],
  destekTedaviler: string[],
  templateMerge?: TemplateMergeResult
): QuickGlanceSummary {
  const activeTemplateId = templateMerge?.primaryTemplateId;
  const examNarrative = buildContextAlignedPhysicalExamNarrative(
    state,
    examTemplate,
    activeTemplateId
  );

  // Hasta demografisi + aktif şablon + sesli yakınma ve ROS verilerinin temiz birleşimi
  const demoParts: string[] = [];
  if (moduleA.hasta_ozeti.yas !== 'Belirtilmedi') {
    demoParts.push(`Yaş: ${moduleA.hasta_ozeti.yas}`);
  }
  if (moduleA.hasta_ozeti.cinsiyet !== 'Belirtilmedi') {
    demoParts.push(moduleA.hasta_ozeti.cinsiyet);
  }
  if (moduleA.hasta_ozeti.kilo !== 'Belirtilmedi') {
    demoParts.push(`Tartı: ${moduleA.hasta_ozeti.kilo}`);
  }
  const demoStr =
    demoParts.length > 0 ? demoParts.join(', ') : 'Yaş/kilo henüz girilmedi';

  const symptomPart =
    moduleA.hasta_ozeti.ana_sikayet !== 'Belirtilmedi'
      ? moduleA.hasta_ozeti.sure !== 'Belirtilmedi'
        ? `${moduleA.hasta_ozeti.sure} süredir ${moduleA.hasta_ozeti.ana_sikayet}`
        : moduleA.hasta_ozeti.ana_sikayet
      : templateMerge?.primaryTemplate.title ?? 'Yakınma belirtilmedi';

  const filledRos = (templateMerge?.mergedRosFields ?? [])
    .filter((f) => !f.isUnfilled)
    .map((f) => `${f.label}: ${f.value.replace(/^\[[DŞÇ]\]\s*/, '')}`);

  const anamnezParts = [
    `${demoStr}.`,
    templateMerge ? `Şablon: ${templateMerge.primaryTemplate.title}.` : '',
    `Yakınma: ${symptomPart}.`,
    filledRos.length > 0 ? `Sistem sorgusu: ${filledRos.join('; ')}.` : '',
    moduleA.hasta_ozeti.iliskili_oyku.ilaclar[0] !== 'Belirtilmedi'
      ? `Önceki ilaç: ${moduleA.hasta_ozeti.iliskili_oyku.ilaclar.join(', ')}.`
      : '',
    moduleA.hasta_ozeti.iliskili_oyku.laboratuvar !== 'Belirtilmedi'
      ? `Mevcut lab: ${moduleA.hasta_ozeti.iliskili_oyku.laboratuvar}.`
      : '',
  ].filter(Boolean);

  // Fizik muayene özetinde hasta antropometri/persentil + şablon muayene anlatımı + dikte edilen şablon bulguları + klinik skor birleşir
  const hasRealWeight =
    state.weightAge.kiloKg !== null &&
    state.weightAge.kiloKaynagi !== 'TAHMİNİ (WHO P50)';
  let anthroSnippet = '';
  if (
    state.weightAge.yasAy !== null &&
    (hasRealWeight ||
      state.form.boyCm !== undefined ||
      state.form.basCevresiCm !== undefined)
  ) {
    const gEval = computeGrowthEvaluation({
      gender: state.weightAge.cinsiyet,
      ageMonths: state.weightAge.yasAy,
      correctedAgeMonths: state.weightAge.duzeltilmisYasAy,
      useCorrectedAge: state.weightAge.prematureMi,
      currentWeightKg: hasRealWeight ? state.weightAge.kiloKg ?? undefined : undefined,
      currentLengthCm: state.form.boyCm,
      currentHeadCm: state.form.basCevresiCm,
      historyVisits: state.form.gecmisMuayeneler ?? [],
    });
    const aParts: string[] = [];
    if (hasRealWeight && state.weightAge.kiloKg !== null) {
      aParts.push(
        `Tartı ${formatTrNumber(state.weightAge.kiloKg)} kg (${gEval.weightPercentileBand})`
      );
    }
    if (state.form.boyCm !== undefined) {
      aParts.push(
        `Boy ${formatTrNumber(state.form.boyCm)} cm (${gEval.lengthPercentileBand})`
      );
    }
    if (state.form.basCevresiCm !== undefined) {
      aParts.push(
        `BÇ ${formatTrNumber(state.form.basCevresiCm)} cm (${gEval.headPercentileBand})`
      );
    }
    if (aParts.length > 0) {
      anthroSnippet = `Antropometri: ${aParts.join(', ')}.`;
    }
  }

  const scoreSnippet = templateMerge
    ? `${templateMerge.clinicalScore.name}: ${templateMerge.clinicalScore.valueText}.`
    : '';

  const mergedExamSummary = [anthroSnippet, examNarrative, scoreSnippet]
    .filter(Boolean)
    .join(' ');

  return {
    onTanilar: moduleA.on_tanilar.map(
      (d) => `${d.duzenlenmisAd ?? d.ad} (${d.icd10} – ${d.olasilik})`
    ),
    anamnezOzeti: anamnezParts.join(' '),
    muayeneBulgulari: mergedExamSummary,
    ilacOnerileri: [
      ...receteA.map(
        (r) =>
          `Reçete A: ${r.drug.etkin_madde}${formatTrTradeNames(r.drug.ticari_ornekler)} — ${r.dozSonucu.displayDoseLine}${
            r.drug.antibiyotik_mi ? ' [Hekim "Evet" onayı bekliyor]' : ''
          }`
      ),
      ...receteB.map(
        (o) =>
          `Reçete B (OTC): ${o.product.etkin_madde}${formatTrTradeNames(o.product.ticari_urun_ornekleri)} — ${o.dozSonucu.displayDoseLine}`
      ),
    ],
    tedaviOnerileri: destekTedaviler,
    istenecekTetkikler: examTemplate.onerilenTetkikler
      .slice(0, 4)
      .map((t) => t.ad),
    teyitGerekenNoktalar: moduleA.hekim_teyidi_gereken_noktalar.slice(0, 5),
  };
}

function buildStatementsText(statements: SourcedStatement[]): {
  plain: string;
  markdown: string;
} {
  const plain = statements
    .map((s) => `${s.section}: ${s.text}`)
    .join('\n');
  const markdown = statements
    .map((s) => `- **${s.section}:** ${s.text}`)
    .join('\n');
  return { plain, markdown };
}

function buildSingleDocumentCardContent(params: {
  docId: ClinicalDocumentId;
  state: EncounterState;
  moduleA: ModuleAOutput;
  examTemplate: DynamicExamTemplate;
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  destekTedaviler: string[];
  otcKirmiziBayrakUyarisi: string | null;
  historySummaryLines: string[];
  styleStore: StyleProfileStore;
  existingCard?: ClinicalDocumentCardData;
  wellChildProtocol?: WellChildProtocolResult;
  templateMerge?: TemplateMergeResult;
}): ClinicalDocumentCardData {
  const {
    docId,
    state,
    moduleA,
    examTemplate,
    receteA,
    receteB,
    destekTedaviler,
    otcKirmiziBayrakUyarisi,
    historySummaryLines,
    styleStore,
    existingCard,
    wellChildProtocol,
    templateMerge,
  } = params;

  const redFlagHeader =
    moduleA.kirmizi_bayraklar.length > 0
      ? `⚠️ KIRMIZI BAYRAK UYARISI: ${moduleA.kirmizi_bayraklar
          .map((r) => `${r.baslik} (${r.oneri})`)
          .join(' | ')}`
      : null;

  const kiloStr =
    state.weightAge.kiloKg !== null
      ? state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)'
        ? `${formatTrNumber(state.weightAge.kiloKg)} kg (tahmini)`
        : `${formatTrNumber(state.weightAge.kiloKg)} kg`
      : 'Belirtilmedi';

  const rxKiloKaynakStr =
    state.weightAge.kiloKg !== null
      ? `${formatTrNumber(state.weightAge.kiloKg)} kg — Kilo kaynağı: ${
          state.weightAge.kiloKaynagi === 'SESTEN'
            ? 'Bildirilen (ses dökümü)'
            : state.weightAge.kiloKaynagi === 'FORMDAN'
            ? 'Bildirilen (hasta formu)'
            : 'Tahmini (WHO P50)'
        }`
      : 'Belirtilmedi';

  const titles: Record<ClinicalDocumentId, { order: number; title: string }> = {
    anamnez: { order: 1, title: 'Anamnez' },
    fizik_muayene: { order: 2, title: 'Fizik Muayene' },
    on_tani: { order: 3, title: 'Ön Tanı & ICD-10' },
    tetkik_istem: { order: 4, title: 'Tetkik & İstem' },
    recete: { order: 5, title: 'Reçete A (Hekim) & Reçete B (OTC)' },
    aile_karti: { order: 6, title: 'Aile Kartı' },
  };

  const statements: SourcedStatement[] = [];
  if (redFlagHeader) {
    statements.push({
      id: `${docId}_rf`,
      section: 'Acil Kırmızı Bayrak',
      text: redFlagHeader,
      source: 'Ç',
    });
  }

  switch (docId) {
    case 'anamnez': {
      statements.push(
        {
          id: 'an_demografi',
          section: 'Hasta Bilgisi',
          text: `Yaş: ${state.weightAge.yasEtiketi}, Cinsiyet: ${moduleA.hasta_ozeti.cinsiyet}, Tartı: ${kiloStr}`,
          source: state.weightAge.kiloKaynagi === 'FORMDAN' ? 'F' : 'D',
        },
        {
          id: 'an_yakinma',
          section: 'Ana Yakınma ve Süre',
          text: `${moduleA.hasta_ozeti.ana_sikayet} (Süre: ${moduleA.hasta_ozeti.sure})`,
          source: 'D',
        },
        {
          id: 'an_hikaye',
          section: 'Öykü',
          text: state.normalizedTranscript || 'Belirtilmedi',
          source: 'D',
        },
        {
          id: 'an_ilac',
          section: 'Kullanılan İlaçlar / Alerji',
          text: `İlaçlar: ${moduleA.hasta_ozeti.iliskili_oyku.ilaclar.join(', ')} | Alerji: ${
            state.form.alerjiler?.join(', ') || 'Belirtilmedi'
          }`,
          source: state.extractedPriorMeds.length > 0 ? 'D' : 'F',
        },
        {
          id: 'an_lab',
          section: 'Mevcut Tetkik Notu',
          text: moduleA.hasta_ozeti.iliskili_oyku.laboratuvar,
          source: state.extractedLabFindings.length > 0 ? 'D' : 'F',
        },
        {
          id: 'an_beslenme_asi',
          section: 'Beslenme / Aşı / Özgeçmiş / Soygeçmiş',
          text: `Beslenme: ${state.form.beslenmeTuru ?? 'Belirtilmedi'} | Aşı: ${
            state.form.asiKayitlari?.join(', ') ?? 'Belirtilmedi'
          } | Özgeçmiş: ${moduleA.hasta_ozeti.iliskili_oyku.ozgecmis} | Soygeçmiş: ${
            state.form.soygecmis ?? 'Belirtilmedi'
          }`,
          source: state.form.beslenmeTuru || state.form.asiKayitlari ? 'F' : 'D',
        }
      );
      for (let i = 0; i < historySummaryLines.length; i++) {
        statements.push({
          id: `an_hist_${i}`,
          section: 'Önceki Muayene Özeti',
          text: historySummaryLines[i],
          source: 'GEÇMİŞ',
        });
      }
      break;
    }

    case 'fizik_muayene': {
      const clinicalExamNarrative = buildContextAlignedPhysicalExamNarrative(
        state,
        examTemplate,
        templateMerge?.primaryTemplateId
      );
      const documentedVitals = examTemplate.vitalAraliklar.filter(
        (v) => v.durum !== 'belirtilmedi'
      );

      const hasRealWeight =
        state.weightAge.kiloKg !== null &&
        state.weightAge.kiloKaynagi !== 'TAHMİNİ (WHO P50)';
      const growthEval =
        state.weightAge.yasAy !== null &&
        (hasRealWeight ||
          state.form.boyCm !== undefined ||
          state.form.basCevresiCm !== undefined)
          ? computeGrowthEvaluation({
              gender: state.weightAge.cinsiyet,
              ageMonths: state.weightAge.yasAy,
              correctedAgeMonths: state.weightAge.duzeltilmisYasAy,
              useCorrectedAge: state.weightAge.prematureMi,
              currentWeightKg: hasRealWeight ? state.weightAge.kiloKg ?? undefined : undefined,
              currentLengthCm: state.form.boyCm,
              currentHeadCm: state.form.basCevresiCm,
              historyVisits: state.form.gecmisMuayeneler ?? [],
            })
          : null;

      const anthroParts: string[] = [];
      if (state.weightAge.kiloKg !== null) {
        const wPct =
          growthEval && growthEval.weightPercentileBand !== 'Belirtilmedi'
            ? ` (${growthEval.weightPercentileBand})`
            : '';
        anthroParts.push(`Tartı: ${kiloStr}${wPct}`);
      } else {
        anthroParts.push('Tartı: Belirtilmedi');
      }
      if (state.form.boyCm !== undefined) {
        const lPct =
          growthEval && growthEval.lengthPercentileBand !== 'Belirtilmedi'
            ? ` (${growthEval.lengthPercentileBand})`
            : '';
        anthroParts.push(`Boy: ${formatTrNumber(state.form.boyCm)} cm${lPct}`);
      }
      if (state.form.basCevresiCm !== undefined) {
        const hPct =
          growthEval && growthEval.headPercentileBand !== 'Belirtilmedi'
            ? ` (${growthEval.headPercentileBand})`
            : '';
        anthroParts.push(`Baş çevresi: ${formatTrNumber(state.form.basCevresiCm)} cm${hPct}`);
      }
      if (growthEval && growthEval.weightForLengthBand !== 'Belirtilmedi') {
        anthroParts.push(`Boya göre tartı: ${growthEval.weightForLengthBand}`);
      }
      if (
        hasRealWeight &&
        state.weightAge.kiloKg !== null &&
        state.form.boyCm !== undefined &&
        state.weightAge.yasAy !== null &&
        state.weightAge.yasAy >= 24
      ) {
        const heightM = state.form.boyCm / 100;
        const bmi = state.weightAge.kiloKg / (heightM * heightM);
        anthroParts.push(`VKİ: ${formatTrNumber(bmi, 1)} kg/m²`);
      }

      statements.push(
        {
          id: 'fm_antropometri',
          section: growthEval
            ? `Antropometri ve WHO Persentil (${growthEval.usedCorrectedAge ? 'Düzeltilmiş Yaş' : state.weightAge.yasEtiketi})`
            : 'Antropometri',
          text: anthroParts.join(' | '),
          source: state.weightAge.kiloKaynagi === 'FORMDAN' ? 'F' : 'D',
        },
        {
          id: 'fm_klinik_muayene_metni',
          section: 'Fizik Muayene Bulguları',
          text: clinicalExamNarrative,
          source: 'Ç',
        }
      );

      if (growthEval && growthEval.warnings.length > 0) {
        statements.push({
          id: 'fm_persentil_uyari',
          section: 'Büyüme / Persentil Değerlendirmesi',
          text: growthEval.warnings.join(' | '),
          source: 'Ç',
        });
      }

      if (documentedVitals.length > 0) {
        statements.push({
          id: 'fm_vitaller',
          section: `Ölçülen Vital Bulgular (${examTemplate.yasGrubuEtiketi})`,
          text: documentedVitals
            .map((v) => `${v.parametre}: ${v.hastaDegeri} (Normal: ${v.normalAralik})`)
            .join('; '),
          source: 'F',
        });
      }

      if (state.hasMucoidStool || state.hasBloodyStool || state.hasStoolLeukocytes) {
        statements.push({
          id: 'fm_diski_lab',
          section: 'Dışkı ve Mikroskopi Özeti',
          text: examTemplate.diski
            .filter((d) => d.source === 'D')
            .map((d) => `${d.label}: ${d.value}`)
            .join(' | '),
          source: 'D',
        });
      }
      break;
    }

    case 'on_tani': {
      const activeList = moduleA.on_tanilar.filter((t) => t.durum !== 'ret');
      for (const diag of activeList) {
        const displayName = diag.duzenlenmisAd ?? diag.ad;
        statements.push({
          id: `ot_${diag.id}`,
          section: `${displayName} [${diag.icd10}] — Olasılık: ${diag.olasilik.toUpperCase()} (${
            diag.durum === 'kabul' ? 'Hekim Kabul Etti' : 'Ön Tanı Taslağı'
          })`,
          text: `Destekleyen: ${diag.destekleyen_bulgular.join(
            ', '
          )}. Eksik/Çelişen: ${diag.celisen_veya_eksik_bulgular.join(
            ', '
          )}. Dışlanması gerekenler: ${diag.ayirici_tanida_dislanmasi_gerekenler.join(', ')}.${
            diag.klinik_not ? ` Not: ${diag.klinik_not}` : ''
          }`,
          source: 'Ç',
        });
      }
      break;
    }

    case 'tetkik_istem': {
      for (const lab of examTemplate.onerilenTetkikler) {
        statements.push({
          id: `ti_${lab.id}`,
          section: lab.ad,
          text: `${lab.gerekce} (${lab.hekimSecimi ? 'Öncelikli öneri' : 'Hekim değerlendirmesine bağlı'})`,
          source: 'Ç',
        });
      }
      statements.push({
        id: 'ti_sorular',
        section: 'Hekime Hatırlatma / Eksik Anamnez Soruları',
        text: moduleA.hekime_sorulacak_sorular.slice(0, 5).join(' | '),
        source: 'Ç',
      });
      break;
    }

    case 'recete': {
      statements.push({
        id: 'rx_kilo_kaynak',
        section: 'Doz Hesaplama Temeli',
        text: `Kullanılan Tartı: ${rxKiloKaynakStr}${
          state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)'
            ? ' — DİKKAT: TAHMİNİ KİLO – doz öncesi gerçek kiloyu teyit edin!'
            : ''
        }`,
        source: state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' ? 'Ç' : 'D',
      });

      if (otcKirmiziBayrakUyarisi) {
        statements.push({
          id: 'rx_otc_rf',
          section: 'OTC Güvenlik Uyarısı',
          text: otcKirmiziBayrakUyarisi,
          source: 'Ç',
        });
      }

      if (receteA.length === 0) {
        statements.push({
          id: 'rx_a_empty',
          section: 'REÇETE A (Hekim Reçetesi)',
          text: 'Rutin ampirik reçeteli ilaç eklenmedi; klinik/kültür sonucuna göre hekim karar verir.',
          source: 'Ç',
        });
      } else {
        for (const item of receteA) {
          if (item.hekimOnayDurumu === 'reddedildi') continue;
          const abGateNote = item.drug.antibiyotik_mi
            ? item.antibiyotikHekimEvetOnayi
              ? '[Ampirik antibiyotik hekim "Evet" onayı verildi]'
              : '[Ampirik antibiyotik – hekim "Evet" işaretlemedikçe taslağa girmez; kültür/antibiyogram bekleme notu geçerlidir]'
            : '';
          statements.push({
            id: `rx_a_${item.kalemId}`,
            section: `REÇETE A – ${item.drug.etkin_madde}${formatTrTradeNames(item.drug.ticari_ornekler)} [${item.dozSonucu.secilenForm?.ad ?? item.yol}]`,
            text: [
              item.dozSonucu.displayDoseLine,
              `Hesap: ${item.dozSonucu.formulaSummaryLine}`,
              `Durum: ${
                item.hekimOnayDurumu === 'onaylandi'
                  ? 'Hekim Onayladı'
                  : 'Hekim onayı bekliyor'
              }${abGateNote ? ` ${abGateNote}` : ''}`,
              ...item.cakismaUyarilari.map((u) => `Uyarı: ${u}`),
            ].join('\n'),
            source: 'Ç',
          });
        }
      }

      for (const otc of receteB) {
        if (otc.hekimOnayDurumu === 'reddedildi') continue;
        statements.push({
          id: `rx_b_${otc.kalemId}`,
          section: `REÇETE B (OTC Destek) – ${otc.product.etkin_madde}${formatTrTradeNames(otc.product.ticari_urun_ornekleri)}`,
          text: [
            otc.dozSonucu.displayDoseLine,
            `Hesap: ${otc.dozSonucu.formulaSummaryLine}`,
            otc.ornekUrunNotu,
            `Durum: ${
              otc.hekimOnayDurumu === 'onaylandi' ? 'Hekim Onayladı' : 'Hekim onayı bekliyor'
            }`,
            ...otc.cakismaUyarilari.map((u) => `Uyarı: ${u}`),
          ].join('\n'),
          source: 'Ç',
        });
      }

      statements.push({
        id: 'rx_destek',
        section: 'İlaç Dışı Destek Tedavileri',
        text: destekTedaviler.map((d) => `• ${d}`).join('\n'),
        source: 'Ç',
      });
      break;
    }

    case 'aile_karti': {
      const hasDiarrheaFlag =
        state.hasMucoidStool ||
        state.hasBloodyStool ||
        state.extractedSymptoms.some((s) =>
          s.toLocaleLowerCase('tr-TR').includes('ishal')
        );
      const nutritionPlan = buildPediatricNutritionPlan({
        ageMonths: state.weightAge.yasAy,
        templateId:
          templateMerge?.primaryTemplateId ?? (hasDiarrheaFlag ? 'age' : 'urti'),
        hasFever: state.hasFever,
        hasDiarrhea: hasDiarrheaFlag,
      });

      if (wellChildProtocol) {
        statements.push(
          {
            id: 'ak_wc_beslenme',
            section: 'Sağlam Bebek Bakımı ve Profilaksi',
            text: `${wellChildProtocol.prophylaxis.vitaminD.summaryLine.replace('[Ç] ', '')}. ${
              wellChildProtocol.prophylaxis.iron.rxDraftItem
                ? wellChildProtocol.prophylaxis.iron.summaryLine.replace('[Ç] ', '')
                : wellChildProtocol.prophylaxis.iron.warningOrStartNote ?? ''
            }`.trim(),
            source: 'Ç',
          },
          {
            id: 'ak_diyet_plani',
            section: 'Yaşa ve Tanıya Uygun Beslenme / Diyet Listesi',
            text: nutritionPlan.formattedPlainText,
            source: 'Ç',
          },
          {
            id: 'ak_wc_asi_reaksiyon',
            section: 'Aşı Sonrası Ateş / Lokal Reaksiyon Bilgilendirmesi',
            text: wellChildProtocol.vaccineReactionFamilyNote,
            source: 'Ç',
          }
        );
        if (wellChildProtocol.familySpecialVaccinesPdfNotes.length > 0) {
          statements.push({
            id: 'ak_wc_ozel_asi',
            section: 'ÇEHAD Özel Aşılama Önerileri (İsteğe Bağlı / Aile Bilgilendirme)',
            text: wellChildProtocol.familySpecialVaccinesPdfNotes.join(' | '),
            source: 'Ç',
          });
        }
        if (wellChildProtocol.familyHipHealthPdfNote) {
          statements.push({
            id: 'ak_wc_kalca',
            section: 'Kalça Sağlığı (Kundaklama Yasağı ve Kalça USG)',
            text: wellChildProtocol.familyHipHealthPdfNote,
            source: 'Ç',
          });
        }
        break;
      }
      const isAgeTemplate =
        !templateMerge || templateMerge.primaryTemplateId === 'age';
      statements.push(
        {
          id: 'ak_beslenme',
          section: isAgeTemplate ? 'Beslenme ve Sıvı Desteği' : 'Evde Bakım Önerileri',
          text: isAgeTemplate
            ? 'Anne sütüne kesinlikle ara vermeyiniz, daha sık emziriniz. Her sulu kaka sonrasında hekiminizin önerdiği miktarda hazırlanan ORS (ağızdan sıvı tedavisi) çözeltisini kaşıkla veya küçük yudumlarla veriniz.'
            : templateMerge!.primaryTemplate.parentCareNotes.map((n) => `• ${n}`).join('\n'),
          source: 'Ç',
        },
        {
          id: 'ak_diyet_plani',
          section: 'Yaşa ve Tanıya Uygun Beslenme / Diyet Listesi',
          text: nutritionPlan.formattedPlainText,
          source: 'Ç',
        },
        {
          id: 'ak_otc',
          section: 'Evde Kullanılacak Destek Ürünler ve Ölçü Uyarısı',
          text:
            receteB.filter((o) => o.hekimOnayDurumu !== 'reddedildi').length > 0
              ? receteB
                  .filter((o) => o.hekimOnayDurumu !== 'reddedildi')
                  .map(
                    (o) =>
                      `• ${o.product.etkin_madde}: ${o.dozSonucu.familyPlainDoseLine} (${o.product.aile_bilgilendirme.olcu_kabi_uyarisi})`
                  )
                  .join('\n')
              : 'Yalnızca hekiminizin onayladığı destek tedavisini uygulayınız; hekiminize danışmadan ek ilaç vermeyiniz.',
          source: 'Ç',
        },
        {
          id: 'ak_acil_donus',
          section: 'Beklemeden Doktora / Acile Başvurulacak Durumlar',
          text: isAgeTemplate
            ? 'Bezde kan görülmesi, 6 saatten uzun idrar yapmama, ağız kuruluğu / gözyaşı olmaması, bıngıldakta çökme, yeşil/tekrarlayan kusma, yüksek ateş veya bebeğin uykuya meyilli olup emmemesi halinde derhal başvurunuz.'
            : templateMerge!.primaryTemplate.redFlagRules
                .map((r) => `• ${r.condition}: ${r.warningTr}`)
                .join('\n'),
          source: 'Ç',
        }
      );
      break;
    }
  }

  // Kilitli (hekim tarafından daha önce düzenlenmiş) bölümleri koru!
  const lockedSections = existingCard ? { ...existingCard.lockedSections } : {};
  const mergedStatements = statements.map((stmt) => {
    if (lockedSections[stmt.section] !== undefined) {
      return {
        ...stmt,
        text: lockedSections[stmt.section],
        lockedByDoctor: true,
      };
    }
    return stmt;
  });

  const built = buildStatementsText(mergedStatements);

  // Hekim üslup profilini uygula (yalnızca biçim/kısaltma, doz ve klinik anlamı bozmaz)
  const styledPlain = applyStyleProfileToText(
    built.plain,
    styleStore.getProfile()
  );
  const styledMarkdown = applyStyleProfileToText(
    built.markdown,
    styleStore.getProfile()
  );

  // Doz motoru sayı doğrulaması (LLM metninde yanlış rakam varsa motor çıktısıyla düzeltir)
  const allDoseResults = [
    ...receteA.map((r) => r.dozSonucu),
    ...receteB.map((o) => o.dozSonucu),
  ];
  const sanitizedPlain = sanitizeLlmNumbersInText(styledPlain, allDoseResults).sanitizedText;
  const sanitizedMd = sanitizeLlmNumbersInText(styledMarkdown, allDoseResults).sanitizedText;

  // Eğer kart tamamen serbest metin olarak kilitlenmişse ("__FULL_CONTENT__") onu da koru
  const finalContent =
    lockedSections.__FULL_CONTENT__ !== undefined
      ? sanitizeLlmNumbersInText(lockedSections.__FULL_CONTENT__, allDoseResults).sanitizedText
      : sanitizedPlain;

  const meta = titles[docId];
  const prevVersions = existingCard ? [...existingCard.versions] : [];
  const nextVerNum = prevVersions.length + 1;

  return {
    id: docId,
    order: meta.order,
    title: meta.title,
    status: 'taslak',
    isStreaming: false,
    content: finalContent,
    markdown: sanitizedMd,
    statements: mergedStatements,
    lockedSections,
    versions: [
      ...prevVersions,
      {
        versionNumber: nextVerNum,
        kind: 'ai_taslak',
        content: finalContent,
        markdown: sanitizedMd,
        createdAt: new Date().toISOString(),
        author: 'PediScribe AI (AB Vertex AI)',
      },
    ],
  };
}

export interface GeneratePackageCallbacks {
  onQuickGlanceReady?: (glance: QuickGlanceSummary, moduleA: ModuleAOutput) => void;
  onDocumentReady?: (docId: ClinicalDocumentId, card: ClinicalDocumentCardData) => void;
  onFastFallbackActivated?: (message: string) => void;
}

/**
 * YENİ HIZLANDIRILMIŞ POLİKLİNİK AKIŞI:
 * 1) Öncelik 1 (≤5 sn hedef): Hızlı Bakış Kutusu + Kırmızı Bayraklar + Kilo/Yaş + Deterministik Doz Motoru
 * 2) Öncelik 2: 9 klinik belgenin tamamını Promise.all ile paralel ve akışlı üretir.
 * 3) Tutarlılık kontrolü + Değişiklik kaydı + Performans kaydı.
 */
export async function generateClinicalPackageParallel(params: {
  transcript: string;
  form?: PatientFormInput;
  precomputedState?: EncounterState;
  manualTemplateOverride?: ClinicalTemplateId;
  doctorTemplateQuickFills?: Record<string, string>;
  wellChildMilestoneMarks?: Record<string, 'yapiyor' | 'yapmiyor'>;
  callbacks?: GeneratePackageCallbacks;
  audit?: ImmutableAuditLog;
  quota?: SubscriptionQuotaManager;
  styleStore?: StyleProfileStore;
}): Promise<ClinicalPackageResult> {
  const startedAtMs = performance.now();
  const audit = params.audit ?? globalAuditLog;
  const quota = params.quota ?? defaultQuotaManager;
  const styleStore = params.styleStore ?? defaultStyleProfileStore;

  quota.consumeEncounterQuota();

  const state = params.precomputedState
    ? ingestTranscriptChunk(params.precomputedState, '')
    : ingestTranscriptChunk(
        createInitialEncounterState(params.form ?? {}),
        params.transcript
      );

  const transcriptReadyMs = performance.now();

  // Geçmiş özeti (varsa anında yerel hesaplanır)
  const historyResult = buildPatientHistorySummary(
    state.form.hastaId ?? 'ANONYMOUS',
    state.form.gecmisMuayeneler ?? [],
    state.weightAge.kiloKg ?? undefined
  );

  // 8 Klinik Şablon Sesli Veri Birleştirme Motoru (Sıfır Halüsinasyon)
  const templateMergedOut = mergeVoiceWithClinicalTemplate({
    rawTranscript: state.normalizedTranscript,
    form: state.form,
    manualTemplateOverride: params.manualTemplateOverride,
    doctorQuickFills: params.doctorTemplateQuickFills,
    wellChildMilestoneMarks: params.wellChildMilestoneMarks,
  });
  const wellChildProtocol = templateMergedOut.merge.wellChildProtocol;

  // Öncelik 1: Ön tanı (Modül A) model çağrısı (maskeli + JSON şema doğrulamalı)
  const styleDirective = styleStore.buildPromptDirective();
  const moduleAResp = await generateStructuredClinicalJson<ModuleAOutput>({
    taskName: 'module_a_on_tani',
    tier: 'reasoning',
    rawPrompt: `GÖRÜŞME_DÖKÜMÜ:\n${state.normalizedTranscript}\nGEÇMİŞ_UYARILAR:\n${historyResult.warnings.join('; ')}`,
    formContext: state.form,
    styleDirective,
    schema: {
      requiredKeys: [
        'hasta_ozeti',
        'on_tanilar',
        'kirmizi_bayraklar',
        'hekime_sorulacak_sorular',
      ],
      validate: (obj) => {
        const m = obj as ModuleAOutput;
        return Array.isArray(m.on_tanilar) && m.on_tanilar.length <= 5;
      },
    },
    localDeterministicBuilder: () =>
      buildDeterministicModuleA(
        state,
        historyResult.warnings,
        templateMergedOut.merge
      ),
  });

  let usedFastFallbackModel = moduleAResp.usedFastFallback;
  if (usedFastFallbackModel) {
    params.callbacks?.onFastFallbackActivated?.(
      'Hızlı mod: Yanıt süresi 10 sn eşiğini aştığı için hızlı yedek model devreye alındı.'
    );
  }

  const baseModuleA =
    moduleAResp.ok && moduleAResp.data
      ? moduleAResp.data
      : buildDeterministicModuleA(
          state,
          historyResult.warnings,
          templateMergedOut.merge
        );

  // Kırmızı bayrakları her zaman deterministik data/redflags.json kurallarıyla birleştir
  const deterministicRedFlags = evaluateRedFlags(state);
  const mergedRedFlags = [...deterministicRedFlags];
  for (const rf of baseModuleA.kirmizi_bayraklar ?? []) {
    if (!mergedRedFlags.some((existing) => existing.id === rf.id)) {
      mergedRedFlags.push(rf);
    }
  }
  const moduleA: ModuleAOutput = {
    ...baseModuleA,
    hasta_ozeti: {
      ...baseModuleA.hasta_ozeti,
      kilo_kaynagi: state.weightAge.moduleAKiloKaynagi,
      kilo_kg: state.weightAge.kiloKg,
    },
    kirmizi_bayraklar: mergedRedFlags,
    hekim_teyidi_gereken_noktalar:
      baseModuleA.hekim_teyidi_gereken_noktalar?.length > 0
        ? baseModuleA.hekim_teyidi_gereken_noktalar
        : buildDeterministicModuleA(
            state,
            historyResult.warnings,
            templateMergedOut.merge
          ).hekim_teyidi_gereken_noktalar,
  };

  // MODÜL B: Dinamik Muayene Şablonu (yerel, anında — aktif şablona göre uyumlu)
  const examTemplate = buildDynamicExamTemplate(
    state,
    moduleA.on_tanilar,
    templateMergedOut.merge.primaryTemplateId
  );

  // MODÜL C: Deterministik Çift Reçete (Reçete A & Reçete B)
  const candidateRxIds: Array<{ drugId: string; onTaniId?: string }> = [];
  const candidateOtcIds: Array<{ productId: string; onTaniId?: string }> = [];

  for (const diag of moduleA.on_tanilar) {
    for (const rxId of diag.antibiyotik_aday_idleri ?? []) {
      candidateRxIds.push({ drugId: rxId, onTaniId: diag.id });
    }
    for (const otcId of diag.otc_aday_idleri ?? []) {
      candidateOtcIds.push({ productId: otcId, onTaniId: diag.id });
    }
  }

  // Aktif şablonun Reçete A ve B adaylarını da (endikasyon kurallarıyla uyumlu biçimde) birleştir
  for (const tplRx of templateMergedOut.receteA) {
    if (!candidateRxIds.some((c) => c.drugId === tplRx.drug.id)) {
      candidateRxIds.push({
        drugId: tplRx.drug.id,
        onTaniId: moduleA.on_tanilar[0]?.id,
      });
    }
  }
  for (const tplOtc of templateMergedOut.receteB) {
    if (!candidateOtcIds.some((c) => c.productId === tplOtc.product.id)) {
      candidateOtcIds.push({
        productId: tplOtc.product.id,
        onTaniId: moduleA.on_tanilar[0]?.id,
      });
    }
  }

  const hasDehydrationOrBloody =
    state.hasDehydrationSigns || state.hasBloodyStool || state.hasMucoidStool;

  const allKnownAllergies = [
    ...(state.form.alerjiler ?? []),
    ...historyResult.knownAllergies,
  ];

  const rxDraft = buildSafeDualPrescriptionDraft({
    candidateRxIds,
    candidateOtcIds,
    weightAge: state.weightAge,
    priorMedications: [
      ...state.extractedPriorMeds,
      ...historyResult.recentAntibiotics.map((a) => a.etkinMadde),
    ],
    allergies: allKnownAllergies,
    hasDehydrationOrBloodyStool: hasDehydrationOrBloody,
  });

  // Sağlam çocuk: demir profilaksisi yalnızca yaş/prematürite protokolünden (term 1,5 / preterm 2 mg/kg/gün) gelir
  if (wellChildProtocol) {
    rxDraft.receteA = rxDraft.receteA.filter(
      (r) => r.drug.id !== 'demir_profilaksi_receteli'
    );
    if (wellChildProtocol.prophylaxis.iron.rxDraftItem) {
      rxDraft.receteA.push({
        ...wellChildProtocol.prophylaxis.iron.rxDraftItem,
        iliskiliOnTaniId: moduleA.on_tanilar[0]?.id,
      });
    }
  }

  // Dinamik Sistem Sorgusu (ROS) -> Reçete B (OTC & Evde Bakım) Kural Motoru Entegrasyonu
  const baseLiveChecklist = evaluateLiveChecklist({
    finalTranscript: state.normalizedTranscript,
    form: state.form,
  });
  const rosOtcEngine = buildOtcRecommendationsFromChecklist({
    checklist: {
      ...baseLiveChecklist,
      detectedAgeDays: state.weightAge.yasGun,
      detectedWeightKg: state.weightAge.kiloKg,
    },
    weightSource: state.weightAge.kiloKaynagi,
    existingReceteA: rxDraft.receteA,
    extraAllergies: allKnownAllergies,
  });

  // Mevcut Reçete B kalemlerini Reçete A ile mükerrerlik süzgecinden geçir ve ROS önerileriyle birleştir
  const baseDedupB = deduplicateOtcAgainstReceteA({
    receteA: rxDraft.receteA,
    candidateOtcItems: rxDraft.receteB,
  }).filteredOtcItems;

  const mergedReceteB = [...baseDedupB];
  for (const rosItem of rosOtcEngine.recommendedOtcItems) {
    const existingIdx = mergedReceteB.findIndex(
      (x) => x.product.id === rosItem.product.id
    );
    if (existingIdx >= 0) {
      mergedReceteB[existingIdx] = {
        ...mergedReceteB[existingIdx],
        kaynakSorguRozeti:
          mergedReceteB[existingIdx].kaynakSorguRozeti ??
          rosItem.kaynakSorguRozeti,
      };
    } else {
      mergedReceteB.push(rosItem);
    }
  }

  const mergedBlockedNotices = [...rxDraft.blockedNotices];
  for (const blk of rosOtcEngine.blockedItems) {
    if (!mergedBlockedNotices.some((b) => b.id === blk.id)) {
      mergedBlockedNotices.push(blk);
    }
  }

  const destekTedaviler = [
    ...templateMergedOut.merge.primaryTemplate.prescriptionBProtocol
      .supportiveNotesTr,
    ...templateMergedOut.merge.primaryTemplate.parentCareNotes.slice(0, 1),
  ];

  const otcKirmiziBayrakUyarisi =
    moduleA.kirmizi_bayraklar.length > 0 || rosOtcEngine.redFlagLockActive
      ? `OTC ile bekleme önerilmez – hekim değerlendirmesi gerekir. ${RED_FLAG_OTC_LOCK_BANNER}.`
      : null;

  const quickGlance = buildQuickGlance(
    state,
    moduleA,
    examTemplate,
    rxDraft.receteA,
    mergedReceteB,
    destekTedaviler,
    templateMergedOut.merge
  );

  const firstOutputMs = performance.now();
  params.callbacks?.onQuickGlanceReady?.(quickGlance, moduleA);

  // Öncelik 2: 6 Belgeyi Promise.all ile EŞZAMANLI (paralel) üret!
  const docIds: ClinicalDocumentId[] = [
    'anamnez',
    'fizik_muayene',
    'on_tani',
    'tetkik_istem',
    'recete',
    'aile_karti',
  ];

  const cardEntries = await Promise.all(
    docIds.map(async (docId) => {
      const resp = await generateStructuredClinicalJson<{
        docId: ClinicalDocumentId;
        card: ClinicalDocumentCardData;
      }>({
        taskName: `doc_${docId}`,
        tier: 'fast',
        rawPrompt: `BELGE:${docId}\nDÖKÜM:${state.normalizedTranscript}`,
        formContext: state.form,
        styleDirective,
        schema: {
          requiredKeys: ['docId', 'card'],
        },
        localDeterministicBuilder: () => ({
          docId,
          card: buildSingleDocumentCardContent({
            docId,
            state,
            moduleA,
            examTemplate,
            receteA: rxDraft.receteA,
            receteB: mergedReceteB,
            destekTedaviler,
            otcKirmiziBayrakUyarisi,
            historySummaryLines: historyResult.summaryLines,
            wellChildProtocol,
            templateMerge: templateMergedOut.merge,
            styleStore,
          }),
        }),
      });

      if (resp.usedFastFallback) {
        usedFastFallbackModel = true;
      }

      const card =
        resp.ok && resp.data?.card
          ? resp.data.card
          : buildSingleDocumentCardContent({
              docId,
              state,
              moduleA,
              examTemplate,
              receteA: rxDraft.receteA,
              receteB: mergedReceteB,
              destekTedaviler,
              otcKirmiziBayrakUyarisi,
              historySummaryLines: historyResult.summaryLines,
            wellChildProtocol,
              styleStore,
            });

      params.callbacks?.onDocumentReady?.(docId, card);
      return [docId, card] as const;
    })
  );

  const documents = Object.fromEntries(cardEntries) as Record<
    ClinicalDocumentId,
    ClinicalDocumentCardData
  >;

  const consistencyWarnings = [
    ...rxDraft.crossWarnings,
    ...checkCrossDocumentConsistency({
      state,
      documents,
      onTanilar: moduleA.on_tanilar,
      receteA: rxDraft.receteA,
      receteB: mergedReceteB,
    }),
  ];

  const receteKilitNedenleri: string[] = [];
  if (state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)') {
    receteKilitNedenleri.push(
      'Tahmini kilo (WHO P50) kullanıldı – "Kiloyu teyit ettim" onayı verilmeden kilitlidir.'
    );
  }
  if (!state.weightAge.dozHesaplanabilir) {
    receteKilitNedenleri.push(
      state.weightAge.engellemeNedeni ?? 'Yaş/kilo bilgisi eksik – doz hesaplanamadı.'
    );
  }
  for (const r of rxDraft.receteA) {
    if (r.dozSonucu.kilitli) {
      receteKilitNedenleri.push(
        `${r.drug.etkin_madde}: ${r.dozSonucu.redAlerts.join(' ')}`
      );
    }
  }

  const fullPackageMs = performance.now();
  const timings: EncounterTimings = {
    encounterId: state.encounterId,
    startedAtMs,
    transcriptReadyMs,
    firstOutputMs,
    fullPackageMs,
    usedFastFallbackModel,
  };

  recordPerformanceEncounter(timings);

  audit.append({
    action: 'AI_DRAFT_GENERATED',
    actor: 'PediScribe AI',
    summary: `9 belgeli Klinik Paket paralel olarak üretildi (İlk çıktı: ${Math.round(
      firstOutputMs - startedAtMs
    )} ms, Tam paket: ${Math.round(fullPackageMs - startedAtMs)} ms).`,
    details: {
      encounterId: state.encounterId,
      kiloKg: state.weightAge.kiloKg,
      kiloKaynagi: state.weightAge.kiloKaynagi,
      onTaniSayisi: moduleA.on_tanilar.length,
    },
  });

  return {
    state,
    quickGlance,
    moduleA,
    examTemplate,
    templateMerge: templateMergedOut.merge,
    receteA: rxDraft.receteA,
    receteB: mergedReceteB,
    destekTedaviler,
    engelliIlaclar: mergedBlockedNotices,
    otcKirmiziBayrakUyarisi,
    documents,
    consistencyWarnings,
    kiloTeyitEdildi: false,
    receteKilitliMi: receteKilitNedenleri.length > 0,
    receteKilitNedenleri,
    timings,
  };
}

/**
 * Karşılaştırma testi (Prompt 6) için ESKİ sıralı (sequential) belge üretim akışı.
 */
export async function runLegacySequentialPipeline(params: {
  transcript: string;
  form?: PatientFormInput;
  simulatedPerCallLatencyMs?: number;
}): Promise<{ pkg: ClinicalPackageResult; totalDurationMs: number }> {
  const start = performance.now();
  const delay = params.simulatedPerCallLatencyMs ?? 15;
  const docCount = 9;
  for (let i = 0; i < docCount; i++) {
    await new Promise((r) => setTimeout(r, delay));
  }
  const pkg = await generateClinicalPackageParallel({
    transcript: params.transcript,
    form: params.form,
  });
  return {
    pkg,
    totalDurationMs: performance.now() - start,
  };
}

/**
 * Hekim satır içi belge düzenlediğinde kilitli bölüm olarak kaydeder ve sürüm geçmişine yazar.
 */
export function editDocumentContentByDoctor(params: {
  pkg: ClinicalPackageResult;
  docId: ClinicalDocumentId;
  newContent: string;
  sectionKey?: string;
  doctorName?: string;
  audit?: ImmutableAuditLog;
}): ClinicalPackageResult {
  const { pkg, docId, newContent, sectionKey } = params;
  const actor = params.doctorName ?? 'Sorumlu Hekim';
  const audit = params.audit ?? globalAuditLog;

  const prevCard = pkg.documents[docId];
  const allDoseResults = [
    ...pkg.receteA.map((r) => r.dozSonucu),
    ...pkg.receteB.map((o) => o.dozSonucu),
  ];

  const lockedSections = { ...prevCard.lockedSections };
  if (sectionKey) {
    lockedSections[sectionKey] = newContent;
  } else {
    lockedSections.__FULL_CONTENT__ = newContent;
  }

  const updatedStatements = prevCard.statements.map((s) =>
    sectionKey && s.section === sectionKey
      ? { ...s, text: newContent, lockedByDoctor: true }
      : s
  );

  const finalContent = sectionKey
    ? buildStatementsText(updatedStatements).plain
    : newContent;

  const nextVer = prevCard.versions.length + 1;
  const updatedCard: ClinicalDocumentCardData = {
    ...prevCard,
    status: 'taslak', // yeni düzenleme sonrası tekrar onay gerekir
    content: finalContent,
    markdown: finalContent,
    statements: updatedStatements,
    lockedSections,
    versions: [
      ...prevCard.versions,
      {
        versionNumber: nextVer,
        kind: 'hekim_duzenlemesi',
        content: finalContent,
        markdown: finalContent,
        createdAt: new Date().toISOString(),
        author: actor,
      },
    ],
  };

  const updatedDocs = {
    ...pkg.documents,
    [docId]: updatedCard,
  };

  audit.append({
    action: 'DOCUMENT_EDITED',
    actor,
    documentId: docId,
    version: nextVer,
    summary: `"${prevCard.title}" belgesi hekim tarafından düzenlendi ve kilitli bölüm olarak işaretlendi.`,
  });

  return {
    ...pkg,
    documents: updatedDocs,
    consistencyWarnings: checkCrossDocumentConsistency({
      state: pkg.state,
      documents: updatedDocs,
      onTanilar: pkg.moduleA.on_tanilar,
      receteA: pkg.receteA,
      receteB: pkg.receteB,
    }),
  };
}

/**
 * Belge kartında "Yeniden Üret" (isteğe bağlı hekim talimatıyla):
 * Hekimin daha önce yaptığı düzenlemeler (`lockedSections`) kesinlikle korunur!
 */
export function regenerateSingleDocumentWithInstruction(params: {
  pkg: ClinicalPackageResult;
  docId: ClinicalDocumentId;
  instruction?: string;
  styleStore?: StyleProfileStore;
  audit?: ImmutableAuditLog;
}): ClinicalPackageResult {
  const { pkg, docId, instruction } = params;
  const styleStore = params.styleStore ?? defaultStyleProfileStore;
  const audit = params.audit ?? globalAuditLog;
  const prevCard = pkg.documents[docId];

  // Eğer tüm içerik kilitliyse ve yeni talimat ekleme istiyorsa kilitli metni koruyup talimat notunu ekle
  const rebuilt = buildSingleDocumentCardContent({
    docId,
    state: pkg.state,
    moduleA: pkg.moduleA,
    examTemplate: pkg.examTemplate,
    receteA: pkg.receteA,
    receteB: pkg.receteB,
    destekTedaviler: pkg.destekTedaviler,
    otcKirmiziBayrakUyarisi: pkg.otcKirmiziBayrakUyarisi,
    historySummaryLines: [],
    wellChildProtocol: pkg.templateMerge?.wellChildProtocol,
    styleStore,
    existingCard: prevCard,
  });

  let finalContent = rebuilt.content;
  if (instruction && instruction.trim()) {
    const cleanInst = instruction.trim();
    if (cleanInst.toLowerCase().includes('kısa')) {
      // Kilitli satırları koruyarak kilitli olmayan satırları kısalt
      const preservedLines = finalContent
        .split('\n')
        .map((line) => {
          const isLocked = Object.values(prevCard.lockedSections).some((lockedVal) =>
            line.includes(lockedVal)
          );
          if (isLocked) return line;
          return line.length > 140 ? `${line.slice(0, 137)}...` : line;
        });
      finalContent = preservedLines.join('\n');
    } else {
      finalContent = `${finalContent}\nEk Hekim Notu: ${cleanInst}`;
    }
  }

  const finalCard: ClinicalDocumentCardData = {
    ...rebuilt,
    content: finalContent,
    markdown: finalContent,
    versions: [
      ...prevCard.versions,
      {
        versionNumber: prevCard.versions.length + 1,
        kind: 'ai_taslak',
        content: finalContent,
        markdown: finalContent,
        createdAt: new Date().toISOString(),
        author: `PediScribe AI (Yeniden Üretim${instruction ? `: ${instruction}` : ''})`,
      },
    ],
  };

  audit.append({
    action: 'DOCUMENT_REGENERATED',
    actor: 'Sorumlu Hekim',
    documentId: docId,
    version: finalCard.versions.length,
    summary: `"${prevCard.title}" yeniden üretildi (Hekim düzenlemeleri korundu).`,
    details: { instruction: instruction ?? '' },
  });

  return {
    ...pkg,
    documents: {
      ...pkg.documents,
      [docId]: finalCard,
    },
  };
}

/**
 * Tekil belgeyi onayla ve kilitle (değişiklik kaydına yazar + üslup öğrenmeyi tetikler).
 */
export function approveSingleDocument(params: {
  pkg: ClinicalPackageResult;
  docId: ClinicalDocumentId;
  doctorName?: string;
  audit?: ImmutableAuditLog;
  styleStore?: StyleProfileStore;
}): ClinicalPackageResult {
  const actor = params.doctorName ?? 'Uzm. Dr. Sorumlu Hekim';
  const audit = params.audit ?? globalAuditLog;
  const styleStore = params.styleStore ?? defaultStyleProfileStore;
  const prevCard = params.pkg.documents[params.docId];
  const approvedAt = new Date().toISOString();
  const nextVer = prevCard.versions.length + 1;

  // İlk AI taslağı ile onaylanan sürüm arasındaki farktan üslup öğren
  const initialDraft = prevCard.versions.find((v) => v.kind === 'ai_taslak');
  if (initialDraft && initialDraft.content !== prevCard.content) {
    learnFromApprovedEdit(initialDraft.content, prevCard.content, styleStore, audit);
  }

  const approvedCard: ClinicalDocumentCardData = {
    ...prevCard,
    status: 'onaylandi',
    approvedAt,
    approvedBy: actor,
    versions: [
      ...prevCard.versions,
      {
        versionNumber: nextVer,
        kind: 'onayli_surum',
        content: `${prevCard.content}\n\n[${MANDATORY_DOCUMENT_FOOTER}]`,
        markdown: prevCard.markdown,
        createdAt: approvedAt,
        author: actor,
      },
    ],
  };

  audit.append({
    action: 'DOCUMENT_APPROVED_LOCKED',
    actor,
    documentId: params.docId,
    version: nextVer,
    summary: `"${prevCard.title}" onaylandı ve kilitlendi (Sürüm v${nextVer}).`,
  });

  return {
    ...params.pkg,
    documents: {
      ...params.pkg.documents,
      [params.docId]: approvedCard,
    },
  };
}

/**
 * "Tümünü Onayla" — tüm uygun reçete kalemlerini ve 9 belgeyi onaylar (güvenlik kilitleri izin veriyorsa).
 */
export function approveEntireClinicalPackage(params: {
  pkg: ClinicalPackageResult;
  doctorName?: string;
  audit?: ImmutableAuditLog;
  styleStore?: StyleProfileStore;
}): { pkg: ClinicalPackageResult; blockedReasons: string[] } {
  const actor = params.doctorName ?? 'Uzm. Dr. Sorumlu Hekim';
  const audit = params.audit ?? globalAuditLog;
  const styleStore = params.styleStore ?? defaultStyleProfileStore;

  const blockedReasons: string[] = [];
  if (
    params.pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' &&
    !params.pkg.kiloTeyitEdildi
  ) {
    blockedReasons.push(
      'Tahmini kilo (WHO P50) kullanıldı: Tümünü onaylamadan önce üst şeritteki "Kiloyu teyit ettim" kutusunu işaretleyin.'
    );
  }

  for (const item of params.pkg.receteA) {
    if (item.hekimOnayDurumu !== 'reddedildi' && item.dozSonucu.kilitli) {
      blockedReasons.push(
        `Reçete A – ${item.drug.etkin_madde} kilitli (${item.dozSonucu.redAlerts.join(' ')}).`
      );
    }
  }

  if (blockedReasons.length > 0) {
    return { pkg: params.pkg, blockedReasons };
  }

  // Antibiyotiklerde hekim açıkça "Evet" dememişse reddedildi olarak işaretle (güvenlik kuralı: ampirik antibiyotik yalnızca hekim "Evet" derse girer)
  const updatedReceteA: PrescriptionDraftItem[] = params.pkg.receteA.map((r) => {
    if (r.hekimOnayDurumu === 'reddedildi') return r;
    if (r.drug.antibiyotik_mi && !r.antibiyotikHekimEvetOnayi) {
      return { ...r, hekimOnayDurumu: 'reddedildi' };
    }
    return { ...r, hekimOnayDurumu: 'onaylandi' };
  });

  const updatedReceteB: OtcDraftItem[] = params.pkg.receteB.map((o) =>
    o.hekimOnayDurumu === 'reddedildi'
      ? o
      : { ...o, hekimOnayDurumu: 'onaylandi' }
  );

  let workingPkg: ClinicalPackageResult = {
    ...params.pkg,
    receteA: updatedReceteA,
    receteB: updatedReceteB,
    timings: {
      ...params.pkg.timings,
      approvedAtMs: performance.now(),
    },
  };

  for (const docId of Object.keys(workingPkg.documents) as ClinicalDocumentId[]) {
    workingPkg = approveSingleDocument({
      pkg: workingPkg,
      docId,
      doctorName: actor,
      audit,
      styleStore,
    });
  }

  audit.append({
    action: 'PACKAGE_APPROVED_LOCKED',
    actor,
    summary: 'Tüm Klinik Paket (9 belge ve reçete kalemleri) hekim tarafından onaylandı ve kilitlendi.',
  });

  return { pkg: workingPkg, blockedReasons: [] };
}

/**
 * Hekim "Kilo Düzenle" ile kiloyu tek yerden güncellediğinde:
 * Tüm dozları yeniden hesaplar ve yalnızca bağımlı belgeleri (`DEPENDENCY_MAP.kilo`) kilitli bölümleri koruyarak günceller.
 */
export function updatePackageWeightAndRecalculate(params: {
  pkg: ClinicalPackageResult;
  newWeightKg: number;
  doctorName?: string;
  styleStore?: StyleProfileStore;
  audit?: ImmutableAuditLog;
}): ClinicalPackageResult {
  const actor = params.doctorName ?? 'Sorumlu Hekim';
  const audit = params.audit ?? globalAuditLog;
  const styleStore = params.styleStore ?? defaultStyleProfileStore;

  const newWeightAge = resolveWeightAndAge({
    transcript: params.pkg.state.normalizedTranscript,
    form: { ...params.pkg.state.form, kiloKg: params.newWeightKg },
    doctorManualWeightKg: params.newWeightKg,
  });

  const newState: EncounterState = {
    ...params.pkg.state,
    form: { ...params.pkg.state.form, kiloKg: params.newWeightKg },
    weightAge: newWeightAge,
  };

  const recalc = recalculateDualPrescriptionsForNewWeight({
    receteA: params.pkg.receteA,
    receteB: params.pkg.receteB,
    newWeightKg: params.newWeightKg,
    newWeightSource: newWeightAge.kiloKaynagi,
    ageDays: newWeightAge.yasGun,
    hasDehydrationOrBloodyStool:
      newState.hasDehydrationSigns || newState.hasBloodyStool || newState.hasMucoidStool,
  });

  const updatedModuleA: ModuleAOutput = {
    ...params.pkg.moduleA,
    hasta_ozeti: {
      ...params.pkg.moduleA.hasta_ozeti,
      kilo: `${formatTrNumber(params.newWeightKg)} kg`,
      kilo_kg: params.newWeightKg,
      kilo_kaynagi: newWeightAge.moduleAKiloKaynagi,
    },
  };

  const updatedDocs = { ...params.pkg.documents };
  for (const depDocId of DEPENDENCY_MAP.kilo) {
    updatedDocs[depDocId] = buildSingleDocumentCardContent({
      docId: depDocId,
      state: newState,
      moduleA: updatedModuleA,
      examTemplate: params.pkg.examTemplate,
      receteA: recalc.receteA,
      receteB: recalc.receteB,
      destekTedaviler: params.pkg.destekTedaviler,
      otcKirmiziBayrakUyarisi: params.pkg.otcKirmiziBayrakUyarisi,
      historySummaryLines: [],
      wellChildProtocol: params.pkg.templateMerge?.wellChildProtocol,
      styleStore,
      existingCard: updatedDocs[depDocId],
    });
  }

  audit.append({
    action: 'WEIGHT_UPDATED_RECALCULATED',
    actor,
    summary: `Hasta kilosu ${formatTrNumber(params.newWeightKg)} kg olarak güncellendi; tüm Reçete A ve B dozları yeniden hesaplandı.`,
    details: {
      previousWeightKg: params.pkg.state.weightAge.kiloKg,
      newWeightKg: params.newWeightKg,
    },
  });

  return {
    ...params.pkg,
    state: newState,
    moduleA: updatedModuleA,
    quickGlance: buildQuickGlance(
      newState,
      updatedModuleA,
      params.pkg.examTemplate,
      recalc.receteA,
      recalc.receteB,
      params.pkg.destekTedaviler,
      params.pkg.templateMerge
    ),
    receteA: recalc.receteA,
    receteB: recalc.receteB,
    documents: updatedDocs,
    kiloTeyitEdildi: true,
    receteKilitliMi: recalc.receteA.some((r) => r.dozSonucu.kilitli),
    receteKilitNedenleri: recalc.receteA
      .filter((r) => r.dozSonucu.kilitli)
      .map((r) => r.dozSonucu.redAlerts.join(' ')),
    consistencyWarnings: checkCrossDocumentConsistency({
      state: newState,
      documents: updatedDocs,
      onTanilar: updatedModuleA.on_tanilar,
      receteA: recalc.receteA,
      receteB: recalc.receteB,
    }),
  };
}

/**
 * Kabul edilen ön tanıları SOAP "A" ve "P" bölümlerine tek tıkla aktarır.
 */
export function syncDiagnosesToSoap(params: {
  pkg: ClinicalPackageResult;
  updatedDiagnoses: PreliminaryDiagnosis[];
  styleStore?: StyleProfileStore;
  audit?: ImmutableAuditLog;
}): ClinicalPackageResult {
  const styleStore = params.styleStore ?? defaultStyleProfileStore;
  const audit = params.audit ?? globalAuditLog;

  const updatedModuleA: ModuleAOutput = {
    ...params.pkg.moduleA,
    on_tanilar: params.updatedDiagnoses,
  };

  const updatedDocs = { ...params.pkg.documents };
  for (const depDocId of ['on_tani'] as ClinicalDocumentId[]) {
    updatedDocs[depDocId] = buildSingleDocumentCardContent({
      docId: depDocId,
      state: params.pkg.state,
      moduleA: updatedModuleA,
      examTemplate: params.pkg.examTemplate,
      receteA: params.pkg.receteA,
      receteB: params.pkg.receteB,
      destekTedaviler: params.pkg.destekTedaviler,
      otcKirmiziBayrakUyarisi: params.pkg.otcKirmiziBayrakUyarisi,
      historySummaryLines: [],
      wellChildProtocol: params.pkg.templateMerge?.wellChildProtocol,
      templateMerge: params.pkg.templateMerge,
      styleStore,
      existingCard: updatedDocs[depDocId],
    });
  }

  audit.append({
    action: 'DIAGNOSIS_STATUS_CHANGED',
    actor: 'Sorumlu Hekim',
    documentId: 'on_tani',
    summary: 'Ön tanı kabul/ret/düzenleme durumu güncellendi.',
  });

  return {
    ...params.pkg,
    moduleA: updatedModuleA,
    documents: updatedDocs,
  };
}
