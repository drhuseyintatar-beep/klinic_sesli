import formularyJson from '../data/formulary.json';
import otcFormularyJson from '../data/otc_formulary.json';
import redflagsJson from '../data/redflags.json';
import vaccineJson from '../data/vaccineSchedule.json';
import whoWeightJson from '../data/who_weight_p50.json';

export interface CachedStaticClinicalContext {
  cacheKey: string;
  createdAtIso: string;
  systemInstructionBase: string;
  formularyIds: string[];
  otcIds: string[];
  redFlagIds: string[];
  formularyVersion: string;
  otcVersion: string;
  whoVersion: string;
  vaccineVersion: string;
}

class ClientContextCache {
  private staticContext: CachedStaticClinicalContext | null = null;
  private precomputedPatientSummaries = new Map<string, string>();

  getStaticContext(): CachedStaticClinicalContext {
    if (this.staticContext) {
      return this.staticContext;
    }

    const formularyIds = formularyJson.ilaclar
      .filter((d) => !d.engelli)
      .map((d) => d.id);
    const otcIds = otcFormularyJson.urunler
      .filter((u) => !u.engelli && u.ruhsat_satis_durumu !== 'Doğrulanmadı')
      .map((u) => u.id);
    const redFlagIds = redflagsJson.kurallar.map((k) => k.id);

    this.staticContext = {
      cacheKey: `CTX-${formularyJson.surum}-${otcFormularyJson.surum}`,
      createdAtIso: new Date().toISOString(),
      systemInstructionBase: [
        'Sen PediScribe klinik karar destek asistanısın.',
        'KURALLAR:',
        '1) Yalnızca Türkçe hekim üslubu kullan.',
        '2) Dökümde veya formda OLMAYAN hiçbir klinik bulguyu, ölçümü veya öyküyü ASLA uydurma; eksikleri "Belirtilmedi" olarak bırak.',
        '3) Tanılar yalnızca "ön tanı"dır; kesin tanı dili kullanma.',
        '4) ASLA mg veya mL doz hesabı yapma; yalnızca formüler ID seç.',
      ].join('\n'),
      formularyIds,
      otcIds,
      redFlagIds,
      formularyVersion: formularyJson.surum,
      otcVersion: otcFormularyJson.surum,
      whoVersion: whoWeightJson.surum,
      vaccineVersion: vaccineJson.surum,
    };

    return this.staticContext;
  }

  setPrecomputedHistorySummary(patientId: string, summary: string): void {
    this.precomputedPatientSummaries.set(patientId, summary);
  }

  getPrecomputedHistorySummary(patientId: string): string | undefined {
    return this.precomputedPatientSummaries.get(patientId);
  }
}

export const clientContextCache = new ClientContextCache();
