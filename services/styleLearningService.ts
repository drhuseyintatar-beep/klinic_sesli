import { globalAuditLog, ImmutableAuditLog } from '../shared/auditLog';
import { maskPii } from '../shared/piiMasker';

/**
 * ÖZELLİK 1 – HEKİM ÜSLUBU ÖĞRENME
 * Kimlik bilgisi KESİNLİKLE içermez; yalnızca biçim, kısaltma ve cümle uzunluğu kalıplarını tutar.
 * Klinik içeriği veya doz kurallarını asla değiştirmez.
 */
export interface StyleAbbreviationCandidate {
  fromPhrase: string;
  toAbbreviation: string;
  seenCount: number;
  active: boolean; // >=3 onaylı düzenlemeden sonra (veya hekim elle eklediğinde) aktifleşir
}

export interface DoctorStyleProfile {
  doctorId: string;
  learningEnabled: boolean;
  approvedEditCount: number;
  sentenceStyle: 'standart' | 'kisa_madde' | 'detayli';
  abbreviations: Record<string, StyleAbbreviationCandidate>;
  preferredSectionOrder: string[];
  frequentPhrases: string[];
  updatedAtIso: string;
}

const KNOWN_SAFE_MEDICAL_ABBREVIATIONS: Array<{
  longForm: string;
  shortForm: string;
}> = [
  { longForm: 'Genel durumu', shortForm: 'GD' },
  { longForm: 'Fizik muayene', shortForm: 'FM' },
  { longForm: 'Kapiller dolum zamanı', shortForm: 'KDZ' },
  { longForm: 'Oral rehidratasyon', shortForm: 'ORS' },
  { longForm: 'Akut otitis media', shortForm: 'AOM' },
  { longForm: 'İdrar yolu enfeksiyonu', shortForm: 'İYE' },
  { longForm: 'Üst solunum yolu enfeksiyonu', shortForm: 'ÜSYE' },
  { longForm: 'Anne sütü', shortForm: 'AS' },
  { longForm: 'Bağırsak sesleri', shortForm: 'BS' },
];

export class StyleProfileStore {
  private profile: DoctorStyleProfile;

  constructor(doctorId = 'DR_DEFAULT') {
    this.profile = {
      doctorId,
      learningEnabled: true,
      approvedEditCount: 0,
      sentenceStyle: 'standart',
      abbreviations: {},
      preferredSectionOrder: [],
      frequentPhrases: [],
      updatedAtIso: new Date().toISOString(),
    };
  }

  getProfile(): DoctorStyleProfile {
    return JSON.parse(JSON.stringify(this.profile)) as DoctorStyleProfile;
  }

  setLearningEnabled(enabled: boolean): void {
    this.profile.learningEnabled = enabled;
    this.profile.updatedAtIso = new Date().toISOString();
  }

  resetProfile(): void {
    this.profile = {
      doctorId: this.profile.doctorId,
      learningEnabled: this.profile.learningEnabled,
      approvedEditCount: 0,
      sentenceStyle: 'standart',
      abbreviations: {},
      preferredSectionOrder: [],
      frequentPhrases: [],
      updatedAtIso: new Date().toISOString(),
    };
  }

  updateManualProfile(patch: Partial<Pick<DoctorStyleProfile, 'sentenceStyle' | 'frequentPhrases' | 'preferredSectionOrder'>>): void {
    if (patch.sentenceStyle) this.profile.sentenceStyle = patch.sentenceStyle;
    if (patch.frequentPhrases) {
      // Maskeleme filtresi: üslup profiline kimlik sızmasını önle
      this.profile.frequentPhrases = patch.frequentPhrases.map(
        (p) => maskPii(p).maskedText
      );
    }
    if (patch.preferredSectionOrder) {
      this.profile.preferredSectionOrder = [...patch.preferredSectionOrder];
    }
    this.profile.updatedAtIso = new Date().toISOString();
  }

  recordDiffObservation(params: {
    observedAbbreviations: Array<{ fromPhrase: string; toAbbreviation: string }>;
    shorterSentencesPreferred: boolean;
  }): void {
    if (!this.profile.learningEnabled) return;
    this.profile.approvedEditCount += 1;

    for (const obs of params.observedAbbreviations) {
      const key = obs.fromPhrase.toLowerCase();
      const existing = this.profile.abbreviations[key];
      const nextCount = (existing?.seenCount ?? 0) + 1;
      this.profile.abbreviations[key] = {
        fromPhrase: obs.fromPhrase,
        toAbbreviation: obs.toAbbreviation,
        seenCount: nextCount,
        // 3 onaylı düzenlemede tekrarlanan kısaltma kalıbı otomatik aktifleşir
        active: nextCount >= 3 || Boolean(existing?.active),
      };
    }

    if (params.shorterSentencesPreferred && this.profile.approvedEditCount >= 3) {
      this.profile.sentenceStyle = 'kisa_madde';
    }

    this.profile.updatedAtIso = new Date().toISOString();
  }

  buildPromptDirective(): string {
    const activeAbbrs = Object.values(this.profile.abbreviations).filter(
      (a) => a.active
    );
    const parts: string[] = [];
    if (activeAbbrs.length > 0) {
      parts.push(
        `Tercih edilen kısaltmalar: ${activeAbbrs
          .map((a) => `"${a.fromPhrase}" -> "${a.toAbbreviation}"`)
          .join(', ')}`
      );
    }
    if (this.profile.sentenceStyle === 'kisa_madde') {
      parts.push('Kısa, öz ve madde işaretli klinik üslup kullan.');
    }
    return parts.join(' | ');
  }
}

export const defaultStyleProfileStore = new StyleProfileStore();

/**
 * AI taslağı ile hekimin onayladığı metin arasındaki farktan (diff) PII içermeyen üslup kalıplarını çıkarır.
 */
export function learnFromApprovedEdit(
  aiDraftRaw: string,
  approvedTextRaw: string,
  store: StyleProfileStore = defaultStyleProfileStore,
  audit: ImmutableAuditLog = globalAuditLog
): DoctorStyleProfile {
  if (!store.getProfile().learningEnabled) {
    return store.getProfile();
  }

  // Kimlik bilgisi sızmaması için önce maskele
  const aiMasked = maskPii(aiDraftRaw).maskedText;
  const approvedMasked = maskPii(approvedTextRaw).maskedText;

  const observedAbbreviations: Array<{
    fromPhrase: string;
    toAbbreviation: string;
  }> = [];

  for (const pair of KNOWN_SAFE_MEDICAL_ABBREVIATIONS) {
    const hadLongInAi = aiMasked.toLowerCase().includes(pair.longForm.toLowerCase());
    const longRemovedInApproved = !approvedMasked
      .toLowerCase()
      .includes(pair.longForm.toLowerCase());
    const shortAddedInApproved = new RegExp(`\\b${pair.shortForm}\\b`).test(
      approvedMasked
    );

    if (hadLongInAi && longRemovedInApproved && shortAddedInApproved) {
      observedAbbreviations.push({
        fromPhrase: pair.longForm,
        toAbbreviation: pair.shortForm,
      });
    }
  }

  const shorterSentencesPreferred = approvedMasked.length < aiMasked.length * 0.82;

  store.recordDiffObservation({
    observedAbbreviations,
    shorterSentencesPreferred,
  });

  const updated = store.getProfile();
  audit.append({
    action: 'STYLE_PROFILE_UPDATED',
    actor: updated.doctorId,
    summary: `Hekim üslup profili güncellendi (Onaylı düzenleme sayısı: ${updated.approvedEditCount}).`,
    details: {
      observedAbbreviationCount: observedAbbreviations.length,
      approvedEditCount: updated.approvedEditCount,
    },
  });

  return updated;
}

/**
 * Öğrenilen aktif kısaltmaları yeni taslak metnine güvenli biçimde uygular.
 * Doz sayılarını (mg/mL), ilaç adlarını ve klinik anlamı ASLA değiştirmez.
 */
export function applyStyleProfileToText(
  text: string,
  profile: DoctorStyleProfile
): string {
  if (!profile.learningEnabled) return text;
  let result = text;
  for (const abbr of Object.values(profile.abbreviations)) {
    if (!abbr.active) continue;
    const regex = new RegExp(abbr.fromPhrase, 'gi');
    result = result.replace(regex, abbr.toAbbreviation);
  }
  return result;
}
