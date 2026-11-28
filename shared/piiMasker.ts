import { PatientFormInput, TranscriptNormalization } from './types';

export interface PiiVault {
  tokenToOriginal: Record<string, string>;
  originalToToken: Record<string, string>;
}

export interface MaskPiiResult {
  maskedText: string;
  vault: PiiVault;
  maskedCount: number;
}

const MEDICATION_SPELLING_MAP: Array<{
  pattern: RegExp;
  normalized: string;
  reason: string;
}> = [
  {
    pattern: /\b(seftreakson|seftirakson|seftriyakson|seftrekson|ceftriakson)\b/gi,
    normalized: 'seftriakson',
    reason: 'İlaç adı yazım/telaffuz düzeltmesi (seftriakson)',
  },
  {
    pattern: /\b(amoklavin|ogmentin|augmentin\s*şurup|amoksisilin\s+klavulanik)\b/gi,
    normalized: 'amoksisilin-klavulanat',
    reason: 'Etkin madde standardizasyonu (amoksisilin-klavulanat)',
  },
  {
    pattern: /\b(azitro|azitromisin\s*şurup|zitromaks)\b/gi,
    normalized: 'azitromisin',
    reason: 'İlaç adı standardizasyonu (azitromisin)',
  },
  {
    pattern: /\b(ibuferon|ibufen|ibrüfen)\b/gi,
    normalized: 'ibuprofen',
    reason: 'İlaç adı yazım düzeltmesi (ibuprofen)',
  },
  {
    pattern: /\b(paresetamol|parasetemol)\b/gi,
    normalized: 'parasetamol',
    reason: 'İlaç adı yazım düzeltmesi (parasetamol)',
  },
  {
    pattern: /\b(loperamit|imodyum|imodium)\b/gi,
    normalized: 'loperamid',
    reason: 'Etkin madde standardizasyonu (loperamid)',
  },
  {
    pattern: /\b(lökösit|lokosit)\b/gi,
    normalized: 'lökosit',
    reason: 'Tıbbi terim yazım düzeltmesi (lökosit)',
  },
  {
    pattern: /\b(takip\s+ne|takipni)\b/gi,
    normalized: 'takipne',
    reason: 'Pediatrik solunum terimi düzeltmesi (takipne)',
  },
  {
    pattern: /\b(retraksyon|retraksıyon)\b/gi,
    normalized: 'retraksiyon',
    reason: 'Pediatrik solunum terimi düzeltmesi (retraksiyon)',
  },
  {
    pattern: /\b(otöre|oto\s+re)\b/gi,
    normalized: 'otore',
    reason: 'KBB/pediatrik terim düzeltmesi (otore)',
  },
  {
    pattern: /\b(kapiler\s+dolum|kapiller\s+dolumu)\b/gi,
    normalized: 'kapiller dolum',
    reason: 'Dolaşım muayene terimi standardizasyonu (kapiller dolum)',
  },
];

/**
 * Ses dökümündeki ilaç ve klinik terim yazım/telaffuz hatalarını normalize eder
 * ve yapılan düzeltmeleri "Hekim Teyidi Gereken Noktalar" için döndürür.
 */
export function normalizeClinicalTranscript(rawText: string): {
  normalizedText: string;
  normalizations: TranscriptNormalization[];
} {
  let text = rawText || '';
  const normalizations: TranscriptNormalization[] = [];

  for (const rule of MEDICATION_SPELLING_MAP) {
    text = text.replace(rule.pattern, (matched) => {
      if (matched.toLowerCase() !== rule.normalized.toLowerCase()) {
        const alreadyRecorded = normalizations.some(
          (n) =>
            n.original.toLowerCase() === matched.toLowerCase() &&
            n.normalized === rule.normalized
        );
        if (!alreadyRecorded) {
          normalizations.push({
            original: matched,
            normalized: rule.normalized,
            reason: rule.reason,
          });
        }
      }
      return rule.normalized;
    });
  }

  return { normalizedText: text, normalizations };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Sprint 1–5 Kimlik Maskeleme (Sıfır Sızıntı):
 * Model çağrısından ÖNCE TC Kimlik No, telefon, e-posta, adres, protokol no,
 * hasta/veli ad-soyad ve doğum tarihini geri dönüşümlü tokenlarla maskeler.
 */
export function maskPii(
  inputText: string,
  formContext?: Partial<PatientFormInput>
): MaskPiiResult {
  const vault: PiiVault = {
    tokenToOriginal: {},
    originalToToken: {},
  };
  let counter = 0;

  const registerToken = (category: string, rawValue: string): string => {
    const trimmed = rawValue.trim();
    if (!trimmed) return rawValue;
    if (vault.originalToToken[trimmed]) {
      return vault.originalToToken[trimmed];
    }
    counter += 1;
    const token = `[MASK_${category}_${counter}]`;
    vault.tokenToOriginal[token] = trimmed;
    vault.originalToToken[trimmed] = token;
    return token;
  };

  let masked = inputText || '';

  // 1) Formda bilinen açık kimlik alanlarını önce maskele
  const explicitFields: Array<{ category: string; value?: string }> = [
    { category: 'TCKN', value: formContext?.tcKimlikNo },
    { category: 'TEL', value: formContext?.telefon },
    { category: 'EPOSTA', value: formContext?.eposta },
    { category: 'PROTOKOL', value: formContext?.protokolNo },
    { category: 'ADRES', value: formContext?.adres },
    { category: 'DOGUM_TARIHI', value: formContext?.dogumTarihi },
    { category: 'HASTA_AD', value: formContext?.adSoyad },
    { category: 'VELI_AD', value: formContext?.veliAdSoyad },
  ];

  for (const field of explicitFields) {
    if (field.value && field.value.trim().length >= 2) {
      const val = field.value.trim();
      const pattern = new RegExp(escapeRegExp(val), 'gi');
      masked = masked.replace(pattern, (match) => registerToken(field.category, match));
      // Ad ve soyadı ayrı kelimeler olarak da geçiyorsa (>=3 harf) maskele
      if (field.category === 'HASTA_AD' || field.category === 'VELI_AD') {
        const parts = val.split(/\s+/).filter((p) => p.length >= 3);
        for (const part of parts) {
          const partRegex = new RegExp(`\\b${escapeRegExp(part)}\\b`, 'gi');
          masked = masked.replace(partRegex, (m) => registerToken(field.category, m));
        }
      }
    }
  }

  // 2) E-posta adresleri
  masked = masked.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    (m) => registerToken('EPOSTA', m)
  );

  // 3) 11 haneli TC Kimlik No
  masked = masked.replace(/\b[1-9]\d{10}\b/g, (m) => registerToken('TCKN', m));

  // 4) Türkiye telefon numaraları (+90 5xx..., 05xx xxx xx xx, (05xx)...)
  masked = masked.replace(
    /(?:\+90[\s-]?)?\(?0?5\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}\b/g,
    (m) => registerToken('TEL', m)
  );

  // 5) Protokol / Dosya numaraları
  masked = masked.replace(
    /\b(?:PRT|PROTOKOL|DOSYA|HST)[-\s:#]*\d{4,12}\b/gi,
    (m) => registerToken('PROTOKOL', m)
  );

  // 6) Doğum tarihi / tam tarih formatları (GG.AA.YYYY veya GG/AA/YYYY doğum bağlamında)
  masked = masked.replace(
    /(?:doğum\s*tarihi|d\.t\.|doğumlu)\s*[:=-]?\s*(\d{1,2}[./-]\d{1,2}[./-]\d{4})/gi,
    (full, datePart) => full.replace(datePart, registerToken('DOGUM_TARIHI', datePart))
  );

  // 7) Adres kalıpları (Mahallesi, Sokak, Caddesi, No: X Daire: Y)
  masked = masked.replace(
    /\b[A-ZÇĞİÖŞÜa-zçğıöşü0-9]+\s+(?:Mahallesi|Mah\.|Caddesi|Cad\.|Sokak|Sok\.)[^.,;\n]{0,45}/g,
    (m) => registerToken('ADRES', m)
  );

  // 8) Döküm içinde geçen hasta/veli isim kalıpları ("Hasta adı Ahmet Yılmaz", "Anne Ayşe Yılmaz", "Bebek Zeynep Kaya")
  masked = masked.replace(
    /\b(Hasta(?:\s+adı)?|Anne(?:\s+adı)?|Baba(?:\s+adı)?|Veli(?:\s+adı)?|Bebek)\s*[:=-]?\s*([A-ZÇĞİÖŞÜ][a-zçğıöşü]{2,}(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]{2,}){0,2})/g,
    (_full, prefix: string, namePart: string) => {
      // Klinik kelimeleri yanlışlıkla isim sanma
      const nonNames = ['Genel', 'Durumu', 'Ateş', 'İshal', 'Mukuslu', 'Kusma', 'Normal'];
      if (nonNames.some((w) => namePart.startsWith(w))) {
        return _full;
      }
      return `${prefix}: ${registerToken('ISIM', namePart)}`;
    }
  );

  return {
    maskedText: masked,
    vault,
    maskedCount: counter,
  };
}

/**
 * Model yanıtındaki maske tokenlarını yerel olarak orijinal kimlik bilgileriyle geri değiştirir.
 */
export function unmaskPii(maskedOutput: string, vault: PiiVault): string {
  if (!maskedOutput) return maskedOutput;
  let restored = maskedOutput;
  for (const [token, original] of Object.entries(vault.tokenToOriginal)) {
    restored = restored.split(token).join(original);
  }
  return restored;
}

/**
 * Form nesnesini model çağrısına göndermeden önce kimlik alanlarından arındırır.
 */
export function sanitizePatientFormForModel(
  form: PatientFormInput
): Omit<
  PatientFormInput,
  'adSoyad' | 'tcKimlikNo' | 'telefon' | 'eposta' | 'adres' | 'veliAdSoyad' | 'protokolNo' | 'dogumTarihi'
> {
  const {
    adSoyad: _a,
    tcKimlikNo: _t,
    telefon: _p,
    eposta: _e,
    adres: _ad,
    veliAdSoyad: _v,
    protokolNo: _pr,
    dogumTarihi: _dt,
    ...clinicalOnly
  } = form;
  return clinicalOnly;
}

/**
 * Sıfır sızıntı doğrulaması (testler ve çalışma zamanı güvenlik duvarı için).
 */
export function assertZeroPiiLeak(
  outboundPayload: string,
  sensitiveValues: Array<string | undefined> = []
): { safe: boolean; leaked: string[] } {
  const leaked: string[] = [];
  for (const val of sensitiveValues) {
    if (!val || val.trim().length < 3) continue;
    if (outboundPayload.toLocaleLowerCase('tr-TR').includes(val.trim().toLocaleLowerCase('tr-TR'))) {
      leaked.push(val.trim());
    }
  }
  // Maskelenmemiş 11 haneli TCKN kontrolü
  if (/\b[1-9]\d{10}\b/.test(outboundPayload)) {
    leaked.push('UNMASKED_TCKN');
  }
  // Maskelenmemiş Türkiye telefon numarası kontrolü
  if (/(?:\+90[\s-]?)?\(?0?5\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}\b/.test(outboundPayload)) {
    leaked.push('UNMASKED_PHONE');
  }
  // Maskelenmemiş e-posta adresi kontrolü
  if (/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(outboundPayload)) {
    leaked.push('UNMASKED_EMAIL');
  }
  // Maskelenmemiş açık hasta / veli ad-soyad kalıbı kontrolü (örn. "Hasta adı Ahmet Yılmaz", "Bebek Demir")
  const explicitNameMatch = outboundPayload.match(
    /\b(?:Hasta(?:\s+adı)?|Ad\s*Soyad|Anne(?:\s+adı)?|Baba(?:\s+adı)?|Veli(?:\s+adı)?|Bebek)\s*[:=-]?\s*(?!\[MASK_)([A-ZÇĞİÖŞÜ][a-zçğıöşü]{2,}(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]{2,})+)/
  );
  if (explicitNameMatch) {
    const candidate = explicitNameMatch[1];
    const clinicalWords = ['Genel', 'Durumu', 'Ateş', 'İshal', 'Mukuslu', 'Kusma', 'Normal', 'Sağlam', 'İzlem'];
    if (!clinicalWords.some((w) => candidate.startsWith(w))) {
      leaked.push('UNMASKED_PATIENT_NAME');
    }
  }
  return { safe: leaked.length === 0, leaked };
}
