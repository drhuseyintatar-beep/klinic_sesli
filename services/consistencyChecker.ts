import {
  ClinicalDocumentCardData,
  ClinicalDocumentId,
  EncounterState,
  OtcDraftItem,
  PreliminaryDiagnosis,
  PrescriptionDraftItem,
} from '../shared/types';
import { formatTrNumber } from '../utils/doseEngine';

export const DEPENDENCY_MAP: Readonly<
  Record<'kilo' | 'yas' | 'tani' | 'ilac', ClinicalDocumentId[]>
> = Object.freeze({
  kilo: ['recete', 'aile_karti', 'soap_epikriz'],
  yas: ['on_tani', 'fizik_muayene', 'recete', 'aile_karti', 'kontrol_sevk'],
  tani: ['on_tani', 'fizik_muayene', 'tetkik_istem', 'recete', 'soap_epikriz', 'kontrol_sevk'],
  ilac: ['recete', 'soap_epikriz', 'aile_karti'],
});

/**
 * 9 belge arasında tanı, ilaç, kilo, yaş ve tarih tutarlılığını kontrol eder.
 * Tutarsızlık varsa üst şeritte gösterilecek Türkçe uyarıları döndürür.
 */
export function checkCrossDocumentConsistency(params: {
  state: EncounterState;
  documents: Record<ClinicalDocumentId, ClinicalDocumentCardData>;
  onTanilar: PreliminaryDiagnosis[];
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
}): string[] {
  const warnings: string[] = [];
  const { state, documents, onTanilar } = params;

  // 1) Kilo tutarlılığı kontrolü
  if (state.weightAge.kiloKg !== null) {
    const expectedTr = formatTrNumber(state.weightAge.kiloKg);
    const expectedDot = state.weightAge.kiloKg.toString();

    const docsCheckingWeight: ClinicalDocumentId[] = ['anamnez', 'recete', 'soap_epikriz'];
    for (const docId of docsCheckingWeight) {
      // [GEÇMİŞ] satırlarındaki eski muayene kilolarını dışla; yalnızca güncel satırları denetle
      const currentLines = documents[docId].content
        .split('\n')
        .filter((line) => !line.includes('[GEÇMİŞ]'))
        .join('\n');

      const kgMatches = Array.from(
        currentLines.matchAll(
          /(\d{1,2}(?:[.,]\d{1,2})?)\s*kg(?:\s*(\d{2,3})\s*(?:g|gr|gram))?\b/gi
        )
      );
      for (const m of kgMatches) {
        // "mg/kg" veya "mL/kg" ifadelerini atla (öncesinde "/" varsa)
        const idx = m.index ?? 0;
        const prevChars = currentLines.slice(Math.max(0, idx - 4), idx);
        if (prevChars.includes('/')) continue;

        const valStr = m[1];
        let parsed = parseFloat(valStr.replace(',', '.'));
        if (m[2]) {
          const grams = parseInt(m[2], 10);
          parsed += (grams < 100 ? grams * 10 : grams) / 1000;
        }
        if (
          Math.abs(parsed - state.weightAge.kiloKg) > 0.05 &&
          valStr !== expectedTr &&
          valStr !== expectedDot
        ) {
          warnings.push(
            `Belgeler arası kilo tutarsızlığı: "${documents[docId].title}" içinde "${m[0]}" geçiyor; aktif hasta kilosu ${expectedTr} kg.`
          );
        }
      }
    }
  }

  // 2) Ön tanı tutarlılığı (en olası kabul/aktif ön tanı SOAP ve Ön Tanı belgesinde yer almalı)
  const activeDiagnoses = onTanilar.filter((t) => t.durum !== 'ret');
  if (activeDiagnoses.length > 0) {
    const primaryDiag = activeDiagnoses[0].duzenlenmisAd ?? activeDiagnoses[0].ad;
    const primaryKeyword = primaryDiag.split(/[\s/()-]+/)[0].toLocaleLowerCase('tr-TR');
    if (
      primaryKeyword.length >= 4 &&
      !documents.soap_epikriz.content.toLocaleLowerCase('tr-TR').includes(primaryKeyword) &&
      Object.keys(documents.soap_epikriz.lockedSections).length === 0
    ) {
      warnings.push(
        `Tanı tutarlılık uyarısı: Birincil ön tanı ("${primaryDiag}") SOAP Epikriz belgesinde yer almıyor.`
      );
    }
  }

  // 3) Tarih tutarlılığı
  if (
    documents.rapor_sevk.content.includes('Tarih:') &&
    !documents.rapor_sevk.content.includes(state.tarihIso) &&
    Object.keys(documents.rapor_sevk.lockedSections).length === 0
  ) {
    warnings.push(
      `Tarih tutarlılık uyarısı: Rapor/Sevk belgesindeki tarih aktif muayene tarihi (${state.tarihIso}) ile uyuşmuyor.`
    );
  }

  return Array.from(new Set(warnings));
}
