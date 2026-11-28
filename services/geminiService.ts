import { EU_VERTEX_AI_CONFIG, MODEL_TIERS, ModelTierSpec } from '../config/modelConfig';
import {
  assertZeroPiiLeak,
  maskPii,
  PiiVault,
  sanitizePatientFormForModel,
  unmaskPii,
} from '../shared/piiMasker';
import { PatientFormInput } from '../shared/types';
import { clientContextCache } from './contextCache';

export interface JsonSchemaFieldSpec {
  requiredKeys: string[];
  validate?: (parsed: unknown) => boolean;
}

export interface GeminiStructuredRequest<T> {
  taskName: string;
  tier: 'fast' | 'reasoning';
  rawPrompt: string;
  formContext?: PatientFormInput;
  styleDirective?: string;
  schema: JsonSchemaFieldSpec;
  localDeterministicBuilder: (maskedPrompt: string) => T;
}

export interface GeminiStructuredResponse<T> {
  ok: boolean;
  data?: T;
  errorMessageTr?: string;
  modelUsed: string;
  usedFastFallback: boolean;
  retriedInvalidJson: boolean;
  maskedOutboundPreview: string;
  latencyMs: number;
}

export type CustomModelTransport = (params: {
  endpointUrl: string;
  headers: Record<string, string>;
  modelName: string;
  maskedPrompt: string;
  systemInstruction: string;
  temperature: number;
  maxOutputTokens: number;
  thinkingBudget: number;
  attempt: number;
}) => Promise<string>;

let customTransportOverride: CustomModelTransport | null = null;
let proxyBaseUrlOverride: string | null = null;

export function setCustomModelTransportForTesting(
  transport: CustomModelTransport | null
): void {
  customTransportOverride = transport;
}

/**
 * Güvenli AB (`europe-west1`) Backend Proxy adresini yapılandırır.
 * İstemcide hiçbir GCP/Vertex AI anahtarı tutulmaz!
 */
export function setBackendProxyBaseUrl(baseUrl: string | null): void {
  proxyBaseUrlOverride = baseUrl ? baseUrl.replace(/\/+$/, '') : null;
}

function deepUnmaskObject<T>(obj: T, vault: PiiVault): T {
  if (typeof obj === 'string') {
    return unmaskPii(obj, vault) as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => deepUnmaskObject(item, vault)) as unknown as T;
  }
  if (obj !== null && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = deepUnmaskObject(v, vault);
    }
    return out as T;
  }
  return obj;
}

function validateAgainstSchema(
  parsed: unknown,
  schema: JsonSchemaFieldSpec
): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  for (const key of schema.requiredKeys) {
    if (!(key in record) || record[key] === undefined) {
      return false;
    }
  }
  if (schema.validate && !schema.validate(parsed)) {
    return false;
  }
  return true;
}

async function callWithTimeout<R>(
  promiseFactory: () => Promise<R>,
  timeoutMs: number
): Promise<{ timedOut: boolean; value?: R }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    });
    const resultPromise = promiseFactory().then((value) => ({
      timedOut: false as const,
      value,
    }));
    return await Promise.race([resultPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Mevcut geminiService.ts mimarisi (v1beta, AB Vertex AI sıfır saklama,
 * temperature 0.2, birincil + hızlı yedek model, maskeleme duvarı,
 * JSON response schema doğrulaması ve bozuk JSON'da 1 yeniden deneme).
 */
export async function generateStructuredClinicalJson<T>(
  req: GeminiStructuredRequest<T>
): Promise<GeminiStructuredResponse<T>> {
  const startMs = performance.now();

  // 1) Model çağrısından ÖNCE zorunlu kimlik maskelemesi!
  const sanitizedFormJson = req.formContext
    ? JSON.stringify(sanitizePatientFormForModel(req.formContext))
    : '{}';
  const combinedRaw = `${req.rawPrompt}\nFORM_OZETI:${sanitizedFormJson}`;
  const { maskedText, vault } = maskPii(combinedRaw, req.formContext);

  // Çalışma zamanı sıfır sızıntı kontrolü
  const leakCheck = assertZeroPiiLeak(maskedText, [
    req.formContext?.adSoyad,
    req.formContext?.tcKimlikNo,
    req.formContext?.telefon,
    req.formContext?.eposta,
    req.formContext?.adres,
    req.formContext?.veliAdSoyad,
  ]);
  if (!leakCheck.safe) {
    return {
      ok: false,
      errorMessageTr:
        'Güvenlik duvarı uyarısı: Kimlik maskeleme doğrulaması başarısız olduğu için dış model çağrısı durduruldu.',
      modelUsed: 'blocked_by_pii_firewall',
      usedFastFallback: false,
      retriedInvalidJson: false,
      maskedOutboundPreview: maskedText,
      latencyMs: Math.round(performance.now() - startMs),
    };
  }

  const cachedCtx = clientContextCache.getStaticContext();
  const systemInstruction = req.styleDirective
    ? `${cachedCtx.systemInstructionBase}\nHEKİM ÜSLUP YÖNERGESİ (yalnızca biçim/kısaltma, klinik içerik ve doz değişmez): ${req.styleDirective}`
    : cachedCtx.systemInstructionBase;

  let activeSpec: ModelTierSpec = MODEL_TIERS[req.tier];
  let usedFastFallback = false;
  let retriedInvalidJson = false;

  const invokeModelOnce = async (
    spec: ModelTierSpec,
    attempt: number
  ): Promise<string> => {
    const endpointUrl = `${EU_VERTEX_AI_CONFIG.endpointBaseUrl}/${spec.modelName}:generateContent`;
    const headers: Record<string, string> = {
      ...EU_VERTEX_AI_CONFIG.mandatoryHeaders,
      'X-Vertex-Context-Cache-Key': cachedCtx.cacheKey,
    };

    if (customTransportOverride) {
      return customTransportOverride({
        endpointUrl,
        headers,
        modelName: spec.modelName,
        maskedPrompt: maskedText,
        systemInstruction,
        temperature: EU_VERTEX_AI_CONFIG.defaultTemperature,
        maxOutputTokens: spec.maxOutputTokens,
        thinkingBudget: spec.thinkingBudget,
        attempt,
      });
    }

    const configuredProxyUrl =
      proxyBaseUrlOverride ??
      (typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: Record<string, string> }).env
        ?.VITE_BACKEND_PROXY_URL
        ? (import.meta as unknown as { env: Record<string, string> }).env
            .VITE_BACKEND_PROXY_URL
        : null);

    if (configuredProxyUrl !== null) {
      const proxyResp = await fetch(
        `${configuredProxyUrl}/api/clinical/generate`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Vertex-Context-Cache-Key': cachedCtx.cacheKey,
          },
          body: JSON.stringify({
            tier: spec.id === 'reasoning' ? 'reasoning' : 'fast',
            maskedPrompt: maskedText,
            systemInstruction,
            cacheKey: cachedCtx.cacheKey,
          }),
        }
      );

      if (!proxyResp.ok) {
        const errBody = (await proxyResp.json().catch(() => ({}))) as {
          messageTr?: string;
        };
        throw new Error(
          errBody.messageTr || `AB Proxy HTTP ${proxyResp.status}`
        );
      }

      const proxyJson = (await proxyResp.json()) as {
        ok: boolean;
        text: string;
        modelUsed?: string;
        usedFastFallback?: boolean;
      };
      if (proxyJson.usedFastFallback) {
        usedFastFallback = true;
        activeSpec = MODEL_TIERS.fallbackFast;
      }
      return proxyJson.text ?? '';
    }

    // Yerel deterministik klinik motor (çevrimdışı / yerel geliştirme yedeği — istemcide API anahtarı bulunmaz)
    const built = req.localDeterministicBuilder(maskedText);
    return JSON.stringify(built);
  };

  try {
    // Maksimum 1 yeniden deneme (toplam 2 deneme: attempt 0 ve bozuk JSON ise attempt 1)
    for (let attempt = 0; attempt <= EU_VERTEX_AI_CONFIG.maxJsonRetries; attempt++) {
      const timed = await callWithTimeout(
        () => invokeModelOnce(activeSpec, attempt),
        EU_VERTEX_AI_CONFIG.timeoutBeforeFastFallbackMs
      );

      let rawJsonString: string;
      if (timed.timedOut) {
        // 10 sn aşıldı -> otomatik hızlı yedek modele geç!
        usedFastFallback = true;
        activeSpec = MODEL_TIERS.fallbackFast;
        rawJsonString = await invokeModelOnce(activeSpec, attempt);
      } else {
        rawJsonString = timed.value ?? '';
      }

      try {
        const parsed = JSON.parse(rawJsonString);
        if (validateAgainstSchema(parsed, req.schema)) {
          const unmasked = deepUnmaskObject(parsed as T, vault);
          return {
            ok: true,
            data: unmasked,
            modelUsed: activeSpec.modelName,
            usedFastFallback,
            retriedInvalidJson,
            maskedOutboundPreview: maskedText,
            latencyMs: Math.round(performance.now() - startMs),
          };
        }
        // Şema doğrulaması başarısız
        if (attempt < EU_VERTEX_AI_CONFIG.maxJsonRetries) {
          retriedInvalidJson = true;
          continue;
        }
      } catch {
        // Bozuk JSON -> 1 kez yeniden dene
        if (attempt < EU_VERTEX_AI_CONFIG.maxJsonRetries) {
          retriedInvalidJson = true;
          continue;
        }
      }
    }

    return {
      ok: false,
      errorMessageTr:
        'Yapay zekâ yanıtı beklenen klinik şema formatında doğrulanamadı (1 kez yeniden denendi). Lütfen tekrar deneyin veya alanları elle düzenleyin.',
      modelUsed: activeSpec.modelName,
      usedFastFallback,
      retriedInvalidJson: true,
      maskedOutboundPreview: maskedText,
      latencyMs: Math.round(performance.now() - startMs),
    };
  } catch (err) {
    // Birincil model hata verdiyse yedek modeli dene
    if (activeSpec.id !== 'fallbackFast') {
      try {
        usedFastFallback = true;
        activeSpec = MODEL_TIERS.fallbackFast;
        const backupRaw = await invokeModelOnce(activeSpec, 1);
        const backupParsed = JSON.parse(backupRaw);
        if (validateAgainstSchema(backupParsed, req.schema)) {
          return {
            ok: true,
            data: deepUnmaskObject(backupParsed as T, vault),
            modelUsed: activeSpec.modelName,
            usedFastFallback: true,
            retriedInvalidJson,
            maskedOutboundPreview: maskedText,
            latencyMs: Math.round(performance.now() - startMs),
          };
        }
      } catch {
        // Yedek model de başarısızsa aşağıda Türkçe hata mesajı dön
      }
    }

    const detail = err instanceof Error ? err.message : 'Bilinmeyen bağlantı hatası';
    return {
      ok: false,
      errorMessageTr: `Klinik analiz servisine ulaşılamadı (${detail}). Uygulama güvenli modda çalışmaya devam ediyor; alanları elle doldurabilir veya yeniden deneyebilirsiniz.`,
      modelUsed: activeSpec.modelName,
      usedFastFallback,
      retriedInvalidJson,
      maskedOutboundPreview: maskedText,
      latencyMs: Math.round(performance.now() - startMs),
    };
  }
}
