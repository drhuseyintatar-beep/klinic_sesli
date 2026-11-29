import whoWeightData from '../data/who_weight_p50.json';
import {
  Gender,
  ModuleAKiloKaynagi,
  PatientFormInput,
  WeightAgeResolution,
  WeightSourceBadge,
} from '../shared/types';

interface ParsedVoiceWeight {
  kg: number;
  ambiguous: boolean;
  rawMatched: string;
}

interface ParsedVoiceAge {
  days: number;
  months: number;
  label: string;
}

/**
 * Ses dökümünden Türkçe kilo ifadelerini deterministik olarak çözümler:
 * - "6 kg 400 g" / "6 kilo 400 gram" / "6 kilo 400" -> 6.4 kg
 * - "6400 gram" / "6400 g" -> 6.4 kg
 * - "6 buçuk kilo" -> 6.5 kg (belirsiz olarak işaretler -> hekim teyidi)
 * - "6,4 kg" / "6.4 kilo" -> 6.4 kg
 */
export function parseWeightFromTranscript(transcript: string): ParsedVoiceWeight | null {
  if (!transcript) return null;
  const text = transcript.toLowerCase();

  // 1) "X buçuk kilo / kg" (örn. "6 buçuk kilo")
  const bucukMatch = text.match(/(\d{1,2})\s*buçuk\s*(?:kilo|kg|kilogram)?/);
  if (bucukMatch) {
    const base = parseInt(bucukMatch[1], 10);
    return {
      kg: base + 0.5,
      ambiguous: true,
      rawMatched: bucukMatch[0].trim(),
    };
  }

  // 2) "X kg/kilo Y g/gram" veya "X kilo Y" (örn. "6 kg 400 g", "6 kilo 400")
  const compoundMatch = text.match(
    /(\d{1,2})\s*(?:kg|kilo|kilogram)\s*(\d{2,3})\s*(?:g|gr|gram)?\b/
  );
  if (compoundMatch) {
    const wholeKg = parseInt(compoundMatch[1], 10);
    const gramsRaw = parseInt(compoundMatch[2], 10);
    // "6 kilo 400" -> 400 g = 0.4 kg
    const gramsNormalized = gramsRaw < 100 ? gramsRaw * 10 : gramsRaw;
    const totalKg = Math.round((wholeKg + gramsNormalized / 1000) * 100) / 100;
    return {
      kg: totalKg,
      ambiguous: false,
      rawMatched: compoundMatch[0].trim(),
    };
  }

  // 3) Sadece gram (örn. "6400 gram", "4850 gr")
  const gramOnlyMatch = text.match(/\b(\d{4,5})\s*(?:gram|gr|g)\b/);
  if (gramOnlyMatch) {
    const grams = parseInt(gramOnlyMatch[1], 10);
    if (grams >= 1000 && grams <= 25000) {
      return {
        kg: Math.round((grams / 1000) * 100) / 100,
        ambiguous: false,
        rawMatched: gramOnlyMatch[0].trim(),
      };
    }
  }

  // 4) Ondalıklı veya tam kg (örn. "6,4 kg", "6.4 kilo", "12 kilo", "yaklaşık 7 kilo")
  const decimalKgMatch = text.match(
    /(yaklaşık|tahminen|gibi)?\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:kg|kilo|kilogram)\b/
  );
  if (decimalKgMatch) {
    const val = parseFloat(decimalKgMatch[2].replace(',', '.'));
    if (!Number.isNaN(val) && val > 0.5 && val < 120) {
      const approxWord = Boolean(decimalKgMatch[1]) || text.includes(`${decimalKgMatch[2]} kilo gibi`);
      return {
        kg: Math.round(val * 100) / 100,
        ambiguous: approxWord,
        rawMatched: decimalKgMatch[0].trim(),
      };
    }
  }

  return null;
}

/**
 * Ses dökümünden Türkçe yaş ifadelerini deterministik çözümler:
 * - "5 aylık" -> 5 ay (150 gün)
 * - "45 günlük" -> 45 gün (1.5 ay)
 * - "2 haftalık" -> 14 gün
 * - "3 yaşında" / "3 yaş" -> 36 ay (1095 gün)
 */
export function parseAgeFromTranscript(transcript: string): ParsedVoiceAge | null {
  if (!transcript) return null;
  const text = transcript.toLowerCase();

  // Günlük (örn. "20 günlük", "45 günlük")
  const dayMatch = text.match(/\b(\d{1,3})\s*günlük\b/);
  if (dayMatch) {
    const days = parseInt(dayMatch[1], 10);
    const months = Math.round((days / 30) * 10) / 10;
    return {
      days,
      months,
      label: `${days} günlük`,
    };
  }

  // Haftalık (örn. "6 haftalık bebek" — ancak "32 haftalık doğdu" prematüre öyküsüyle karışmasın)
  const weekMatch = text.match(/\b(\d{1,2})\s*haftalık(?!\s*doğ)/);
  if (weekMatch) {
    const weeks = parseInt(weekMatch[1], 10);
    if (weeks <= 24) {
      const days = weeks * 7;
      return {
        days,
        months: Math.round((days / 30) * 10) / 10,
        label: `${weeks} haftalık (${days} gün)`,
      };
    }
  }

  // Aylık (örn. "5 aylık", "5,5 aylık", "18 aylık")
  const monthMatch = text.match(/\b(\d{1,2}(?:[.,]\d)?)\s*aylık\b/);
  if (monthMatch) {
    const months = parseFloat(monthMatch[1].replace(',', '.'));
    const days = Math.round(months * 30);
    return {
      days,
      months,
      label: `${monthMatch[1]} aylık`,
    };
  }

  // Yaş (örn. "2 yaşında", "4 yaş")
  const yearMatch = text.match(/\b(\d{1,2}(?:[.,]\d)?)\s*yaş(?:ında)?\b/);
  if (yearMatch) {
    const years = parseFloat(yearMatch[1].replace(',', '.'));
    const months = Math.round(years * 12);
    const days = Math.round(years * 365);
    return {
      days,
      months,
      label: `${yearMatch[1]} yaş (${months} ay)`,
    };
  }

  return null;
}

export function parseGenderFromTranscript(transcript: string): Gender {
  if (!transcript) return 'belirtilmedi';
  const text = transcript.toLowerCase();
  if (/\b(erkek\s+bebek|erkek\s+çocuk|oğlum|oğlan)\b/.test(text)) {
    return 'erkek';
  }
  if (/\b(kız\s+bebek|kız\s+çocuk|kızım)\b/.test(text)) {
    return 'kiz';
  }
  return 'belirtilmedi';
}

/**
 * Ses dökümünden boy (cm) bilgisini deterministik olarak çözümler (ör. "boy 68 cm", "boyu 72,5 santim", "68 cm boy").
 */
export function parseLengthCmFromTranscript(transcript: string): number | null {
  if (!transcript) return null;
  const text = transcript.toLocaleLowerCase('tr-TR');
  const m =
    text.match(/boy(?:u)?\s*[:=-]?\s*(\d{2,3}(?:[.,]\d)?)\s*(?:cm|santim|santimetre)?/u) ??
    text.match(/(\d{2,3}(?:[.,]\d)?)\s*(?:cm|santim)\s+boy/u);
  if (!m) return null;
  const val = parseFloat(m[1].replace(',', '.'));
  if (Number.isNaN(val) || val < 35 || val > 210) return null;
  return Math.round(val * 10) / 10;
}

/**
 * Ses dökümünden baş çevresi (cm) bilgisini deterministik olarak çözümler (ör. "baş çevresi 43,5 cm", "bç 43 cm").
 */
export function parseHeadCircumferenceCmFromTranscript(
  transcript: string
): number | null {
  if (!transcript) return null;
  const text = transcript.toLocaleLowerCase('tr-TR');
  const m = text.match(
    /(?:baş\s+çevresi|bç)\s*[:=-]?\s*(\d{2}(?:[.,]\d)?)\s*(?:cm|santim|santimetre)?/u
  );
  if (!m) return null;
  const val = parseFloat(m[1].replace(',', '.'));
  if (Number.isNaN(val) || val < 25 || val > 65) return null;
  return Math.round(val * 10) / 10;
}

export function lookupWhoWeightReference(
  ageMonths: number,
  gender: Gender
): { p3: number; p50: number; p97: number; detailNote: string } {
  const roundedMonth = Math.max(0, Math.round(ageMonths));

  if (roundedMonth <= 60) {
    const row =
      whoWeightData.aylik_0_60.find((r) => r.ay === roundedMonth) ??
      whoWeightData.aylik_0_60[whoWeightData.aylik_0_60.length - 1];

    if (gender === 'erkek') {
      return {
        ...row.erkek,
        detailNote: `WHO ${row.ay}. ay erkek P50 medyanı (${row.erkek.p50} kg)`,
      };
    }
    if (gender === 'kiz') {
      return {
        ...row.kiz,
        detailNote: `WHO ${row.ay}. ay kız P50 medyanı (${row.kiz.p50} kg)`,
      };
    }
    const avgP3 = Math.round(((row.erkek.p3 + row.kiz.p3) / 2) * 100) / 100;
    const avgP50 = Math.round(((row.erkek.p50 + row.kiz.p50) / 2) * 100) / 100;
    const avgP97 = Math.round(((row.erkek.p97 + row.kiz.p97) / 2) * 100) / 100;
    return {
      p3: avgP3,
      p50: avgP50,
      p97: avgP97,
      detailNote: `Cinsiyet belirtilmediği için WHO ${row.ay}. ay erkek (${row.erkek.p50} kg) ve kız (${row.kiz.p50} kg) P50 ortalaması alındı (${avgP50} kg)`,
    };
  }

  const years = Math.min(18, Math.max(6, Math.round(ageMonths / 12)));
  const yearRow =
    whoWeightData.yillik_6_18.find((r) => r.yas === years) ??
    whoWeightData.yillik_6_18[whoWeightData.yillik_6_18.length - 1];

  if (gender === 'erkek') {
    return {
      ...yearRow.erkek,
      detailNote: `CDC/WHO ${yearRow.yas} yaş erkek P50 medyanı (${yearRow.erkek.p50} kg)`,
    };
  }
  if (gender === 'kiz') {
    return {
      ...yearRow.kiz,
      detailNote: `CDC/WHO ${yearRow.yas} yaş kız P50 medyanı (${yearRow.kiz.p50} kg)`,
    };
  }
  const avgP3 = Math.round(((yearRow.erkek.p3 + yearRow.kiz.p3) / 2) * 100) / 100;
  const avgP50 = Math.round(((yearRow.erkek.p50 + yearRow.kiz.p50) / 2) * 100) / 100;
  const avgP97 = Math.round(((yearRow.erkek.p97 + yearRow.kiz.p97) / 2) * 100) / 100;
  return {
    p3: avgP3,
    p50: avgP50,
    p97: avgP97,
    detailNote: `Cinsiyet belirtilmediği için CDC/WHO ${yearRow.yas} yaş erkek ve kız P50 ortalaması alındı (${avgP50} kg)`,
  };
}

/**
 * Deterministik Kilo/Yaş Çözümleme Hiyerarşisi:
 * 1) SESTEN -> 2) FORMDAN -> 3) TAHMİNİ (WHO P50) -> 4) Yaş yoksa hesaplanamaz.
 */
export function resolveWeightAndAge(params: {
  transcript: string;
  form?: PatientFormInput;
  preferredConflictSource?: 'SESTEN' | 'FORMDAN';
  doctorManualWeightKg?: number;
}): WeightAgeResolution {
  const { transcript, form, preferredConflictSource, doctorManualWeightKg } = params;
  const hekimTeyidiNoktalari: string[] = [];
  const hekimeSorular: string[] = [];

  const textLower = (transcript || '').toLowerCase();

  // Prematürelik tespiti
  const voicePremature =
    /\b(prematüre|erken\s+doğum|(\d{2})\s*haftalık\s+doğdu)\b/.test(textLower);
  const prematureMi = Boolean(form?.prematureMi || voicePremature);

  let gestasyonHaftasi = form?.gestasyonHaftasi;
  const gestMatch = textLower.match(/(\d{2})\s*haftalık\s+doğdu/);
  if (!gestasyonHaftasi && gestMatch) {
    gestasyonHaftasi = parseInt(gestMatch[1], 10);
  }

  // Cinsiyet tespiti
  const voiceGender = parseGenderFromTranscript(transcript);
  const cinsiyet: Gender =
    form?.cinsiyet && form.cinsiyet !== 'belirtilmedi'
      ? form.cinsiyet
      : voiceGender;

  // Yaş çözümleme (1. Sesten, 2. Formdan)
  const voiceAge = parseAgeFromTranscript(transcript);
  let yasGun: number | null = null;
  let yasAy: number | null = null;
  let yasEtiketi = 'Belirtilmedi';
  let yasKaynagi: 'SESTEN' | 'FORMDAN' | 'BELİRTİLMEDİ' = 'BELİRTİLMEDİ';

  if (voiceAge) {
    yasGun = voiceAge.days;
    yasAy = voiceAge.months;
    yasEtiketi = voiceAge.label;
    yasKaynagi = 'SESTEN';
  } else if (typeof form?.yasGun === 'number' && form.yasGun >= 0) {
    yasGun = form.yasGun;
    yasAy = Math.round((form.yasGun / 30) * 10) / 10;
    yasEtiketi = form.yasGun < 60 ? `${form.yasGun} günlük` : `${yasAy} aylık`;
    yasKaynagi = 'FORMDAN';
  } else if (typeof form?.yasAy === 'number' && form.yasAy >= 0) {
    yasAy = form.yasAy;
    yasGun = Math.round(form.yasAy * 30);
    yasEtiketi = `${form.yasAy} aylık`;
    yasKaynagi = 'FORMDAN';
  }

  // Düzeltilmiş yaş (prematüre ve <24 ay ise)
  let duzeltilmisYasAy: number | undefined;
  if (prematureMi && yasAy !== null && yasAy <= 24 && gestasyonHaftasi && gestasyonHaftasi < 37) {
    const erkenHafta = 40 - gestasyonHaftasi;
    duzeltilmisYasAy = Math.max(0, Math.round((yasAy - erkenHafta / 4.33) * 10) / 10);
    hekimTeyidiNoktalari.push(
      `Prematüre doğum öyküsü (${gestasyonHaftasi} GH): Kronolojik yaş ${yasAy} ay, düzeltilmiş yaş ~${duzeltilmisYasAy} ay.`
    );
  } else if (prematureMi) {
    hekimTeyidiNoktalari.push(
      'Prematüre doğum öyküsü saptandı; düzeltilmiş yaş ve gerçek tartı hekimce doğrulanmalıdır.'
    );
  }

  // Kilo çözümleme
  const voiceWeight = parseWeightFromTranscript(transcript);
  const sesKiloKg = voiceWeight ? voiceWeight.kg : null;
  const formKiloKg =
    typeof form?.kiloKg === 'number' && form.kiloKg > 0 ? form.kiloKg : null;

  if (voiceWeight?.ambiguous) {
    hekimTeyidiNoktalari.push(
      `Seste belirsiz kilo ifadesi ("${voiceWeight.rawMatched}") ${voiceWeight.kg} kg olarak yorumlandı; tartıyı teyit ediniz.`
    );
  }

  // Çelişki kontrolü (Sesten vs Formdan)
  let celiskiVar = false;
  let celiskiMesaji: string | undefined;
  let hekimSecimiGerekli = false;

  if (
    sesKiloKg !== null &&
    formKiloKg !== null &&
    Math.abs(sesKiloKg - formKiloKg) >= 0.05 &&
    doctorManualWeightKg === undefined
  ) {
    celiskiVar = true;
    hekimSecimiGerekli = true;
    celiskiMesaji = `Kilo çelişkisi: Ses dökümünde ${sesKiloKg} kg, hasta formunda ${formKiloKg} kg kayıtlı. Varsayılan olarak sesten gelen değer (${sesKiloKg} kg) seçildi; lütfen hangisinin kullanılacağını onaylayın.`;
    hekimTeyidiNoktalari.push(celiskiMesaji);
  }

  let kiloKg: number | null = null;
  let kiloKaynagi: WeightSourceBadge = 'BELİRTİLMEDİ';
  let moduleAKiloKaynagi: ModuleAKiloKaynagi = 'belirtilmedi';
  let whoP50Detay: string | undefined;
  let tahminiKiloEngellendi = false;
  let dozHesaplanabilir = true;
  let engellemeNedeni: string | undefined;
  let hekimTeyitZorunlu = false;

  if (typeof doctorManualWeightKg === 'number' && doctorManualWeightKg > 0) {
    kiloKg = Math.round(doctorManualWeightKg * 100) / 100;
    kiloKaynagi = 'FORMDAN';
    moduleAKiloKaynagi = 'bildirilen';
  } else if (sesKiloKg !== null && preferredConflictSource !== 'FORMDAN') {
    kiloKg = sesKiloKg;
    kiloKaynagi = 'SESTEN';
    moduleAKiloKaynagi = 'bildirilen';
  } else if (formKiloKg !== null) {
    kiloKg = formKiloKg;
    kiloKaynagi = 'FORMDAN';
    moduleAKiloKaynagi = 'bildirilen';
  } else if (yasAy !== null) {
    // Gerçek kilo yok -> Prematüre ise tahmini kilo KULLANILMAZ!
    if (prematureMi) {
      tahminiKiloEngellendi = true;
      dozHesaplanabilir = false;
      engellemeNedeni =
        'Prematüre bebekte WHO P50 tahmini kilo kullanılmaz; doz hesabı için gerçek tartı giriniz.';
      hekimeSorular.push('Bebeğin güncel gerçek tartısı (kg/gram) nedir?');
    } else {
      const whoRef = lookupWhoWeightReference(yasAy, cinsiyet);
      kiloKg = whoRef.p50;
      kiloKaynagi = 'TAHMİNİ (WHO P50)';
      moduleAKiloKaynagi = 'tahmini_WHO_P50';
      whoP50Detay = whoRef.detailNote;
      hekimTeyitZorunlu = true;
      hekimTeyidiNoktalari.push(
        `TAHMİNİ KİLO (${kiloKg} kg – ${whoRef.detailNote}) kullanıldı; doz öncesi gerçek kiloyu teyit edin.`
      );
    }
  } else {
    // Ne kilo ne yaş var -> Adım 4: Doz hesaplama YAPILMAZ!
    kiloKg = null;
    kiloKaynagi = 'BELİRTİLMEDİ';
    moduleAKiloKaynagi = 'belirtilmedi';
    dozHesaplanabilir = false;
    engellemeNedeni = 'Yaş/kilo bilgisi eksik – doz hesaplanamadı';
    hekimeSorular.push(
      'Hastanın yaşı (ay/gün) ve güncel tartısı (kg) nedir? (Yaş ve kilo olmadan doz hesaplanamaz.)'
    );
  }

  // Gerçek kilo ile yaş uyumsuzluğu / P3 altı - P97 üstü anomali kontrolü
  let kiloAnomalisiVar = false;
  let kiloAnomaliMesaji: string | undefined;

  if (
    kiloKg !== null &&
    yasAy !== null &&
    (kiloKaynagi === 'SESTEN' || kiloKaynagi === 'FORMDAN')
  ) {
    const effectiveAge = duzeltilmisYasAy ?? yasAy;
    const whoRef = lookupWhoWeightReference(effectiveAge, cinsiyet);
    if (kiloKg < whoRef.p3) {
      kiloAnomalisiVar = true;
      kiloAnomaliMesaji = `Tartı (${kiloKg} kg), ${effectiveAge}. ay WHO P3 sınırının (${whoRef.p3} kg) altında! Yaş-kilo uyumsuzluğu veya büyüme geriliği açısından gerçek tartıyı teyit edin.`;
      hekimTeyidiNoktalari.push(kiloAnomaliMesaji);
    } else if (kiloKg > whoRef.p97) {
      kiloAnomalisiVar = true;
      kiloAnomaliMesaji = `Tartı (${kiloKg} kg), ${effectiveAge}. ay WHO P97 sınırının (${whoRef.p97} kg) üzerinde! İdeal kilo / maksimum doz sınırı açısından tartıyı teyit edin.`;
      hekimTeyidiNoktalari.push(kiloAnomaliMesaji);
    }
  }

  return {
    kiloKg,
    kiloKaynagi,
    moduleAKiloKaynagi,
    yasGun,
    yasAy,
    yasEtiketi,
    yasKaynagi,
    duzeltilmisYasAy,
    prematureMi,
    cinsiyet,
    whoP50Detay,
    sesKiloKg,
    formKiloKg,
    celiskiVar,
    celiskiMesaji,
    hekimSecimiGerekli,
    kiloAnomalisiVar,
    kiloAnomaliMesaji,
    tahminiKiloEngellendi,
    dozHesaplanabilir,
    engellemeNedeni,
    hekimTeyitZorunlu,
    hekimTeyidiNoktalari,
    hekimeSorular,
  };
}
