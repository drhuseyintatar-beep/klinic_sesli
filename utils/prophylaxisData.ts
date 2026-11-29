import prophylaxisJson from '../data/prophylaxis.json';

/**
 * PROFİLAKSİ VERİ KATMANI (`data/prophylaxis.json`)
 * D vitamini / elementer demir dozları KODDA YAZILMAZ; yalnızca bu dosyadan okunur.
 * `verified:false` (veya TEST_ONLY öğe) iken doz HESAPLANMAZ ve arayüzde "Veri doğrulanmadı" gösterilir.
 */

export const PROPHYLAXIS_UNVERIFIED_UI_TEXT = 'Veri doğrulanmadı';

export type IronCategory = 'term_no_anemia' | 'preterm_or_lbw' | 'anemia_treatment';
export type IronModeKind = 'fixed_mg_day' | 'mg_per_kg_day';

export interface ProphylaxisSource {
  name: string;
  edition: string;
  url: string;
}

export interface VitaminDAgeRule {
  minAgeDays: number;
  maxAgeDays: number;
  iuPerDayMin: number;
  iuPerDayMax: number;
}

export interface VitaminDItem {
  testOnly?: boolean;
  product: { label: string; iuPerDrop: number };
  ageRules: VitaminDAgeRule[];
}

export interface IronMode {
  id: string;
  mode: IronModeKind;
  appliesTo: IronCategory;
  active: boolean;
  minAgeDays: number;
  maxAgeDays: number;
  mgPerDay?: number;
  mgPerKgPerDay?: number;
  maxMgPerDay: number;
}

export interface IronItem {
  testOnly?: boolean;
  product: { label: string; concentrationMgPerMl: number; scaleStepMl: number };
  modes: IronMode[];
}

export interface ProphylaxisData {
  schemaVersion: number;
  verified: boolean;
  verifiedBy: string;
  verifiedAt: string;
  source: ProphylaxisSource;
  items: { vitaminD: VitaminDItem; iron: IronItem };
}

export interface ProphylaxisStatus {
  verified: boolean;
  usable: boolean;
  testOnly: boolean;
  message: string | null;
  sourceLabel: string;
}

const IRON_CATEGORIES: IronCategory[] = [
  'term_no_anemia',
  'preterm_or_lbw',
  'anemia_treatment',
];
const IRON_MODE_KINDS: IronModeKind[] = ['fixed_mg_day', 'mg_per_kg_day'];

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Şema doğrulaması: hata listesi döndürür (boş liste = şema geçerli). */
export function validateProphylaxisData(data: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(data)) return ['Kök nesne bulunamadı'];
  if (!isNum(data.schemaVersion)) errors.push('schemaVersion sayı olmalı');
  if (typeof data.verified !== 'boolean') errors.push('verified boolean olmalı');
  if (!isStr(data.verifiedBy)) errors.push('verifiedBy metin olmalı');
  if (!isStr(data.verifiedAt)) errors.push('verifiedAt metin olmalı');
  const src = data.source;
  if (!isObj(src) || !isStr(src.name) || !isStr(src.edition) || !isStr(src.url)) {
    errors.push('source{name,edition,url} eksik');
  }
  const items = data.items;
  if (!isObj(items)) {
    errors.push('items eksik');
    return errors;
  }

  const vd = items.vitaminD;
  if (!isObj(vd) || !isObj(vd.product) || !isNum(vd.product.iuPerDrop) || vd.product.iuPerDrop <= 0) {
    errors.push('items.vitaminD.product.iuPerDrop > 0 olmalı');
  }
  if (!isObj(vd) || !Array.isArray(vd.ageRules) || vd.ageRules.length === 0) {
    errors.push('items.vitaminD.ageRules boş olamaz');
  } else {
    (vd.ageRules as unknown[]).forEach((r, i) => {
      if (
        !isObj(r) ||
        !isNum(r.minAgeDays) ||
        !isNum(r.maxAgeDays) ||
        !isNum(r.iuPerDayMin) ||
        !isNum(r.iuPerDayMax) ||
        r.minAgeDays > r.maxAgeDays ||
        r.iuPerDayMin > r.iuPerDayMax ||
        r.iuPerDayMin <= 0
      ) {
        errors.push(`items.vitaminD.ageRules[${i}] geçersiz`);
      }
    });
  }

  const iron = items.iron;
  if (
    !isObj(iron) ||
    !isObj(iron.product) ||
    !isNum(iron.product.concentrationMgPerMl) ||
    iron.product.concentrationMgPerMl <= 0 ||
    !isNum(iron.product.scaleStepMl) ||
    iron.product.scaleStepMl <= 0
  ) {
    errors.push('items.iron.product.concentrationMgPerMl ve scaleStepMl > 0 olmalı');
  }
  if (!isObj(iron) || !Array.isArray(iron.modes) || iron.modes.length === 0) {
    errors.push('items.iron.modes boş olamaz');
  } else {
    (iron.modes as unknown[]).forEach((m, i) => {
      if (
        !isObj(m) ||
        !isStr(m.id) ||
        !IRON_MODE_KINDS.includes(m.mode as IronModeKind) ||
        !IRON_CATEGORIES.includes(m.appliesTo as IronCategory) ||
        typeof m.active !== 'boolean' ||
        !isNum(m.minAgeDays) ||
        !isNum(m.maxAgeDays) ||
        m.minAgeDays > m.maxAgeDays ||
        !isNum(m.maxMgPerDay) ||
        m.maxMgPerDay <= 0 ||
        (m.mode === 'fixed_mg_day' && !(isNum(m.mgPerDay) && m.mgPerDay > 0)) ||
        (m.mode === 'mg_per_kg_day' && !(isNum(m.mgPerKgPerDay) && m.mgPerKgPerDay > 0))
      ) {
        errors.push(`items.iron.modes[${i}] geçersiz`);
      }
    });
  }
  return errors;
}

let overrideData: ProphylaxisData | null = null;

/** YALNIZCA TESTLER İÇİN: doğrulanmış gibi davranan TEST_ONLY veri seti enjekte eder. */
export function setProphylaxisDataOverrideForTests(data: ProphylaxisData | null): void {
  overrideData = data;
}

export function getProphylaxisData(): ProphylaxisData {
  return overrideData ?? (prophylaxisJson as unknown as ProphylaxisData);
}

export function getProphylaxisStatus(
  data: ProphylaxisData = getProphylaxisData()
): ProphylaxisStatus {
  const overrideActive = overrideData !== null && data === overrideData;
  const sourceLabel = isObj(data?.source)
    ? `${data.source.name} (${data.source.edition})`
    : 'Kaynak belirtilmedi';
  const unverified = (message: string, testOnly = false): ProphylaxisStatus => ({
    verified: false,
    usable: false,
    testOnly,
    message: `${PROPHYLAXIS_UNVERIFIED_UI_TEXT} – ${message}`,
    sourceLabel,
  });

  const errors = validateProphylaxisData(data);
  if (errors.length > 0) {
    return unverified(`data/prophylaxis.json şema hatası: ${errors.join('; ')}`);
  }
  if (!data.verified) {
    return unverified(
      'data/prophylaxis.json içinde verified:false; profilaksi dozu hesaplanmadı.'
    );
  }
  if (
    !data.verifiedBy.trim() ||
    !data.verifiedAt.trim() ||
    !data.source.name.trim() ||
    !data.source.edition.trim() ||
    !data.source.url.trim()
  ) {
    return unverified('verifiedBy, verifiedAt ve source{name,edition,url} doldurulmalıdır.');
  }
  const hasTestOnly =
    Boolean(data.items.vitaminD.testOnly) ||
    Boolean(data.items.iron.testOnly) ||
    /TEST_ONLY/i.test(`${data.source.name} ${data.source.edition} ${data.source.url}`);
  if (hasTestOnly && !overrideActive) {
    return unverified(
      'TEST_ONLY örnek değerler gerçek doz olarak kullanılamaz; gerçek kaynaklı değerleri giriniz.',
      true
    );
  }
  return { verified: true, usable: true, testOnly: hasTestOnly, message: null, sourceLabel };
}
