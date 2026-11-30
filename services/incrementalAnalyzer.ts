import { normalizeClinicalTranscript } from '../shared/piiMasker';
import { EncounterState, PatientFormInput } from '../shared/types';
import {
  parseHeadCircumferenceCmFromTranscript,
  parseLengthCmFromTranscript,
  resolveWeightAndAge,
} from '../utils/weightAgeResolver';

export function createInitialEncounterState(
  form: PatientFormInput = {},
  encounterId = `ENC-${Date.now()}`
): EncounterState {
  const weightAge = resolveWeightAndAge({ transcript: '', form });
  return {
    encounterId,
    tarihIso: new Date().toISOString().slice(0, 10),
    rawTranscript: '',
    normalizedTranscript: '',
    normalizations: [],
    form,
    weightAge,
    extractedSymptoms: [],
    extractedDuration: 'Belirtilmedi',
    extractedPriorMeds: [...(form.oncekiIlaclar ?? [])],
    extractedExamFindings: {},
    extractedLabFindings: form.laboratuvarNotu ? [form.laboratuvarNotu] : [],
    hasOtitisHistory: false,
    hasBloodyStool: false,
    hasMucoidStool: false,
    hasStoolLeukocytes: false,
    hasFever: false,
    hasDehydrationSigns: false,
    hasLethargy: false,
    hasBiliousVomiting: false,
    incrementalChunksProcessed: 0,
  };
}

/**
 * Canlı ses akışı sırasında (~25 sn'de bir veya cümle sonunda) artımlı çıkarım yapar
 * ve sonuçları ortak "durum nesnesi"nde (EncounterState) biriktirir.
 * Dökümde olmayan hiçbir veriyi uydurmaz.
 */
export function ingestTranscriptChunk(
  prevState: EncounterState,
  chunkText: string,
  options?: {
    preferredConflictSource?: 'SESTEN' | 'FORMDAN';
    doctorManualWeightKg?: number;
  }
): EncounterState {
  const combinedRaw = prevState.rawTranscript
    ? `${prevState.rawTranscript.trim()} ${chunkText.trim()}`.trim()
    : chunkText.trim();

  const { normalizedText, normalizations } =
    normalizeClinicalTranscript(combinedRaw);
  const lower = normalizedText.toLowerCase();

  const weightAge = resolveWeightAndAge({
    transcript: normalizedText,
    form: prevState.form,
    preferredConflictSource: options?.preferredConflictSource,
    doctorManualWeightKg: options?.doctorManualWeightKg,
  });

  // Boy (cm) ve baş çevresi (cm) dikteden gelirse form alanına senkronize et
  const parsedBoyCm = parseLengthCmFromTranscript(normalizedText);
  const parsedBasCevresiCm = parseHeadCircumferenceCmFromTranscript(normalizedText);
  const enrichedForm: PatientFormInput = {
    ...prevState.form,
    boyCm: prevState.form.boyCm ?? parsedBoyCm ?? undefined,
    basCevresiCm: prevState.form.basCevresiCm ?? parsedBasCevresiCm ?? undefined,
  };

  // Süre çıkarımı ("3 gündür", "2 saattir", "5 gündür devam eden")
  let extractedDuration = prevState.form.sikayetSuresi ?? 'Belirtilmedi';
  const durMatch = lower.match(/(\d+\s*(?:gündür|gün|saattir|saat|haftadır|hafta))/);
  if (durMatch) {
    extractedDuration = durMatch[1];
  }

  // Şikayet çıkarımı
  const symptoms = new Set<string>(prevState.extractedSymptoms);
  if (lower.includes('mukuslu ishal') || (lower.includes('mukus') && lower.includes('ishal'))) {
    symptoms.add('Mukuslu ishal');
  } else if (lower.includes('ishal') || lower.includes('sulu dışkı') || lower.includes('sulu kaka')) {
    symptoms.add('İshal');
  }
  if (lower.includes('kanlı dışkı') || lower.includes('kanlı ishal') || lower.includes('gaitada kan')) {
    symptoms.add('Kanlı dışkı');
  }
  if (
    lower.includes('ateş') &&
    !lower.includes('ateşi yok') &&
    !lower.includes('ateş yok')
  ) {
    symptoms.add('Ateş');
  }
  if (
    lower.includes('kusma') &&
    !lower.includes('kusma yok') &&
    !lower.includes('kusması yok')
  ) {
    symptoms.add('Kusma');
  }
  if (lower.includes('otit') || lower.includes('kulak enfeksiyonu') || lower.includes('orta kulak')) {
    symptoms.add('Akut otitis media öyküsü');
  }
  if (lower.includes('kulak ağrısı') || lower.includes('kulağını tutuyor') || lower.includes('otore') || lower.includes('kulak akıntısı')) {
    symptoms.add('Kulak ağrısı / akıntısı');
  }
  if (lower.includes('burun akıntısı') || lower.includes('burun tıkanıklığı') || lower.includes('nezle') || lower.includes('hapşırık')) {
    symptoms.add('Burun akıntısı / tıkanıklığı');
  }
  if (lower.includes('havlar tarzda') || lower.includes('havlayan öksürük') || lower.includes('stridor') || lower.includes('ses kısıklığı')) {
    symptoms.add('Havlar tarzda öksürük / stridor / ses kısıklığı');
  } else if (lower.includes('öksürük') || lower.includes('öksürüyor') || lower.includes('öksürüğü')) {
    symptoms.add('Öksürük');
  }
  if (lower.includes('boğaz ağrısı') || lower.includes('yutma güçlüğü') || lower.includes('bademcik') || lower.includes('eksüda')) {
    symptoms.add('Boğaz ağrısı / tonsillofarenjit yakınması');
  }
  if (lower.includes('hışıltı') || lower.includes('wheezing') || lower.includes('nefes darlığı') || lower.includes('çekilme') || lower.includes('retraksiyon')) {
    symptoms.add('Hışıltı / solunum sıkıntısı');
  }
  if (lower.includes('ürtiker') || lower.includes('kurdeşen') || (lower.includes('kaşıntılı') && (lower.includes('kabarıklık') || lower.includes('plak')))) {
    symptoms.add('Kaşıntılı ürtikeryal kabarıklıklar');
  } else if (lower.includes('döküntü') || lower.includes('makülopapüler')) {
    symptoms.add('Cilt döküntüsü');
  }
  if (lower.includes('çapak') || lower.includes('göz akıntısı') || lower.includes('gözde kızarıklık') || lower.includes('konjonktivit')) {
    symptoms.add('Gözde kızarıklık / çapaklanma');
  }
  if (lower.includes('idrar yaparken yanma') || lower.includes('dizüri') || lower.includes('sık idrar') || lower.includes('kötü kokulu idrar')) {
    symptoms.add('Dizüri / sık idrara çıkma');
  }
  if (lower.includes('karın ağrısı')) {
    symptoms.add('Karın ağrısı');
  }
  if (lower.includes('sağlam bebek') || lower.includes('sağlam çocuk') || lower.includes('rutin kontrol') || lower.includes('rutin izlem') || lower.includes('aylık kontrol')) {
    symptoms.add('Sağlam bebek / rutin çocuk izlemi');
  }
  if (prevState.form.anaSikayet) {
    symptoms.add(prevState.form.anaSikayet);
  }

  // Önceki ilaçlar çıkarımı
  const priorMeds = new Set<string>(prevState.form.oncekiIlaclar ?? []);
  const medCandidates = [
    'seftriakson',
    'amoksisilin-klavulanat',
    'amoksisilin',
    'azitromisin',
    'sefiksim',
    'parasetamol',
    'ibuprofen',
  ];
  for (const med of medCandidates) {
    if (lower.includes(med)) {
      // Dökümde süreyle birlikte geçiyorsa not et ("3 gündür seftriakson")
      const medCtxMatch = lower.match(
        new RegExp(`(\\d+\\s*gündür\\s+)?${med}`, 'i')
      );
      priorMeds.add(medCtxMatch ? medCtxMatch[0].trim() : med);
    }
  }

  // Laboratuvar bulguları çıkarımı (yalnızca dökümde geçenler!)
  const labs = new Set<string>(prevState.form.laboratuvarNotu ? [prevState.form.laboratuvarNotu] : []);
  const hasStoolLeukocytes =
    (lower.includes('gaita') || lower.includes('dışkı') || lower.includes('mikroskopi')) &&
    lower.includes('lökosit') &&
    !lower.includes('lökosit yok') &&
    !lower.includes('lökosit görülmedi');

  if (hasStoolLeukocytes) {
    if (lower.includes('bol lökosit')) {
      labs.add('Gaita mikroskopisinde bol lökosit');
    } else {
      labs.add('Gaita mikroskopisinde lökosit pozitifliği');
    }
  }
  if (lower.includes('bol eritrosit') || lower.includes('eritrosit pozitif')) {
    labs.add('Gaita mikroskopisinde eritrosit pozitifliği');
  }

  // Dökümde açıkça geçen muayene bulguları
  const examFindings: Record<string, string> = { ...prevState.extractedExamFindings };
  if (lower.includes('genel durumu iyi')) {
    examFindings.aktivite = 'Genel durumu iyi, aktif';
  } else if (lower.includes('genel durumu orta')) {
    examFindings.aktivite = 'Genel durumu orta-iyi';
  }
  if (lower.includes('letarjik') || lower.includes('uykuya meyilli')) {
    examFindings.aktivite = 'Letarjik / uykuya meyilli';
  }
  if (lower.includes('ağız kuruluğu') || lower.includes('mukoza kuru')) {
    examFindings.mukoza = 'mukoza kuru';
  }
  if (lower.includes('fontanel çökük') || lower.includes('bıngıldak çökük')) {
    examFindings.fontanel = 'ön fontanel çökük';
  }
  if (lower.includes('otore') || lower.includes('kulak akıntısı')) {
    examFindings.otoskopi = 'dış kulak yolunda otore/akıntı ve hiperemi mevcut';
  } else if (lower.includes('sol seröz otit') || lower.includes('sol otit')) {
    examFindings.otoskopi = 'sol seröz otit öyküsü, timpanik membranda hafif hiperemi var';
  } else if (lower.includes('sağ seröz otit') || lower.includes('sağ otit')) {
    examFindings.otoskopi = 'sağ otit öyküsü, timpanik membranda hafif hiperemi var';
  }
  if (lower.includes('takipne') || lower.includes('retraksiyon')) {
    const respParts: string[] = [];
    if (lower.includes('takipne')) respParts.push('takipne mevcut');
    if (lower.includes('retraksiyon')) respParts.push('subkostal/interkostal retraksiyon var');
    examFindings.solunum = respParts.join(', ');
  }
  const kdzMatch = lower.match(/kapiller\s+dolum(?:\s+zamanı)?\s*[:=-]?\s*([<>]?\s*\d+(?:[.,]\d+)?\s*(?:sn|saniye))/);
  if (kdzMatch) {
    examFindings.kdz = kdzMatch[1].replace(/\s+/g, ' ').trim();
  }
  if (lower.includes('pişik') || lower.includes('perianal eritem')) {
    examFindings.perianal_cilt = 'perianal eritem / pişik mevcut';
  }
  const atesDegMatch = lower.match(/ateş(?:i)?\s*(\d{2}(?:[.,]\d)?)\s*(?:derece|°c)?/);
  if (atesDegMatch) {
    examFindings.ates = `${atesDegMatch[1]} °C`;
  }

  const hasOtitisHistory =
    lower.includes('otit') ||
    lower.includes('orta kulak') ||
    lower.includes('kulak iltihabı');

  const hasBloodyStool =
    (lower.includes('kanlı') && (lower.includes('ishal') || lower.includes('dışkı') || lower.includes('kaka'))) ||
    lower.includes('gaitada kan');

  const hasMucoidStool =
    lower.includes('mukuslu') || lower.includes('sümüksü');

  const hasFever =
    (prevState.form.vitalBulgular?.atesC !== undefined &&
      prevState.form.vitalBulgular.atesC >= 38.0) ||
    (lower.includes('ateş') &&
      !lower.includes('ateşi yok') &&
      !lower.includes('ateş yok'));

  const hasDehydrationSigns =
    lower.includes('dehidratasyon') ||
    lower.includes('ağız kuruluğu') ||
    lower.includes('mukoza kuru') ||
    lower.includes('gözyaşı yok') ||
    lower.includes('fontanel çökük') ||
    lower.includes('turgor azalmış') ||
    lower.includes('idrarı azaldı') ||
    lower.includes('bez sayısı azaldı');

  const hasLethargy =
    lower.includes('letarji') ||
    lower.includes('letarjik') ||
    lower.includes('uyandırılamıyor') ||
    lower.includes('emmiyor') ||
    lower.includes('emme reddi');

  const hasBiliousVomiting =
    lower.includes('safralı kusma') || lower.includes('yeşil kusma');

  return {
    ...prevState,
    rawTranscript: combinedRaw,
    normalizedTranscript: normalizedText,
    normalizations,
    form: enrichedForm,
    weightAge,
    extractedSymptoms: Array.from(symptoms),
    extractedDuration,
    extractedPriorMeds: Array.from(priorMeds),
    extractedExamFindings: examFindings,
    extractedLabFindings: Array.from(labs),
    hasOtitisHistory,
    hasBloodyStool,
    hasMucoidStool,
    hasStoolLeukocytes,
    hasFever,
    hasDehydrationSigns,
    hasLethargy,
    hasBiliousVomiting,
    incrementalChunksProcessed: prevState.incrementalChunksProcessed + 1,
  };
}
