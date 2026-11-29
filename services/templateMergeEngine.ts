import templatesJson from '../data/clinicalTemplates.json';
import {
  assertZeroPiiLeak,
  maskPii,
  normalizeClinicalTranscript,
} from '../shared/piiMasker';
import {
  BlockedDrugNotice,
  ClinicalTemplateDefinition,
  ClinicalTemplateId,
  MergedTemplateField,
  OtcDraftItem,
  PatientFormInput,
  PrescriptionDraftItem,
  TemplateClinicalScore,
  TemplateMergeResult,
  WeightAgeResolution,
} from '../shared/types';
import { evaluateLiveChecklist } from '../src/services/liveChecklistTracker';
import { buildSafeDualPrescriptionDraft, formatTrNumber } from '../utils/doseEngine';
import { buildOtcRecommendationsFromChecklist } from '../utils/otcRecommendationEngine';
import { resolveWeightAndAge } from '../utils/weightAgeResolver';
import { computeGrowthEvaluation } from './growthCurveService';
import { buildPatientHistorySummary } from './patientHistoryService';
import { evaluateVaccinesAndMilestones } from './vaccineMilestoneService';
import { buildWellChildProtocol } from './wellChildProtocolService';
import { IRON_PROPHYLAXIS_DRUG_ID, VITAMIN_D_OTC_ID } from '../utils/doseEngine';

export const TEMPLATE_UNFILLED_PLACEHOLDER = '[Ş] Belirtilmedi – Hekim doldurur';

export const CLINICAL_TEMPLATES: readonly ClinicalTemplateDefinition[] =
  Object.freeze(
    templatesJson.sablonlar as unknown as ClinicalTemplateDefinition[]
  );

export function getClinicalTemplateById(
  id: ClinicalTemplateId
): ClinicalTemplateDefinition {
  const found = CLINICAL_TEMPLATES.find((t) => t.id === id);
  if (!found) {
    throw new Error(`Bilinmeyen klinik şablon kimliği: ${id}`);
  }
  return found;
}

/**
 * Maskelenmiş dikte metninden 8 klinik şablonun uygunluk puanlarını hesaplar.
 */
export function scoreClinicalTemplates(
  maskedTranscript: string,
  ageMonths: number | null
): Record<ClinicalTemplateId, number> {
  const lower = maskedTranscript.toLocaleLowerCase('tr-TR');
  const scores: Record<ClinicalTemplateId, number> = {
    urti: 0,
    age: 0,
    bronchiolitis: 0,
    aom: 0,
    exanthem: 0,
    urticaria: 0,
    conjunctivitis: 0,
    well_child: 0,
    tonsillopharyngitis: 0,
    uti: 0,
    croup: 0,
  };

  for (const tpl of CLINICAL_TEMPLATES) {
    for (const kw of tpl.triggerKeywords) {
      if (lower.includes(kw.toLocaleLowerCase('tr-TR'))) {
        scores[tpl.id] += 2;
      }
    }
  }

  // Bağlamsal pediatrik ağırlıklandırma
  if (
    lower.includes('sağlam bebek') ||
    lower.includes('sağlam çocuk') ||
    lower.includes('rutin kontrol') ||
    lower.includes('rutin izlem') ||
    lower.includes('aylık kontrol')
  ) {
    scores.well_child += 8;
  }

  if (
    lower.includes('ürtiker') ||
    lower.includes('kurdeşen') ||
    (lower.includes('kaşıntılı') &&
      (lower.includes('kabarıklık') || lower.includes('plak')))
  ) {
    scores.urticaria += 7;
  }

  if (
    lower.includes('bronşiolit') ||
    ((ageMonths === null || ageMonths < 24) &&
      (lower.includes('hışıltı') ||
        lower.includes('wheezing') ||
        lower.includes('retraksiyon') ||
        lower.includes('çekilme')))
  ) {
    scores.bronchiolitis += 6;
  }

  if (
    lower.includes('ishal') ||
    lower.includes('sulu dışkı') ||
    lower.includes('sulu kaka')
  ) {
    scores.age += 6;
  }

  if (
    lower.includes('otit') ||
    lower.includes('kulak ağrısı') ||
    lower.includes('otore')
  ) {
    scores.aom += 5;
  }

  if (
    lower.includes('konjonktivit') ||
    lower.includes('çapak') ||
    lower.includes('göz akıntısı')
  ) {
    scores.conjunctivitis += 6;
  }

  if (
    (lower.includes('döküntü') || lower.includes('makülopapüler')) &&
    scores.urticaria < 5
  ) {
    scores.exanthem += 5;
  }

  if (
    lower.includes('tonsillit') ||
    lower.includes('tonsillofarenjit') ||
    lower.includes('kriptik') ||
    (lower.includes('bademcik') && (lower.includes('eksüda') || lower.includes('şiş') || lower.includes('boğaz ağrısı')))
  ) {
    scores.tonsillopharyngitis += 7;
  }

  if (
    lower.includes('idrar yolu') ||
    lower.includes('idrar yaparken yanma') ||
    lower.includes('dizüri') ||
    lower.includes('piyelonefrit') ||
    lower.includes('sistit') ||
    lower.includes('kötü kokulu idrar')
  ) {
    scores.uti += 8;
  }

  if (
    lower.includes('krup') ||
    lower.includes('havlar tarzda') ||
    lower.includes('havlayan öksürük') ||
    lower.includes('stridor') ||
    lower.includes('laringotrakeobronşit')
  ) {
    scores.croup += 8;
  }

  // Hiçbir semptom eşleşmediyse varsayılan olarak ÜSYE (veya bebek kontrolü bağlamı)
  const maxVal = Math.max(...Object.values(scores));
  if (maxVal === 0) {
    scores.urti = 1;
  }

  return scores;
}

/**
 * Dikte metnini cümle/ifade bazında tarayarak yalnızca AÇIKÇA söylenmiş muayene bulgusunu yakalar.
 * Diktede geçmeyen hiçbir alanı uydurmaz!
 */
function findDictatedFieldMatch(
  sentences: string[],
  matchKeywords: string[]
): string | null {
  for (const sentence of sentences) {
    const sLower = sentence.toLocaleLowerCase('tr-TR');
    for (const kw of matchKeywords) {
      if (sLower.includes(kw.toLocaleLowerCase('tr-TR'))) {
        // Not: "otit nedeniyle seftriakson" bir öykü cümlesidir, güncel otoskopi/kulak muayene bulgusu değildir!
        if (
          (kw.includes('otit') || kw.includes('kulak')) &&
          /(nedeniyle|öyküsü|için\s+\d+\s*gündür)/i.test(sentence) &&
          !/(otoskopi|timpan|zar|hiperemi|bombe|akıntı|otore|doğal)/i.test(sentence)
        ) {
          continue;
        }
        return sentence.trim();
      }
    }
  }
  return null;
}

function computeTemplateClinicalScore(params: {
  templateId: ClinicalTemplateId;
  maskedLower: string;
  weightAge: WeightAgeResolution;
  growthPercentileBand: string;
}): TemplateClinicalScore {
  const { templateId, maskedLower, weightAge, growthPercentileBand } = params;

  if (templateId === 'age') {
    // Klinik Dehidratasyon Ölçeği (CDS: 0–8 puan) [Ç]
    let cdsPoints = 0;
    const notes: string[] = [];
    if (/(letarji|uykuya meyilli)/i.test(maskedLower)) {
      cdsPoints += 2;
      notes.push('Genel görünüm: letarjik (+2)');
    } else if (/(huzursuz)/i.test(maskedLower)) {
      cdsPoints += 1;
      notes.push('Genel görünüm: huzursuz (+1)');
    }
    if (/(belirgin çökük göz|çok çökük)/i.test(maskedLower)) {
      cdsPoints += 2;
      notes.push('Göz küreleri belirgin çökük (+2)');
    } else if (/(hafif çökük|fontanel çökük)/i.test(maskedLower)) {
      cdsPoints += 1;
      notes.push('Hafif çöküklük (+1)');
    }
    if (/(çok kuru mukoza|çatlak dil)/i.test(maskedLower)) {
      cdsPoints += 2;
      notes.push('Mukoza çok kuru (+2)');
    } else if (/(ağız kuruluğu|mukoza kuru)/i.test(maskedLower)) {
      cdsPoints += 1;
      notes.push('Mukoza kuru (+1)');
    }
    if (/(gözyaşı yok)/i.test(maskedLower)) {
      cdsPoints += 2;
      notes.push('Gözyaşı yok (+2)');
    } else if (/(gözyaşı azalmış)/i.test(maskedLower)) {
      cdsPoints += 1;
      notes.push('Gözyaşı azalmış (+1)');
    }

    const level =
      cdsPoints === 0
        ? '0 puan (Klinik dehidratasyon bulgusu tariflenmedi – hekim muayeneyle doğrular)'
        : cdsPoints <= 4
        ? `${cdsPoints}/8 puan (Hafif–Orta Dehidratasyon olasılığı)`
        : `${cdsPoints}/8 puan (Orta–Ağır Dehidratasyon riski!)`;

  
  return {
      name: 'WHO / Klinik Dehidratasyon Ölçeği (CDS)',
      valueText: level,
      tag: '[Ç]',
      details:
        notes.length > 0
          ? notes.join(', ')
          : 'Diktede dehidratasyon bulgusu belirtilmedi; muayene ile teyit edilir.',
    };
  }

  if (templateId === 'bronchiolitis') {
    let talScore = 0;
    if (/(suprasternal|inleme|burun kanadı)/i.test(maskedLower)) talScore += 3;
    else if (/(retraksiyon|çekilme)/i.test(maskedLower)) talScore += 2;
    if (/(takipne|hızlı nefes)/i.test(maskedLower)) talScore += 2;
    if (/(wheezing|hışıltı)/i.test(maskedLower)) talScore += 1;

    const severity =
      talScore <= 2
        ? 'Hafif Solunum Sıkıntısı Düzeyi'
        : talScore <= 5
        ? 'Orta Solunum Sıkıntısı Düzeyi (Yakın gözlem önerilir)'
        : 'Ağır Solunum Sıkıntısı Düzeyi (Acil O2/yatış değerlendirmesi!)';

  
  return {
      name: 'Modifiye Tal / Wang Bronşiolit Solunum Düzeyi',
      valueText: `${severity} (Tahmini puan: ${talScore})`,
      tag: '[Ç]',
      details: 'SpO2, dakika solunum sayısı ve retraksiyon derecesi hekim muayenesiyle kesinleştirilir.',
    };
  }

  if (templateId === 'well_child') {
  
  return {
      name: 'WHO Büyüme & CDC/SB Gelişim Özeti',
      valueText: `Yaş: ${weightAge.yasEtiketi} | Tartı Persentil Kanalı: ${growthPercentileBand}`,
      tag: '[Ç]',
      details: 'Sağlam çocuk izleminde antropometri, aşı ve gelişim basamakları birlikte değerlendirildi.',
    };
  }

  if (templateId === 'urticaria') {
    const hasAngioOrAnaph =
      /(nefes darlığı|stridor|ses kısıklığı|baygınlık)/i.test(maskedLower) ||
      (/(dudakta şişlik|dilde şişlik|anjiyoödem)/i.test(maskedLower) &&
        !/(dudakta şişlik yok|şişlik yok|ödem yok)/i.test(maskedLower));
  
  return {
      name: 'Anaflaksi / Anjiyoödem Güvenlik Taraması',
      valueText: hasAngioOrAnaph
        ? 'YÜKSEK RİSK – Sistemik/anjiyoödem bulgusu açısından acil değerlendirme!'
        : 'Sistemik anaflaksi/anjiyoödem bulgusu tariflenmedi (İzole akut ürtiker ile uyumlu)',
      tag: '[Ç]',
      details: 'Hava yolu ve dolaşım muayenesi hekimce teyit edilmelidir.',
    };
  }


  if (templateId === 'tonsillopharyngitis') {
    let mcIsaac = 0;
    if (/(ateş|38|39|40)/i.test(maskedLower) && !/ateş(?:i)?\s*yok/i.test(maskedLower)) mcIsaac += 1;
    if (!/öksür/i.test(maskedLower)) mcIsaac += 1;
    if (/(eksüda|kript|bademcik)/i.test(maskedLower)) mcIsaac += 1;
    if (/(lap|lenfadenopati|boyun beze)/i.test(maskedLower)) mcIsaac += 1;
    if (weightAge.yasAy !== null && weightAge.yasAy >= 36 && weightAge.yasAy <= 180) mcIsaac += 1;
    return {
      name: 'Modifiye Centor / McIsaac Skoru',
      valueText: `${mcIsaac}/5 puan (${
        mcIsaac >= 3
          ? 'GAS olasılığı orta-yüksek – Hızlı Strep A / boğaz kültürü önerilir'
          : 'Viral olasılık ön planda – klinik izlem'
      })`,
      tag: '[Ç]',
      details: 'Tonsil eksüdası ve ön servikal LAP hekim muayenesi ile teyit edilmelidir.',
    };
  }

  if (templateId === 'uti') {
    const upperRisk =
      /(ateş|38|39|kvah|yan ağrısı|kusma)/i.test(maskedLower) &&
      !/ateş(?:i)?\s*yok/i.test(maskedLower);
    return {
      name: 'İYE Lokalizasyon / Piyelonefrit Risk Taraması',
      valueText: upperRisk
        ? 'Ateşli / Üst İYE (Piyelonefrit) riski mevcut – antibiyotik öncesi steril idrar kültürü şart!'
        : 'Alt İYE (Sistit) lehine – TİT ve kültür ile doğrulanır',
      tag: '[Ç]',
      details: 'KVAH, suprapubik hassasiyet ve hidrasyon muayene ile kesinleştirilir.',
    };
  }

  if (templateId === 'croup') {
    let westley = 0;
    if (/istirahatte\s+stridor/i.test(maskedLower)) westley += 2;
    else if (/stridor/i.test(maskedLower)) westley += 1;
    if (/(çekilme|retraksiyon)/i.test(maskedLower)) westley += 2;
    if (/(siyanoz|morarma)/i.test(maskedLower)) westley += 4;
    return {
      name: 'Westley Krup Şiddet Skoru (Ön Değerlendirme)',
      valueText: `${westley} puan (${
        westley <= 2
          ? 'Hafif Krup'
          : westley <= 5
          ? 'Orta Krup – sistemik steroid + gözlem'
          : 'Ağır Krup – ACİL hava yolu + adrenalin/steroid!'
      })`,
      tag: '[Ç]',
      details: 'İstirahat stridoru, çekilme ve SpO2 hekim muayenesi ile kesinleştirilir.',
    };
  }
  return {
    name: 'Klinik Şiddet ve Kırmızı Bayrak Ön Değerlendirmesi',
    valueText: 'Standart poliklinik değerlendirmesi – muayene bulgularıyla kesinleştirilir',
    tag: '[Ç]',
    details: 'Dikte edilen yakınmalara göre hesaplandı.',
  };
}

export interface MergeTemplateInput {
  rawTranscript: string;
  form?: PatientFormInput;
  manualTemplateOverride?: ClinicalTemplateId;
  doctorQuickFills?: Record<string, string>;
  wellChildMilestoneMarks?: Record<string, 'yapiyor' | 'yapmiyor'>;
}

export interface MergeTemplateFullOutput {
  merge: TemplateMergeResult;
  weightAge: WeightAgeResolution;
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  blockedItems: BlockedDrugNotice[];
}

/**
 * Sesli Veri – Şablon Birleştirme Motoru (`services/templateMergeEngine.ts`):
 * 1) Otomatik şablon seçimi (+ ikincil şablon) ve manuel geçersiz kılma
 * 2) Sıfır halüsinasyon: diktede geçenler `[D]`, geçmeyen muayene alanları `[Ş] Belirtilmedi – Hekim doldurur`
 * 3) Klinik skor `[Ç]` + `doseEngine.ts` & `otcRecommendationEngine.ts` + aşı/gelişim entegrasyonu
 */
export function mergeVoiceWithClinicalTemplate(
  input: MergeTemplateInput
): MergeTemplateFullOutput {
  const { normalizedText } = normalizeClinicalTranscript(input.rawTranscript);
  const { maskedText } = maskPii(normalizedText, input.form);

  // Sıfır PII sızıntı kontrolü
  const leakCheck = assertZeroPiiLeak(maskedText, [
    input.form?.adSoyad,
    input.form?.tcKimlikNo,
    input.form?.telefon,
    input.form?.eposta,
    input.form?.adres,
    input.form?.veliAdSoyad,
  ]);
  if (!leakCheck.safe) {
    throw new Error(
      `PII Güvenlik Duvarı: Şablon birleştirme öncesi maskelenmemiş kişisel veri tespit edildi (${leakCheck.leaked.join(
        ', '
      )}).`
    );
  }

  const weightAge = resolveWeightAndAge({
    transcript: maskedText,
    form: input.form,
  });

  const checklist = evaluateLiveChecklist({
    finalTranscript: maskedText,
    form: input.form,
  });

  const scores = scoreClinicalTemplates(maskedText, weightAge.yasAy);
  const ranked = (Object.entries(scores) as Array<[ClinicalTemplateId, number]>).sort(
    (a, b) => b[1] - a[1]
  );

  const primaryTemplateId: ClinicalTemplateId =
    input.manualTemplateOverride ?? ranked[0][0];
  const primaryTemplate = getClinicalTemplateById(primaryTemplateId);

  const secondaryCandidate = ranked.find(
    ([id, sc]) => id !== primaryTemplateId && sc >= 2
  );
  const secondaryTemplateId = secondaryCandidate ? secondaryCandidate[0] : null;
  const secondaryTemplate = secondaryTemplateId
    ? getClinicalTemplateById(secondaryTemplateId)
    : null;

  // Dikte cümlelerine ayır
  const sentences = maskedText
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const quickFills = input.doctorQuickFills ?? {};
  const maskedLower = maskedText.toLocaleLowerCase('tr-TR');

  // ROS alanlarını birleştir
  const mergedRosFields: MergedTemplateField[] = primaryTemplate.requiredROS.map(
    (rosDef) => {
      if (quickFills[rosDef.key]) {
      
  return {
          key: rosDef.key,
          label: rosDef.label,
          value: `[D] ${quickFills[rosDef.key]}`,
          tag: '[D]',
          isUnfilled: false,
          critical: false,
          quickFillOptions: rosDef.quickFillOptions,
        };
      }

      // Live checklist üzerinden biliniyorsa [D] olarak eşle
      let detectedRosVal: string | null = null;
      if (
        rosDef.key === 'stool_character' &&
        checklist.ros.stool_character !== 'unknown'
      ) {
        detectedRosVal =
          checklist.ros.stool_character === 'bloody_or_mucoid'
            ? 'Kanlı/mukuslu dışkı tarifleniyor'
            : 'Sulu dışkı, kan/mukus negatif';
      } else if (
        (rosDef.key === 'fever_status' || rosDef.key === 'fever_39') &&
        checklist.items.find((i) => i.key === 'fever')?.completed
      ) {
        detectedRosVal =
          checklist.items.find((i) => i.key === 'fever')?.summaryValue ?? null;
      } else if (
        (rosDef.key === 'oral_intake' || rosDef.key === 'nutrition_mode') &&
        (checklist.items.find((i) => i.key === 'hydration')?.completed ||
          maskedLower.includes('anne sütü'))
      ) {
        detectedRosVal = maskedLower.includes('anne sütü')
          ? 'Anne sütü alıyor'
          : checklist.items.find((i) => i.key === 'hydration')?.summaryValue ??
            null;
      } else if (
        rosDef.key === 'anaphylaxis_screen' &&
        /(dudakta şişlik yok|şişlik yok)/i.test(maskedText)
      ) {
        detectedRosVal = 'Dudakta şişlik / anjiyoödem yok';
      }

      if (detectedRosVal) {
      
  return {
          key: rosDef.key,
          label: rosDef.label,
          value: `[D] ${detectedRosVal}`,
          tag: '[D]',
          isUnfilled: false,
          critical: false,
          quickFillOptions: rosDef.quickFillOptions,
        };
      }

    
  return {
        key: rosDef.key,
        label: rosDef.label,
        value: TEMPLATE_UNFILLED_PLACEHOLDER,
        tag: '[Ş]',
        isUnfilled: true,
        critical: false,
        quickFillOptions: rosDef.quickFillOptions,
      };
    }
  );

  // Fizik muayene şablon alanlarını SIFIR HALÜSİNASYON kuralıyla birleştir!
  const mergedExamFields: MergedTemplateField[] = primaryTemplate.examFields.map(
    (examDef) => {
      if (quickFills[examDef.key]) {
      
  return {
          key: examDef.key,
          label: examDef.label,
          value: `[D] ${quickFills[examDef.key]}`,
          tag: '[D]',
          isUnfilled: false,
          critical: Boolean(examDef.critical),
          quickFillOptions: examDef.quickFillOptions,
        };
      }

      // Antropometri alanıysa ve diktede kilo/yaş varsa [D] olarak yaz
      if (
        examDef.key === 'antropometri_persentil' &&
        weightAge.kiloKg !== null &&
        weightAge.kiloKaynagi !== 'TAHMİNİ (WHO P50)'
      ) {
      
  return {
          key: examDef.key,
          label: examDef.label,
          value: `[D] Tartı: ${formatTrNumber(weightAge.kiloKg)} kg (${
            weightAge.yasEtiketi
          })`,
          tag: '[D]',
          isUnfilled: false,
          critical: Boolean(examDef.critical),
          quickFillOptions: examDef.quickFillOptions,
        };
      }

      const matchedSentence = findDictatedFieldMatch(
        sentences,
        examDef.speechMatchKeywords
      );
      if (matchedSentence) {
      
  return {
          key: examDef.key,
          label: examDef.label,
          value: `[D] ${matchedSentence}`,
          tag: '[D]',
          isUnfilled: false,
          critical: Boolean(examDef.critical),
          quickFillOptions: examDef.quickFillOptions,
        };
      }

    
  return {
        key: examDef.key,
        label: examDef.label,
        value: TEMPLATE_UNFILLED_PLACEHOLDER,
        tag: '[Ş]',
        isUnfilled: true,
        critical: Boolean(examDef.critical),
        quickFillOptions: examDef.quickFillOptions,
      };
    }
  );

  // Büyüme & Aşı/Gelişim değerlendirmesi
  const growthEval = computeGrowthEvaluation({
    gender: weightAge.cinsiyet,
    ageMonths: weightAge.yasAy ?? 6,
    currentWeightKg: weightAge.kiloKg ?? undefined,
    currentLengthCm: input.form?.boyCm,
    currentHeadCm: input.form?.basCevresiCm,
    historyVisits: input.form?.gecmisMuayeneler ?? [],
  });

  const clinicalScore = computeTemplateClinicalScore({
    templateId: primaryTemplateId,
    maskedLower,
    weightAge,
    growthPercentileBand: growthEval.weightPercentileBand,
  });

  // Şablona özgü kırmızı bayrak denetimi
  const templateRedFlags: string[] = [];
  if (
    checklist.isInfantUnder3Months &&
    checklist.ros.hasFever
  ) {
    templateRedFlags.push(
      '<3 ay bebekte ateş kırmızı bayraktır; acil sepsis/enfeksiyon değerlendirmesi gerekir.'
    );
  }
  if (
    primaryTemplateId === 'conjunctivitis' &&
    weightAge.yasGun !== null &&
    weightAge.yasGun < 28
  ) {
    templateRedFlags.push(
      'Yenidoğan (<28 gün) konjonktiviti (oftalmia neonatorum): Gonokok/Klamidya açısından acil hastane sevki gerekir!'
    );
  }
  if (
    primaryTemplateId === 'exanthem' &&
    checklist.ros.blanching_test === 'non_blanching_petechiae_purpura'
  ) {
    templateRedFlags.push(
      'Basmakla solmayan döküntü (peteşi/purpura): Meningokoksemi dışlanana kadar tıbbi acildir!'
    );
  }

  // Reçete A ve Reçete B protokollerini deterministik doz motoruyla hesapla
  const historySummary = buildPatientHistorySummary(
    input.form?.hastaId ?? 'TPL_SESSION',
    input.form?.gecmisMuayeneler ?? []
  );
  const allAllergies = [
    ...(input.form?.alerjiler ?? []),
    ...historySummary.knownAllergies,
    ...checklist.detectedAllergies,
  ];

  let candidateRxIds = primaryTemplate.prescriptionAProtocol.candidateDrugIds.map(
    (drugId) => ({ drugId })
  );

  // AGE şablonunda invazif bulgu (kan/mukus/bol lökosit) YOKSA ampirik antibiyotik adayını ekleme!
  if (
    primaryTemplateId === 'age' &&
    checklist.ros.stool_character !== 'bloody_or_mucoid' &&
    !maskedLower.includes('lökosit')
  ) {
    candidateRxIds = [];
  }

  const hasAnyFever =
    checklist.ros.hasFever ||
    (/ateş/u.test(maskedLower) &&
      !/(ateş\s*yok|ateşi\s*yok|afebril)/u.test(maskedLower));

  // ÜSYE veya Ekzantemde ateş/ağrı yoksa parasetamol zorunlu değil
  if (
    (primaryTemplateId === 'urti' || primaryTemplateId === 'exanthem') &&
    !hasAnyFever &&
    !maskedLower.includes('ağrı')
  ) {
    candidateRxIds = [];
  }

  // Sağlam çocukta demir profilaksisi yaş/prematürite protokolüyle ayrıca hesaplanır
  if (primaryTemplateId === 'well_child') {
    candidateRxIds = candidateRxIds.filter((c) => c.drugId !== IRON_PROPHYLAXIS_DRUG_ID);
  }

  let candidateOtcIds = primaryTemplate.prescriptionBProtocol.candidateOtcIds.map(
    (productId) => ({ productId })
  );

  // ÜSYE'de öksürük tariflenmediyse bal/oda nemlendirmesini gereksiz ekleme; ateş varsa ılık kompres/sıvı ekle
  if (primaryTemplateId === 'urti') {
    const hasCoughText = /öksür|boğaz/u.test(maskedLower);
    if (!hasCoughText) {
      candidateOtcIds = candidateOtcIds.filter(
        (c) => c.productId !== 'otc_pastorize_bal' && c.productId !== 'otc_oda_nemlendirme_destegi'
      );
    }
    if (
      hasAnyFever &&
      !candidateOtcIds.some((c) => c.productId === 'otc_ilik_kompres_sivi_destegi')
    ) {
      candidateOtcIds.push({ productId: 'otc_ilik_kompres_sivi_destegi' });
    }
  }

  const hasDehydrationOrBloody =
    checklist.ros.stool_character === 'bloody_or_mucoid' ||
    checklist.ros.dehydration_signs === 'severe';

  const baseDraft = buildSafeDualPrescriptionDraft({
    candidateRxIds,
    candidateOtcIds,
    weightAge,
    priorMedications: input.form?.oncekiIlaclar ?? [],
    allergies: allAllergies,
    hasDehydrationOrBloodyStool: hasDehydrationOrBloody,
  });

  // ROS tabanlı OTC öneri motoruyla da zenginleştir (örn. ishalde yaşa kademeli çinko + probiyotik + ORS)
  const rosOtc = buildOtcRecommendationsFromChecklist({
    checklist: {
      ...checklist,
      detectedAgeDays: weightAge.yasGun,
      detectedWeightKg: weightAge.kiloKg,
    },
    weightSource: weightAge.kiloKaynagi,
    existingReceteA: baseDraft.receteA,
    extraAllergies: allAllergies,
  });

  const mergedReceteB: OtcDraftItem[] = [...baseDraft.receteB];
  for (const item of rosOtc.recommendedOtcItems) {
    const idx = mergedReceteB.findIndex((m) => m.product.id === item.product.id);
    if (idx >= 0) {
      mergedReceteB[idx] = {
        ...mergedReceteB[idx],
        kaynakSorguRozeti:
          mergedReceteB[idx].kaynakSorguRozeti ?? item.kaynakSorguRozeti,
      };
    } else {
      mergedReceteB.push(item);
    }
  }

  // Sağlam bebek şablonunda aşı/gelişim + D vitamini + ≥4 ay demir profilaksisi özeti
  let wellChildExtras: TemplateMergeResult['wellChildExtras'];
  let wellChildProtocol: TemplateMergeResult['wellChildProtocol'];
  const finalReceteA = [...baseDraft.receteA];
  if (primaryTemplateId === 'well_child') {
    wellChildProtocol = buildWellChildProtocol({
      ageInMonths: weightAge.yasAy ?? 6,
      ageInDays: weightAge.yasGun ?? undefined,
      weightKg: weightAge.kiloKg,
      weightSource: weightAge.kiloKaynagi,
      gestationalWeeks: input.form?.gestasyonHaftasi,
      birthWeightGram: input.form?.dogumAgirligiGram,
      isPremature: weightAge.prematureMi || input.form?.prematureMi,
      transcript: maskedText,
      historyText: [input.form?.ozgecmis, input.form?.soygecmis].filter(Boolean).join(' '),
      completedVaccines: input.form?.asiKayitlari ?? [],
      milestoneMarks: input.wellChildMilestoneMarks,
      hipUsgStatus: input.form?.kalcaUsgDurumu,
      maternalHbsAg: input.form?.maternalHbsAgStatus,
    });

    const ironProto = wellChildProtocol.prophylaxis.iron.rxDraftItem;
    if (ironProto) finalReceteA.push(ironProto);
    const vitDProto = wellChildProtocol.prophylaxis.vitaminD.otcDraftItem;
    if (vitDProto) {
      const idx = mergedReceteB.findIndex((o) => o.product.id === VITAMIN_D_OTC_ID);
      if (idx >= 0) mergedReceteB[idx] = vitDProto;
      else mergedReceteB.push(vitDProto);
    }

    if (wellChildProtocol.milestoneRedFlagWarning) {
      templateRedFlags.push(wellChildProtocol.milestoneRedFlagWarning);
    }
    if (wellChildProtocol.gkdHighRiskWarning) {
      templateRedFlags.push(wellChildProtocol.gkdHighRiskWarning);
    }

    // 1. ay kalça USG sonucu hekimce seçildiyse şablon alanına [D] olarak yaz
    if (wellChildProtocol.hipUsgStatus !== 'girilmedi') {
      const hipIdx = mergedExamFields.findIndex((f) => f.key === 'kalca_usg_graf');
      if (hipIdx >= 0 && mergedExamFields[hipIdx].isUnfilled) {
        mergedExamFields[hipIdx] = {
          ...mergedExamFields[hipIdx],
          value: `[D] ${wellChildProtocol.hipUsgStatus}`,
          tag: '[D]',
          isUnfilled: false,
        };
      }
    }

    const vaxEval = evaluateVaccinesAndMilestones({
      ageMonths: weightAge.yasAy ?? 6,
      completedVaccineIdsOrNames: input.form?.asiKayitlari ?? [],
    });
    const ironItem = ironProto;
    const vitDItem = mergedReceteB.find(
      (o) => o.product.id === VITAMIN_D_OTC_ID
    );

    wellChildExtras = {
      dVitaminiPlan: vitDItem
        ? `${vitDItem.product.etkin_madde}: ${vitDItem.dozSonucu.displayDoseLine}`
        : wellChildProtocol.prophylaxis.vitaminD.summaryLine,
      demirProfilaksiPlan: ironItem
        ? `${ironItem.drug.etkin_madde}: ${ironItem.dozSonucu.displayDoseLine} (${ironItem.dozSonucu.formulaSummaryLine})`
        : wellChildProtocol.prophylaxis.iron.summaryLine,
      asiOzeti: vaxEval.muayeneNotuBolumu,
      gelisimBasamaklari: vaxEval.gelisimBasamaklari.map(
        (m) => `[${m.kategori}] ${m.aciklama}`
      ),
      whoPersentilOzeti: `WHO Ağırlık Persentil Kanalı: ${growthEval.weightPercentileBand}`,
    };
  }

  const mergedBlocked = [...baseDraft.blockedNotices];
  for (const b of rosOtc.blockedItems) {
    if (!mergedBlocked.some((x) => x.id === b.id)) {
      mergedBlocked.push(b);
    }
  }


  return {
    merge: {
      primaryTemplateId,
      primaryTemplate,
      secondaryTemplateId,
      secondaryTemplate,
      manualOverrideActive: Boolean(input.manualTemplateOverride),
      scores,
      mergedRosFields,
      mergedExamFields,
      clinicalScore,
      templateRedFlags,
      wellChildExtras,
      wellChildProtocol,
    },
    weightAge,
    receteA: finalReceteA,
    receteB: mergedReceteB,
    blockedItems: mergedBlocked,
  };
}
