import { globalAuditLog, ImmutableAuditLog } from '../shared/auditLog';
import { maskPii } from '../shared/piiMasker';
import {
  ClinicalDocumentId,
  ClinicalPackageResult,
  PreliminaryDiagnosis,
} from '../shared/types';
import { formatTrNumber } from '../utils/doseEngine';
import {
  editDocumentContentByDoctor,
  syncDiagnosesToSoap,
  updatePackageWeightAndRecalculate,
} from './clinicalPackageOrchestrator';

export interface VoiceCommandIntent {
  rawMaskedCommand: string;
  belge: ClinicalDocumentId | 'tum_paket' | null;
  bolum: string;
  islem:
    | 'ekle'
    | 'sil'
    | 'degistir'
    | 'yeniden_yaz'
    | 'kilo_guncelle'
    | 'belirsiz'
    | 'doz_dogrudan_engellendi';
  deger: string;
  sayisalDeger?: number;
  belirsizMi: boolean;
  hekimeTekSoru?: string;
  engellendiMi: boolean;
  engelNedeni?: string;
  onizlemeOnce: string;
  onizlemeSonra: string;
}

export class VoiceCommandUndoStack {
  private snapshots: ClinicalPackageResult[] = [];

  push(snapshot: ClinicalPackageResult): void {
    this.snapshots.push(snapshot);
    if (this.snapshots.length > 15) {
      this.snapshots.shift();
    }
  }

  pop(): ClinicalPackageResult | undefined {
    return this.snapshots.pop();
  }

  canUndo(): boolean {
    return this.snapshots.length > 0;
  }
}

export const defaultVoiceUndoStack = new VoiceCommandUndoStack();

/**
 * ÖZELLİK 2 – SES KOMUTUYLA DÜZENLEME
 * Komutu maskeler, niyeti sınıflandırır ve uygulamadan önce Önce/Sonra önizlemesi üretir.
 * Doz sayısının sesle doğrudan yazılmasına izin vermez! Belirsiz komutta tahmin etmez, tek soru sorar.
 */
export function parseVoiceEditCommand(
  rawSpokenCommand: string,
  pkg: ClinicalPackageResult
): VoiceCommandIntent {
  const { maskedText } = maskPii(rawSpokenCommand, pkg.state.form);
  const lower = maskedText.trim().toLowerCase();

  // 1) Güvenlik Kuralı: Ses komutuyla doğrudan mg/mL doz sayısı yazdırmayı ENGELLE!
  if (
    /\b(dozunu|dozu|şurubu|süspansiyonu)\b/.test(lower) &&
    /\b\d+(?:[.,]\d+)?\s*(?:mg|ml|ölçek)\b/.test(lower)
  ) {
    return {
      rawMaskedCommand: maskedText,
      belge: 'recete',
      bolum: 'Reçete Doz Güvenliği',
      islem: 'doz_dogrudan_engellendi',
      deger: maskedText,
      belirsizMi: false,
      engellendiMi: true,
      engelNedeni:
        'Güvenlik kuralı gereği ilaç doz sayısı ses komutuyla doğrudan yazılamaz. Lütfen kiloyu güncelleyin (doz motoru otomatik hesaplar) veya reçete kaleminde "Elle düzenle" seçeneğini kullanın ("Elle düzenlendi" etiketiyle kaydedilir).',
      onizlemeOnce: pkg.documents.recete.content,
      onizlemeSonra: pkg.documents.recete.content,
    };
  }

  // 2) Kilo güncelleme komutu ("kiloyu 6,8 yap", "tartıyı 7,2 kg yap")
  const kiloMatch = lower.match(
    /(?:kiloyu|tartıyı|kilosunu)\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:kg|kilo)?\s*(?:yap|olarak\s*değiştir|güncelle)?/
  );
  if (kiloMatch) {
    const newKg = parseFloat(kiloMatch[1].replace(',', '.'));
    const oldKgStr =
      pkg.state.weightAge.kiloKg !== null
        ? `${formatTrNumber(pkg.state.weightAge.kiloKg)} kg`
        : 'Belirtilmedi';
    const newKgStr = `${formatTrNumber(newKg)} kg`;

    return {
      rawMaskedCommand: maskedText,
      belge: 'tum_paket',
      bolum: 'Hasta Tartısı & Doz Motoru',
      islem: 'kilo_guncelle',
      deger: newKgStr,
      sayisalDeger: newKg,
      belirsizMi: false,
      engellendiMi: false,
      onizlemeOnce: `Mevcut Kilo: ${oldKgStr} → Mevcut Reçete A/B dozları (${oldKgStr} üzerinden)`,
      onizlemeSonra: `Yeni Kilo: ${newKgStr} → Tüm Reçete A ve B dozları ${newKgStr} üzerinden deterministik doz motoruyla yeniden hesaplanacak`,
    };
  }

  // 3) Ateş güncelleme komutu ("ateşi 38,5 yap")
  const atesMatch = lower.match(
    /ateş(?:i|ini)?\s*(\d{2}(?:[.,]\d)?)\s*(?:derece|°c)?\s*(?:yap|ekle|yaz|güncelle)/
  );
  if (atesMatch) {
    const val = `${atesMatch[1].replace('.', ',')} °C`;
    const prevFm = pkg.documents.fizik_muayene.content;
    const nextFm = `${prevFm}\nSes Komutu Güncellemesi – Vücut Sıcaklığı (Ateş): ${val} [F]`;
    return {
      rawMaskedCommand: maskedText,
      belge: 'fizik_muayene',
      bolum: 'Vital Bulgular – Ateş',
      islem: 'degistir',
      deger: val,
      sayisalDeger: parseFloat(atesMatch[1].replace(',', '.')),
      belirsizMi: false,
      engellendiMi: false,
      onizlemeOnce: prevFm,
      onizlemeSonra: nextFm,
    };
  }

  // 4) Anamneze ekleme komutu ("otit öyküsünü anamneze ekle" veya "... anamneze ekle")
  const anamnezAddMatch = maskedText.match(
    /^(.+?)\s+(?:anamneze|öyküye)\s+ekle\.?$/i
  );
  if (anamnezAddMatch) {
    const addition = anamnezAddMatch[1].trim();
    const prev = pkg.documents.anamnez.content;
    const next = `${prev}\nEk Anamnez Notu: ${addition} [F]`;
    return {
      rawMaskedCommand: maskedText,
      belge: 'anamnez',
      bolum: 'Öykü',
      islem: 'ekle',
      deger: addition,
      belirsizMi: false,
      engellendiMi: false,
      onizlemeOnce: prev,
      onizlemeSonra: next,
    };
  }

  // 5) Ayırıcı tanıya / ön tanıya ekleme ("ayırıcı tanıya X ekle")
  const taniAddMatch = maskedText.match(
    /(?:ayırıcı\s+tanıya|ön\s+tanıya|tanılara)\s+(.+?)\s+ekle\.?$/i
  );
  if (taniAddMatch) {
    const newDiagName = taniAddMatch[1].trim();
    const prev = pkg.documents.on_tani.content;
    const next = `${prev}\nHekim Ek Ön Tanısı: ${newDiagName} (Ön Tanı) [F]`;
    return {
      rawMaskedCommand: maskedText,
      belge: 'on_tani',
      bolum: 'Ön Tanı Listesi',
      islem: 'ekle',
      deger: newDiagName,
      belirsizMi: false,
      engellendiMi: false,
      onizlemeOnce: prev,
      onizlemeSonra: next,
    };
  }

  // 6) Belirsiz komut -> tahmin etme, hekime tek net soru sor!
  return {
    rawMaskedCommand: maskedText,
    belge: null,
    bolum: 'Belirsiz',
    islem: 'belirsiz',
    deger: maskedText,
    belirsizMi: true,
    hekimeTekSoru:
      'Bu ses komutunun hangi belgeye ve bölüme uygulanmasını istersiniz? (Örn. "otit öyküsünü anamneze ekle" veya "kiloyu 6,8 yap")',
    engellendiMi: false,
    onizlemeOnce: '',
    onizlemeSonra: '',
  };
}

/**
 * Hekim önizlemede "Uygula" dediğinde değişikliği uygular, geri alma (Undo) yığınına kaydeder
 * ve silinemez değişiklik kaydına yazar.
 */
export function applyConfirmedVoiceCommand(params: {
  intent: VoiceCommandIntent;
  pkg: ClinicalPackageResult;
  doctorName?: string;
  undoStack?: VoiceCommandUndoStack;
  audit?: ImmutableAuditLog;
}): ClinicalPackageResult {
  const { intent, pkg } = params;
  const actor = params.doctorName ?? 'Sorumlu Hekim';
  const undoStack = params.undoStack ?? defaultVoiceUndoStack;
  const audit = params.audit ?? globalAuditLog;

  if (intent.engellendiMi || intent.belirsizMi) {
    return pkg;
  }

  undoStack.push(pkg);

  if (intent.islem === 'kilo_guncelle' && typeof intent.sayisalDeger === 'number') {
    const updated = updatePackageWeightAndRecalculate({
      pkg,
      newWeightKg: intent.sayisalDeger,
      doctorName: actor,
      audit,
    });
    audit.append({
      action: 'VOICE_COMMAND_APPLIED',
      actor,
      summary: `Ses komutu uygulandı: "${intent.rawMaskedCommand}" → Kilo ${intent.deger} yapıldı ve dozlar yeniden hesaplandı.`,
    });
    return updated;
  }

  if (intent.belge === 'on_tani' && intent.islem === 'ekle') {
    const newDiag: PreliminaryDiagnosis = {
      id: `diag_voice_${Date.now()}`,
      ad: `${intent.deger} (Hekim Ön Tanısı)`,
      icd10: 'R69',
      olasilik: 'orta',
      destekleyen_bulgular: ['Hekim ses komutuyla eklendi'],
      celisen_veya_eksik_bulgular: ['Belirtilmedi'],
      ayirici_tanida_dislanmasi_gerekenler: [],
      durum: 'kabul',
    };
    const nextDiags = [...pkg.moduleA.on_tanilar, newDiag].slice(0, 5);
    const synced = syncDiagnosesToSoap({
      pkg,
      updatedDiagnoses: nextDiags,
      audit,
    });
    audit.append({
      action: 'VOICE_COMMAND_APPLIED',
      actor,
      documentId: 'on_tani',
      summary: `Ses komutuyla ön tanı eklendi: "${intent.deger}".`,
    });
    return synced;
  }

  if (intent.belge && intent.belge !== 'tum_paket') {
    const edited = editDocumentContentByDoctor({
      pkg,
      docId: intent.belge,
      newContent: intent.onizlemeSonra,
      doctorName: actor,
      audit,
    });
    audit.append({
      action: 'VOICE_COMMAND_APPLIED',
      actor,
      documentId: intent.belge,
      summary: `Ses komutu uygulandı (${intent.belge}): "${intent.rawMaskedCommand}".`,
    });
    return edited;
  }

  return pkg;
}
