import { buildPatientHistorySummary } from '../../services/patientHistoryService';
import { maskPii } from '../../shared/piiMasker';
import { PatientFormInput } from '../../shared/types';
import { formatTrNumber } from '../../utils/doseEngine';
import {
  parseAgeFromTranscript,
  parseGenderFromTranscript,
  parseWeightFromTranscript,
} from '../../utils/weightAgeResolver';

export type ChecklistTopicKey =
  | 'age'
  | 'sex'
  | 'weight'
  | 'fever'
  | 'allergy'
  | 'duration'
  | 'hydration'
  | 'medications'
  | 'chronic_history'
  | 'vaccination'
  | 'respiratory_distress'
  | 'vomiting_stool';

export interface DynamicRosFindings {
  hasDiarrhea: boolean;
  stool_character:
    | 'normal_watery_negative_blood_mucus'
    | 'bloody_or_mucoid'
    | 'unknown';
  dehydration_signs: 'none_or_mild' | 'severe' | 'unknown';
  hasCough: boolean;
  respiratory_effort:
    | 'negative'
    | 'positive_retractions_tachypnea'
    | 'unknown';
  cyanosis_feeding:
    | 'negative'
    | 'positive_cyanosis_or_poor_feeding'
    | 'unknown';
  hasFever: boolean;
  fever_activity: 'good_active' | 'lethargic_poor' | 'unknown';
  hasRash: boolean;
  blanching_test:
    | 'blanching'
    | 'non_blanching_petechiae_purpura'
    | 'unknown';
  mucosal_drug:
    | 'negative'
    | 'positive_mucosal_or_drug_reaction'
    | 'unknown';
}

export interface ChecklistItemStatus {
  key: ChecklistTopicKey;
  label: string;
  completed: boolean;
  summaryValue: string | null;
  critical: boolean;
  criticalReason?: string;
}

export interface LiveChecklistEvaluation {
  items: ChecklistItemStatus[];
  completedCount: number;
  totalCount: 12;
  isInfantUnder3Months: boolean;
  detectedAgeDays: number | null;
  detectedWeightKg: number | null;
  detectedAllergies: string[];
  ros: DynamicRosFindings;
}

function sanitizeShortSummary(raw: string): string {
  // KVKK Kuralı: Çıkarılan özet değerde hiçbir açık PII bulunamaz
  return maskPii(raw).maskedText.trim();
}

/**
 * 7 major pediatrik başlığı canlı dikte metninden (`interim` + kesinleşen metin),
 * yapılandırılmış formdan ve hasta geçmişinden (`patientHistoryService`) deterministik olarak tarar.
 * Saf fonksiyondur; hiçbir kalıcı depolamaya veri yazmaz.
 */
export function evaluateLiveChecklist(params: {
  finalTranscript: string;
  interimTranscript?: string;
  form?: PatientFormInput;
  rosOverrides?: Partial<DynamicRosFindings>;
}): LiveChecklistEvaluation {
  const combinedRaw = `${params.finalTranscript || ''} ${
    params.interimTranscript || ''
  }`.trim();
  const maskedScanText = maskPii(combinedRaw, params.form).maskedText;
  const lower = maskedScanText.toLocaleLowerCase('tr-TR');
  const form = params.form ?? {};

  const history = buildPatientHistorySummary(
    form.hastaId ?? 'LIVE_SESSION',
    form.gecmisMuayeneler ?? []
  );

  // 1) YAŞ (`age`)
  const parsedAge = parseAgeFromTranscript(maskedScanText);
  let detectedAgeDays: number | null = null;
  let ageSummary: string | null = null;

  if (parsedAge) {
    detectedAgeDays = parsedAge.days;
    ageSummary = parsedAge.label;
  } else if (typeof form.yasGun === 'number' && form.yasGun >= 0) {
    detectedAgeDays = form.yasGun;
    ageSummary =
      form.yasGun < 60
        ? `${form.yasGun} günlük`
        : `${Math.round((form.yasGun / 30) * 10) / 10} aylık`;
  } else if (typeof form.yasAy === 'number' && form.yasAy >= 0) {
    detectedAgeDays = Math.round(form.yasAy * 30);
    ageSummary = `${form.yasAy} aylık`;
  }

  const isInfantUnder3Months =
    detectedAgeDays !== null && detectedAgeDays < 90;

  // 2) CİNSİYET (`sex`)
  let sexSummary: string | null = null;
  const voiceGender = parseGenderFromTranscript(maskedScanText);
  const directSexMatch = lower.match(
    /\bcinsiyet(?:i)?\s*[:=-]?\s*(kız|erkek)\b|\b(kız|erkek)\s+(?:bebek|çocuk|hasta)\b/
  );
  if (voiceGender === 'kiz' || directSexMatch?.[1] === 'kız' || directSexMatch?.[2] === 'kız') {
    sexSummary = 'Kız';
  } else if (
    voiceGender === 'erkek' ||
    directSexMatch?.[1] === 'erkek' ||
    directSexMatch?.[2] === 'erkek'
  ) {
    sexSummary = 'Erkek';
  } else if (form.cinsiyet === 'kiz') {
    sexSummary = 'Kız';
  } else if (form.cinsiyet === 'erkek') {
    sexSummary = 'Erkek';
  }

  // 3) KİLO (`weight`)
  let weightSummary: string | null = null;
  let detectedWeightKg: number | null = null;
  const parsedWeight = parseWeightFromTranscript(maskedScanText);
  if (parsedWeight) {
    detectedWeightKg = parsedWeight.kg;
    weightSummary = `${formatTrNumber(parsedWeight.kg)} kg`;
  } else if (typeof form.kiloKg === 'number' && form.kiloKg > 0) {
    detectedWeightKg = form.kiloKg;
    weightSummary = `${formatTrNumber(form.kiloKg)} kg`;
  }

  // 4) ATEŞ DURUMU (`fever`)
  let feverSummary: string | null = null;
  const feverDegreeMatch = lower.match(
    /(?:ateş(?:i)?\s*[:=-]?\s*)?(\d{2}(?:[.,]\d)\s*(?:°c|derece)|(?:3[6-9]|4[0-2])(?:[.,]\d)?\s*(?:°c|derece))/
  ) ?? lower.match(/ateş(?:i)?\s*[:=-]?\s*(3[6-9](?:[.,]\d)?|4[0-2](?:[.,]\d)?)\b/);

  if (feverDegreeMatch) {
    const rawNum = feverDegreeMatch[1]
      .replace(/derece|°c/gi, '')
      .trim()
      .replace('.', ',');
    feverSummary = `${rawNum} °C`;
  } else if (form.vitalBulgular?.atesC !== undefined) {
    feverSummary = `${formatTrNumber(form.vitalBulgular.atesC)} °C`;
  } else if (
    /\b(ateş(?:i)?\s+yok|ateş(?:i)?\s+olmadı|afebril)\b/.test(lower)
  ) {
    feverSummary = 'Ateş yok';
  } else if (/\b(yüksek\s+ateş|ateş(?:i)?\s+var|ateşli)\b/.test(lower)) {
    feverSummary = 'Ateş var (derece sor)';
  }

  // 5) ALERJİ DURUMU (`allergy`)
  let allergySummary: string | null = null;
  if (
    /\b(bilinen\s+(?:ilaç\/besin\s+|ilaç\s+|besin\s+)?alerji(?:si)?\s+yok|alerji(?:si)?\s+yok)\b/.test(
      lower
    )
  ) {
    allergySummary = 'Alerji yok';
  } else {
    const posAllergyMatch = maskedScanText.match(
      /\b([A-Za-zÇĞİÖŞÜçğıöşü\s-]{3,28}?)\s+alerji(?:si)?(?:\s+var)?\b/i
    );
    if (
      posAllergyMatch &&
      !/bilinen|herhangi|ilaç\s+veya/i.test(posAllergyMatch[1])
    ) {
      allergySummary = sanitizeShortSummary(
        `${posAllergyMatch[1].trim()} alerjisi`
      );
    } else if (form.alerjiler && form.alerjiler.length > 0) {
      const joined = form.alerjiler.join(', ');
      allergySummary = /yok/i.test(joined)
        ? 'Alerji yok'
        : sanitizeShortSummary(joined);
    } else if (history.knownAllergies.length > 0) {
      allergySummary = sanitizeShortSummary(history.knownAllergies.join(', '));
    }
  }

  // 6) ŞİKAYET SÜRESİ (`duration`)
  let durationSummary: string | null = null;
  const durationMatch = lower.match(
    /\b(\d+\s*(?:saattir|saat|gündür|gün|haftadır|hafta)|dünden\s+beri|sabahtan\s+beri|geceden\s+beri|bugün\s+başladı)\b/
  );
  if (durationMatch) {
    durationSummary = durationMatch[1];
  } else if (form.sikayetSuresi && form.sikayetSuresi.trim()) {
    durationSummary = sanitizeShortSummary(form.sikayetSuresi);
  }

  // 7) ORAL ALIM / İDRAR (`hydration`)
  let hydrationSummary: string | null = null;
  if (/\b(emme\s+reddi|hiç\s+emmiyor|sıvı\s+alamıyor)\b/.test(lower)) {
    hydrationSummary = 'Emme reddi / Sıvı alamıyor';
  } else if (
    /\b(idrar(?:ı|\s+çıkışı)?\s+azaldı|bez\s+sayısı\s+azaldı|kuru\s+bez)\b/.test(
      lower
    )
  ) {
    hydrationSummary = 'İdrar/bez azalmış';
  } else if (/\b(oral\s+alım(?:ı)?\s+azalmış|iştahsız|az\s+emiyor)\b/.test(lower)) {
    hydrationSummary = 'Oral alım azalmış';
  } else if (
    /\b(oral\s+alım(?:ı)?\s+(?:ve\s+idrar\s+çıkışı\s+)?(?:iyi|doğal)|emiyor|emmesi\s+iyi|idrar\s+çıkışı\s+(?:iyi|doğal|normal)|\d+\s*ıslak\s+bez)\b/.test(
      lower
    )
  ) {
    const diaperCount = lower.match(/(\d+\s*ıslak\s+bez)/);
    hydrationSummary = diaperCount
      ? diaperCount[1]
      : 'Oral alım/idrar doğal';
  } else if (form.beslenmeTuru && form.beslenmeTuru.trim()) {
    hydrationSummary = sanitizeShortSummary(form.beslenmeTuru);
  }

  // 8) KULLANILAN İLAÇLAR (`medications`)
  let medicationsSummary: string | null = null;
  if (/(ilaç\s+kullanımı\s+yok|ilaç\s+kullanmıyor|ilaç\s+yok|ilaç\s+verilmedi)/u.test(lower)) {
    medicationsSummary = 'İlaç kullanımı yok';
  } else if (form.oncekiIlaclar && form.oncekiIlaclar.length > 0) {
    medicationsSummary = sanitizeShortSummary(form.oncekiIlaclar.slice(0, 2).join(', '));
  } else {
    const medMatch = maskedScanText.match(
      /(parasetamol|ibuprofen|calpol|dolven|seftriakson|amoksisilin|klavulanat|azitromisin|antibiyotik|ateş\s+düşürücü|ventolin|salbutamol|antihistaminik)/iu
    );
    if (medMatch) {
      medicationsSummary = sanitizeShortSummary(medMatch[1]);
    } else if (history.recentAntibiotics.length > 0) {
      medicationsSummary = sanitizeShortSummary(
        `Son 3 ay: ${history.recentAntibiotics[0].etkinMadde}`
      );
    }
  }

  // 9) KRONİK HASTALIK / ÖZGEÇMİŞ (`chronic_history`)
  let chronicSummary: string | null = null;
  if (/(ek\s+hastalık\s+yok|kronik\s+hastalık\s+yok|bilinen\s+hastalığı\s+yok|özgeçmiş(?:i)?\s+(?:olağan|normal|özellik\s+yok))/u.test(lower)) {
    chronicSummary = 'Ek hastalık yok';
  } else if (form.ozgecmis && form.ozgecmis.trim()) {
    chronicSummary = sanitizeShortSummary(form.ozgecmis);
  } else if (form.prematureMi || /prematüre|erken\s+doğum/u.test(lower)) {
    chronicSummary = 'Prematüre öyküsü';
  } else {
    const chronicMatch = maskedScanText.match(
      /(astım|allerjik\s+rinit|epilepsi|konvülziyon|febril\s+konvülziyon|kalp\s+hastalığı|diyabet|böbrek\s+hastalığı|atopik\s+dermatit)/iu
    );
    if (chronicMatch) {
      chronicSummary = sanitizeShortSummary(chronicMatch[1]);
    }
  }

  // 10) AŞI DURUMU (`vaccination`)
  let vaccinationSummary: string | null = null;
  if (/(aşıları\s+(?:yaşına\s+uygun\s+)?tam|aşı\s+takvimi\s+tam)/u.test(lower)) {
    vaccinationSummary = 'Aşıları tam';
  } else if (/(eksik\s+aşı|aşıları\s+eksik|aşısız|aşı\s+yapılmamış)/u.test(lower)) {
    vaccinationSummary = 'Eksik aşı mevcut';
  } else if (/(rotavirüs\s+aşısı|meningokok\s+aşısı)/u.test(lower)) {
    vaccinationSummary = 'Özel aşı kaydı var';
  } else if (form.asiKayitlari && form.asiKayitlari.length > 0) {
    vaccinationSummary = sanitizeShortSummary(form.asiKayitlari.slice(0, 2).join(', '));
  }

  // 11) SOLUNUM SIKINTISI (`respiratory_distress`)
  let respiratorySummary: string | null = null;
  if (/(solunum\s+rahat|solunum\s+sıkıntısı\s+yok|çekilme\s+yok|retraksiyon\s+yok|nefes\s+darlığı\s+yok)/u.test(lower)) {
    respiratorySummary = 'Solunum rahat, çekilme yok';
  } else if (/(retraksiyon|çekilme|takipne|inleme|burun\s+kanadı|nefes\s+darlığı|morarma|siyanoz)/u.test(lower)) {
    respiratorySummary = 'Solunum sıkıntısı bulgusu (+)';
  } else if (/(hışıltı|wheezing|stridor)/u.test(lower)) {
    respiratorySummary = 'Hışıltı / stridor (+)';
  }

  // 12) KUSMA / DIŞKILAMA (`vomiting_stool`)
  let giSummary: string | null = null;
  if (/(kusma\s+ve\s+ishal\s+yok|kusma\s+yok.*ishal\s+yok|dışkılama\s+(?:normal|doğal))/u.test(lower)) {
    giSummary = 'Kusma ve ishal yok';
  } else if (/(safralı\s+kusma|yeşil\s+kusma)/u.test(lower)) {
    giSummary = 'Safralı kusma (KRİTİK)';
  } else if (/(kanlı\s+dışkı|kanlı\s+ishal|mukuslu\s+ishal|mukuslu\s+dışkı)/u.test(lower)) {
    giSummary = 'Kanlı/mukuslu dışkı';
  } else if (/(sulu\s+ishal|sulu\s+dışkı|sulu\s+kaka|ishal)/u.test(lower)) {
    giSummary = /kusma|kusuyor/u.test(lower) ? 'İshal + kusma' : 'Sulu ishal';
  } else if (/(kusma|kusuyor)/u.test(lower) && !/kusma\s+yok/u.test(lower)) {
    giSummary = 'Kusma mevcut';
  } else if (/(kabızlık|konstipasyon)/u.test(lower)) {
    giSummary = 'Kabızlık';
  }

  const items: ChecklistItemStatus[] = [
    {
      key: 'age',
      label: 'Yaş',
      completed: ageSummary !== null,
      summaryValue: ageSummary,
      critical: false,
    },
    {
      key: 'sex',
      label: 'Cinsiyet',
      completed: sexSummary !== null,
      summaryValue: sexSummary,
      critical: false,
    },
    {
      key: 'weight',
      label: 'Kilo',
      completed: weightSummary !== null,
      summaryValue: weightSummary,
      critical: false,
    },
    {
      key: 'fever',
      label: 'Ateş',
      completed: feverSummary !== null,
      summaryValue: feverSummary,
      critical: isInfantUnder3Months,
      criticalReason: isInfantUnder3Months
        ? '<3 ay bebekte ateş sorgusu sepsis riski nedeniyle kritiktir'
        : undefined,
    },
    {
      key: 'allergy',
      label: 'Alerji',
      completed: allergySummary !== null,
      summaryValue: allergySummary,
      critical: false,
    },
    {
      key: 'duration',
      label: 'Süre',
      completed: durationSummary !== null,
      summaryValue: durationSummary,
      critical: false,
    },
    {
      key: 'hydration',
      label: 'Oral Alım / İdrar',
      completed: hydrationSummary !== null,
      summaryValue: hydrationSummary,
      critical: isInfantUnder3Months,
      criticalReason: isInfantUnder3Months
        ? '<3 ay bebekte emme gücü ve ıslak bez sayısı kritiktir'
        : undefined,
    },
    {
      key: 'medications',
      label: 'Kullanılan İlaçlar',
      completed: medicationsSummary !== null,
      summaryValue: medicationsSummary,
      critical: false,
    },
    {
      key: 'chronic_history',
      label: 'Kronik Hastalık',
      completed: chronicSummary !== null,
      summaryValue: chronicSummary,
      critical: false,
    },
    {
      key: 'vaccination',
      label: 'Aşı Durumu',
      completed: vaccinationSummary !== null,
      summaryValue: vaccinationSummary,
      critical: false,
    },
    {
      key: 'respiratory_distress',
      label: 'Solunum Sıkıntısı',
      completed: respiratorySummary !== null,
      summaryValue: respiratorySummary,
      critical: isInfantUnder3Months,
      criticalReason: isInfantUnder3Months
        ? '<3 ay bebekte solunum eforu ve apne/çekilme sorgusu kritiktir'
        : undefined,
    },
    {
      key: 'vomiting_stool',
      label: 'Kusma / Dışkılama',
      completed: giSummary !== null,
      summaryValue: giSummary,
      critical: false,
    },
  ];

  // Dinamik Sistem Sorgusu (ROS) bulgularını metinden çıkar + rosOverrides ile birleştir
  const hasDiarrhea =
    params.rosOverrides?.hasDiarrhea ??
    /\b(ishal|sulu\s+dışkı|sulu\s+kaka|gastroenterit)\b/.test(lower);

  const negativeBloodMucus =
    /\b(kan\s+yok|kanlı\s+değil|mukus\s+yok|mukuslu\s+değil|kan\s+ve\s+mukus\s+yok|kan\/mukus\s+yok)\b/.test(
      lower
    );
  const positiveBloodMucus =
    !negativeBloodMucus &&
    (/\b(kanlı\s+dışkı|kanlı\s+ishal|kanlı\s+kaka|gaitada\s+kan|mukuslu\s+ishal|mukuslu\s+dışkı|bol\s+lökosit)\b/.test(
      lower
    ));

  const stool_character: DynamicRosFindings['stool_character'] =
    params.rosOverrides?.stool_character ??
    (positiveBloodMucus
      ? 'bloody_or_mucoid'
      : negativeBloodMucus || (hasDiarrhea && !lower.includes('kan') && !lower.includes('mukus'))
      ? 'normal_watery_negative_blood_mucus'
      : 'unknown');

  const severeDehydration =
    /(?<![\p{L}\p{N}])(ağır\s+dehidratasyon|letarji|letarjik|emme\s+reddi|hiç\s+idrar\s+yok|anüri|şok|turgor\s+çok\s+azalmış)(?![\p{L}\p{N}])/u.test(
      lower
    );
  const noSevereDehydration =
    !severeDehydration &&
    /(?<![\p{L}\p{N}])(dehidratasyon\s+yok|ağır\s+dehidratasyon\s+yok|oral\s+alım(?:ı)?\s+(?:iyi|doğal)|emiyor|emmesi\s+iyi|idrar\s+çıkışı\s+(?:iyi|doğal|normal))(?![\p{L}\p{N}])/u.test(
      lower
    );

  const dehydration_signs: DynamicRosFindings['dehydration_signs'] =
    params.rosOverrides?.dehydration_signs ??
    (severeDehydration
      ? 'severe'
      : noSevereDehydration || hasDiarrhea
      ? 'none_or_mild'
      : 'unknown');

  const hasCough =
    params.rosOverrides?.hasCough ??
    /(?<![\p{L}\p{N}])(öksürük|öksürüyor|öksürüğü)(?![\p{L}\p{N}])/u.test(lower);

  const negRespEffort =
    /(?<![\p{L}\p{N}])(retraksiyon\s+yok|çekilme\s+yok|takipne\s+yok|solunum\s+sıkıntısı\s+yok)(?![\p{L}\p{N}])/u.test(
      lower
    );
  const posRespEffort =
    !negRespEffort &&
    /(?<![\p{L}\p{N}])(retraksiyon|çekilme|takipne|inleme|burun\s+kanadı\s+solunumu|solunum\s+sıkıntısı)(?![\p{L}\p{N}])/u.test(
      lower
    );

  const respiratory_effort: DynamicRosFindings['respiratory_effort'] =
    params.rosOverrides?.respiratory_effort ??
    (posRespEffort
      ? 'positive_retractions_tachypnea'
      : negRespEffort || (hasCough && !posRespEffort)
      ? 'negative'
      : 'unknown');

  const negCyanosis =
    /(?<![\p{L}\p{N}])(siyanoz\s+yok|morarma\s+yok|beslenme(?:si)?\s+(?:iyi|doğal))(?![\p{L}\p{N}])/u.test(
      lower
    );
  const posCyanosis =
    !negCyanosis &&
    /(?<![\p{L}\p{N}])(siyanoz|morarma|apne|beslenemiyor|emme\s+reddi)(?![\p{L}\p{N}])/u.test(
      lower
    );

  const cyanosis_feeding: DynamicRosFindings['cyanosis_feeding'] =
    params.rosOverrides?.cyanosis_feeding ??
    (posCyanosis
      ? 'positive_cyanosis_or_poor_feeding'
      : negCyanosis || (hasCough && !posCyanosis)
      ? 'negative'
      : 'unknown');

  const hasFever =
    params.rosOverrides?.hasFever ??
    Boolean(
      (feverSummary && feverSummary !== 'Ateş yok') ||
        (form.vitalBulgular?.atesC !== undefined && form.vitalBulgular.atesC >= 38.0)
    );

  const poorFeverActivity =
    /(?<![\p{L}\p{N}])(letarji|letarjik|uykuya\s+meyilli|uyandırılamıyor|genel\s+durumu\s+kötü|toksik\s+görünüm)(?![\p{L}\p{N}])/u.test(
      lower
    );
  const goodFeverActivity =
    !poorFeverActivity &&
    /(?<![\p{L}\p{N}])(aktif|canlı|genel\s+durumu\s+iyi|aktivite(?:si)?\s+iyi|oynuyor)(?![\p{L}\p{N}])/u.test(
      lower
    );

  const fever_activity: DynamicRosFindings['fever_activity'] =
    params.rosOverrides?.fever_activity ??
    (poorFeverActivity
      ? 'lethargic_poor'
      : goodFeverActivity
      ? 'good_active'
      : 'unknown');

  const hasRash =
    params.rosOverrides?.hasRash ??
    /(?<![\p{L}\p{N}])(döküntü|kızarıklık|makülopapüler|ürtiker|kaşıntı)(?![\p{L}\p{N}])/u.test(
      lower
    );

  const nonBlanching =
    /\b(basmakla\s+solmayan|solmayan\s+döküntü|peteşi|purpura|ekimoz)\b/.test(
      lower
    );
  const blanching =
    !nonBlanching && /\b(basmakla\s+soluyor|basmakla\s+solan)\b/.test(lower);

  const blanching_test: DynamicRosFindings['blanching_test'] =
    params.rosOverrides?.blanching_test ??
    (nonBlanching
      ? 'non_blanching_petechiae_purpura'
      : blanching
      ? 'blanching'
      : 'unknown');

  const posMucosalDrug =
    /\b(mukoza\s+tutulumu\s+var|ağız\s+içi\s+erozyon|konjonktivit\s+ve\s+döküntü|ilaca\s+bağlı\s+büllöz|stevens)\b/.test(
      lower
    );
  const negMucosalDrug =
    !posMucosalDrug &&
    /\b(mukoza\s+tutulumu\s+yok|mukoza\s+doğal|mukoza\s+negatif)\b/.test(lower);

  const mucosal_drug: DynamicRosFindings['mucosal_drug'] =
    params.rosOverrides?.mucosal_drug ??
    (posMucosalDrug
      ? 'positive_mucosal_or_drug_reaction'
      : negMucosalDrug
      ? 'negative'
      : 'unknown');

  const detectedAllergies =
    allergySummary && allergySummary !== 'Alerji yok'
      ? [allergySummary]
      : [];

  return {
    items,
    completedCount: items.filter((i) => i.completed).length,
    totalCount: 12,
    isInfantUnder3Months,
    detectedAgeDays,
    detectedWeightKg,
    detectedAllergies,
    ros: {
      hasDiarrhea,
      stool_character,
      dehydration_signs,
      hasCough,
      respiratory_effort,
      cyanosis_feeding,
      hasFever,
      fever_activity,
      hasRash,
      blanching_test,
      mucosal_drug,
    },
  };
}

/**
 * Hekim eksik bir durum hapına (pill) tıklayıp hızlı seçim yaptığında
 * dikte metnine ve yapılandırılmış forma güvenli/PII'sız olarak ekler.
 */
export function applyQuickChecklistSelection(params: {
  currentTranscript: string;
  currentForm: PatientFormInput;
  key: ChecklistTopicKey;
  rawValue: string;
}): {
  nextTranscript: string;
  nextForm: PatientFormInput;
} {
  const cleanVal = sanitizeShortSummary(params.rawValue);
  if (!cleanVal) {
    return {
      nextTranscript: params.currentTranscript,
      nextForm: params.currentForm,
    };
  }

  let appendedSentence = '';
  const nextForm: PatientFormInput = { ...params.currentForm };

  switch (params.key) {
    case 'allergy': {
      const isNone = /yok/i.test(cleanVal);
      appendedSentence = isNone
        ? 'Bilinen alerji yok.'
        : `${cleanVal.replace(/\.*$/, '')} alerjisi mevcut.`;
      nextForm.alerjiler = [isNone ? 'Bilinen alerji yok' : cleanVal];
      break;
    }
    case 'sex': {
      const lower = cleanVal.toLocaleLowerCase('tr-TR');
      if (lower.includes('kız')) {
        nextForm.cinsiyet = 'kiz';
        appendedSentence = 'Kız bebek.';
      } else {
        nextForm.cinsiyet = 'erkek';
        appendedSentence = 'Erkek bebek.';
      }
      break;
    }
    case 'fever': {
      if (/yok|afebril/i.test(cleanVal)) {
        appendedSentence = 'Ateşi yok (afebril).';
      } else {
        const numeric = parseFloat(
          cleanVal.replace(/°c|derece/gi, '').trim().replace(',', '.')
        );
        if (!Number.isNaN(numeric) && numeric >= 34 && numeric <= 43) {
          nextForm.vitalBulgular = {
            ...(nextForm.vitalBulgular ?? {}),
            atesC: numeric,
          };
          appendedSentence = `Ateşi ${formatTrNumber(numeric)} °C.`;
        } else {
          appendedSentence = `Ateş durumu: ${cleanVal}.`;
        }
      }
      break;
    }
    case 'weight': {
      const numKg = parseFloat(
        cleanVal.replace(/kg|kilo/gi, '').trim().replace(',', '.')
      );
      if (!Number.isNaN(numKg) && numKg > 0.4 && numKg < 150) {
        nextForm.kiloKg = numKg;
        appendedSentence = `Tartısı ${formatTrNumber(numKg)} kg.`;
      } else {
        appendedSentence = `Tartısı ${cleanVal}.`;
      }
      break;
    }
    case 'age': {
      appendedSentence = /\b(günlük|haftalık|aylık|yaş)\b/i.test(cleanVal)
        ? `${cleanVal}.`
        : `${cleanVal} aylık.`;
      break;
    }
    case 'duration': {
      nextForm.sikayetSuresi = cleanVal;
      appendedSentence = `Şikayet süresi ${cleanVal}.`;
      break;
    }
    case 'hydration': {
      appendedSentence = `${cleanVal.replace(/\.*$/, '')}.`;
      break;
    }
    case 'medications': {
      const isNone = /yok|kullanmıyor/i.test(cleanVal);
      appendedSentence = isNone
        ? 'İlaç kullanımı yok.'
        : `Kullanılan ilaç: ${cleanVal.replace(/\.*$/, '')}.`;
      if (!isNone) {
        nextForm.oncekiIlaclar = [...(nextForm.oncekiIlaclar ?? []), cleanVal];
      }
      break;
    }
    case 'chronic_history': {
      nextForm.ozgecmis = cleanVal;
      if (/prematüre/i.test(cleanVal)) {
        nextForm.prematureMi = true;
      }
      appendedSentence = `Özgeçmiş: ${cleanVal.replace(/\.*$/, '')}.`;
      break;
    }
    case 'vaccination': {
      nextForm.asiKayitlari = [...(nextForm.asiKayitlari ?? []), cleanVal];
      appendedSentence = `Aşı durumu: ${cleanVal.replace(/\.*$/, '')}.`;
      break;
    }
    case 'respiratory_distress': {
      appendedSentence = `${cleanVal.replace(/\.*$/, '')}.`;
      break;
    }
    case 'vomiting_stool': {
      appendedSentence = `${cleanVal.replace(/\.*$/, '')}.`;
      break;
    }
  }

  const base = params.currentTranscript.trim();
  const nextTranscript = base
    ? `${base}${/[.!?]$/.test(base) ? '' : '.'} ${appendedSentence}`
    : appendedSentence;

  return {
    nextTranscript,
    nextForm,
  };
}
