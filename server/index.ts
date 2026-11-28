import crypto from 'node:crypto';
import express, { Request, Response, NextFunction } from 'express';
import { GoogleAuth } from 'google-auth-library';
import {
  EU_VERTEX_AI_CONFIG,
  MODEL_TIERS,
  ModelTierSpec,
} from '../config/modelConfig';
import { createAuditLog, ImmutableAuditLog } from '../shared/auditLog';
import {
  assertZeroPiiLeak,
  normalizeClinicalTranscript,
} from '../shared/piiMasker';

export const ALLOWED_VERTEX_REGION = 'europe-west1' as const;

export interface VertexUpstreamCallParams {
  endpointUrl: string;
  modelName: string;
  region: typeof ALLOWED_VERTEX_REGION;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal;
}

export type VertexUpstreamInvoker = (
  params: VertexUpstreamCallParams
) => Promise<{ text: string }>;

export interface TokenProvider {
  getAccessToken(): Promise<string>;
}

export interface ProxyServerOptions {
  projectId?: string;
  region?: string;
  allowedOrigins?: string[];
  rateLimitMaxPerMinute?: number;
  primaryTimeoutMs?: number;
  auditLog?: ImmutableAuditLog;
  tokenProvider?: TokenProvider;
  upstreamInvoker?: VertexUpstreamInvoker;
}

/**
 * En az yetkili (least-privilege) Google Cloud ADC / Service Account kimlik sağlayıcısı.
 * Yalnızca sunucu ortamında çalışır; istemciye hiçbir anahtar veya jeton sızmaz.
 */
export function createGoogleAdcTokenProvider(): TokenProvider {
  const auth = new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  });
  return {
    async getAccessToken(): Promise<string> {
      const client = await auth.getClient();
      const tokenResp = await client.getAccessToken();
      const token = typeof tokenResp === 'string' ? tokenResp : tokenResp?.token;
      if (!token) {
        throw new Error('ADC erişim belirteci alınamadı');
      }
      return token;
    },
  };
}

const defaultVertexHttpInvoker: VertexUpstreamInvoker = async (params) => {
  const resp = await fetch(params.endpointUrl, {
    method: 'POST',
    headers: params.headers,
    body: JSON.stringify(params.body),
    signal: params.signal,
  });

  if (!resp.ok) {
    throw new Error(`Vertex AI upstream HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  return { text };
};

function buildEuVertexEndpointUrl(projectId: string, modelName: string): string {
  return `https://${ALLOWED_VERTEX_REGION}-aiplatform.googleapis.com/${EU_VERTEX_AI_CONFIG.apiVersion}/projects/${encodeURIComponent(
    projectId
  )}/locations/${ALLOWED_VERTEX_REGION}/publishers/google/models/${encodeURIComponent(
    modelName
  )}:generateContent`;
}

/**
 * Güvenli AB (`europe-west1`) Vertex AI Backend Proxy Sunucusu:
 * - İstemcide sıfır GCP anahtarı; sunucuda Google Cloud ADC / Service Account kimlik doğrulaması.
 * - Yalnızca `europe-west1` bölgesi ve `X-Vertex-AI-Data-Retention: zero` zorunluluğu.
 * - Sunucu tarafında ikinci katman `assertZeroPiiLeak` güvenlik duvarı (400 Bad Request + `auditLog`).
 * - 10 sn `AbortController` zaman aşımı ve otomatik hızlı yedek modele (`gemini-2.5-flash-lite`) geçiş.
 * - `/api/transcribe` uç noktasında sıfır disk/log kaydı ve bellek sıfırlama.
 */
export function createVertexProxyApp(options: ProxyServerOptions = {}) {
  const configuredRegion = options.region ?? process.env.VERTEX_AI_REGION ?? ALLOWED_VERTEX_REGION;
  if (configuredRegion !== ALLOWED_VERTEX_REGION) {
    throw new Error(
      `KVKK/GDPR Bölge İhlali: Vertex AI bölgesi yalnızca "${ALLOWED_VERTEX_REGION}" olabilir (istenen: "${configuredRegion}").`
    );
  }

  const projectId =
    options.projectId ?? process.env.GCP_PROJECT_ID ?? 'pediscribe-eu';
  const allowedOrigins = options.allowedOrigins ?? [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ];
  const rateLimitMax = options.rateLimitMaxPerMinute ?? 60;
  const primaryTimeoutMs =
    options.primaryTimeoutMs ?? EU_VERTEX_AI_CONFIG.timeoutBeforeFastFallbackMs;
  const auditLog = options.auditLog ?? createAuditLog();
  const tokenProvider = options.tokenProvider ?? createGoogleAdcTokenProvider();
  const upstreamInvoker = options.upstreamInvoker ?? defaultVertexHttpInvoker;

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '12mb' }));

  // 1) CorrelationId ve güvenlik başlıkları
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incomingId = req.header('X-Correlation-Id');
    const correlationId =
      incomingId && /^[A-Za-z0-9_-]{8,64}$/.test(incomingId)
        ? incomingId
        : crypto.randomUUID();
    (req as Request & { correlationId: string }).correlationId = correlationId;
    res.setHeader('X-Correlation-Id', correlationId);
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // 2) Sıkı CORS Politikası
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('Origin');
    if (origin) {
      if (!allowedOrigins.includes(origin)) {
        res.status(403).json({
          ok: false,
          errorCode: 'CORS_ORIGIN_FORBIDDEN',
          messageTr: 'İzin verilmeyen kaynak alan adı (CORS politikası).',
        });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Correlation-Id, X-Doctor-Session, X-Vertex-Context-Cache-Key'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // 3) IP / Kullanıcı Oturumu Bazlı Hız Sınırlaması (Rate Limiting)
  const rateWindows = new Map<string, number[]>();
  app.use((req: Request, res: Response, next: NextFunction) => {
    const key =
      req.header('X-Doctor-Session') || req.ip || req.socket.remoteAddress || 'anon';
    const now = Date.now();
    const windowStart = now - 60_000;
    const recent = (rateWindows.get(key) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= rateLimitMax) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({
        ok: false,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        messageTr: 'Dakikalık istek sınırına ulaşıldı; lütfen kısa süre bekleyin.',
      });
      return;
    }
    recent.push(now);
    rateWindows.set(key, recent);
    next();
  });

  // 4) POST /api/clinical/generate — İkinci Katman PII Güvenlik Duvarı + Katmanlama + 10 sn Yedek Model
  app.post('/api/clinical/generate', async (req: Request, res: Response) => {
    const correlationId = (req as Request & { correlationId: string }).correlationId;

    // İkinci katman PII denetimi: maskelenmemiş TCKN, telefon, e-posta veya açık hasta adı varsa 400 ile reddet!
    const serializedBody = JSON.stringify(req.body ?? {});
    const piiCheck = assertZeroPiiLeak(serializedBody);
    if (!piiCheck.safe) {
      // Ham PII değerlerini loglamadan yalnızca ihlal türünü ve correlationId'yi silinemez kayda yaz
      const safeViolationTypes = piiCheck.leaked.map((item) =>
        item.startsWith('UNMASKED_') ? item : 'SENSITIVE_TOKEN'
      );
      auditLog.append({
        action: 'PII_FIREWALL_BLOCKED',
        actor: 'EU_VERTEX_PROXY_FIREWALL',
        summary: `Maskelenmemiş kişisel veri tespit edildiği için istek reddedildi (HTTP 400).`,
        details: {
          correlationId,
          violationTypes: safeViolationTypes,
        },
      });

      res.status(400).json({
        ok: false,
        errorCode: 'PII_LEAK_DETECTED',
        messageTr:
          'Güvenlik duvarı engeli: İstek içinde maskelenmemiş kişisel veri (TCKN, telefon veya açık hasta adı) tespit edildi.',
        leakedTypes: safeViolationTypes,
        correlationId,
      });
      return;
    }

    const {
      tier = 'fast',
      maskedPrompt = '',
      systemInstruction = '',
      cacheKey,
    } = (req.body ?? {}) as {
      tier?: 'fast' | 'reasoning';
      maskedPrompt?: string;
      systemInstruction?: string;
      cacheKey?: string;
    };

    if (!maskedPrompt || typeof maskedPrompt !== 'string') {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_PROMPT',
        messageTr: 'Maskelenmiş klinik girdi alanı boş olamaz.',
        correlationId,
      });
      return;
    }

    const primarySpec: ModelTierSpec =
      tier === 'reasoning' ? MODEL_TIERS.reasoning : MODEL_TIERS.fast;

    const executeVertexModel = async (
      spec: ModelTierSpec,
      timeoutMs: number
    ): Promise<string> => {
      const token = await tokenProvider.getAccessToken();
      const endpointUrl = buildEuVertexEndpointUrl(projectId, spec.modelName);
      const headers: Record<string, string> = {
        ...EU_VERTEX_AI_CONFIG.mandatoryHeaders,
        Authorization: `Bearer ${token}`,
        'X-Correlation-Id': correlationId,
        ...(cacheKey ? { 'X-Vertex-Context-Cache-Key': String(cacheKey) } : {}),
      };

      const body: Record<string, unknown> = {
        systemInstruction: systemInstruction
          ? { parts: [{ text: systemInstruction }] }
          : undefined,
        contents: [{ role: 'user', parts: [{ text: maskedPrompt }] }],
        generationConfig: {
          temperature: EU_VERTEX_AI_CONFIG.defaultTemperature, // 0.2 sabit
          maxOutputTokens: spec.maxOutputTokens,
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingBudget: spec.thinkingBudget },
        },
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const result = await upstreamInvoker({
          endpointUrl,
          modelName: spec.modelName,
          region: ALLOWED_VERTEX_REGION,
          headers,
          body,
          signal: controller.signal,
        });
        return result.text;
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      const text = await executeVertexModel(primarySpec, primaryTimeoutMs);
      res.status(200).json({
        ok: true,
        text,
        modelUsed: primarySpec.modelName,
        usedFastFallback: false,
        region: ALLOWED_VERTEX_REGION,
        zeroDataRetention: true,
        correlationId,
      });
    } catch {
      // Birincil model 10 sn zaman aşımına uğradı veya hata verdi -> otomatik hızlı yedek modele geç!
      try {
        const fallbackSpec = MODEL_TIERS.fallbackFast;
        const fallbackText = await executeVertexModel(
          fallbackSpec,
          primaryTimeoutMs
        );
        auditLog.append({
          action: 'PROXY_FALLBACK_ACTIVATED',
          actor: 'EU_VERTEX_PROXY',
          summary: `Birincil model (${primarySpec.modelName}) zaman aşımı/hata nedeniyle hızlı yedek modele (${fallbackSpec.modelName}) düşüldü.`,
          details: { correlationId },
        });
        res.status(200).json({
          ok: true,
          text: fallbackText,
          modelUsed: fallbackSpec.modelName,
          usedFastFallback: true,
          region: ALLOWED_VERTEX_REGION,
          zeroDataRetention: true,
          correlationId,
        });
      } catch {
        res.status(502).json({
          ok: false,
          errorCode: 'VERTEX_UPSTREAM_UNAVAILABLE',
          messageTr:
            'AB Vertex AI servisine şu anda ulaşılamıyor. Lütfen tekrar deneyin veya alanları elle düzenleyin.',
          correlationId,
        });
      }
    }
  });

  // 5) POST /api/transcribe — Sıfır Disk/Log Kaydıyla Pediatrik Türkçe Ses Transkripsiyonu
  app.post('/api/transcribe', async (req: Request, res: Response) => {
    const correlationId = (req as Request & { correlationId: string }).correlationId;
    let transientAudioBuffer: Buffer | null = null;

    try {
      const {
        audioBase64,
        mimeType = 'audio/webm;codecs=opus',
        vocabularyHints = [],
      } = (req.body ?? {}) as {
        audioBase64?: string;
        mimeType?: string;
        vocabularyHints?: string[];
      };

      if (!audioBase64 || typeof audioBase64 !== 'string') {
        res.status(400).json({
          ok: false,
          errorCode: 'MISSING_AUDIO',
          messageTr: 'Ses verisi bulunamadı.',
          correlationId,
        });
        return;
      }

      transientAudioBuffer = Buffer.from(audioBase64, 'base64');
      const token = await tokenProvider.getAccessToken();
      const sttModel = MODEL_TIERS.fast.modelName;
      const endpointUrl = buildEuVertexEndpointUrl(projectId, sttModel);

      const sttPrompt = [
        'Bu Türkçe pediatri polikliniği ses kaydını hiçbir ek yorum eklemeden birebir Türkçe metne dök.',
        'Pediatrik tıbbi terimleri doğru yaz: seftriakson, amoksisilin-klavulanat, takipne, retraksiyon, otore, kapiller dolum, mukuslu ishal, lökosit.',
        Array.isArray(vocabularyHints) && vocabularyHints.length > 0
          ? `Ek terim ipuçları: ${vocabularyHints.join(', ')}`
          : '',
      ]
        .filter(Boolean)
        .join(' ');

      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        EU_VERTEX_AI_CONFIG.timeoutBeforeFastFallbackMs
      );

      let rawTranscript = '';
      try {
        const sttResp = await upstreamInvoker({
          endpointUrl,
          modelName: sttModel,
          region: ALLOWED_VERTEX_REGION,
          headers: {
            ...EU_VERTEX_AI_CONFIG.mandatoryHeaders,
            Authorization: `Bearer ${token}`,
            'X-Correlation-Id': correlationId,
          },
          body: {
            contents: [
              {
                role: 'user',
                parts: [
                  { text: sttPrompt },
                  {
                    inlineData: {
                      mimeType,
                      data: transientAudioBuffer.toString('base64'),
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.0,
              maxOutputTokens: 1024,
            },
          },
          signal: controller.signal,
        });
        rawTranscript = sttResp.text;
      } finally {
        clearTimeout(timer);
      }

      const { normalizedText, normalizations } =
        normalizeClinicalTranscript(rawTranscript);

      res.status(200).json({
        ok: true,
        transcript: normalizedText,
        normalizations,
        region: ALLOWED_VERTEX_REGION,
        zeroDataRetention: true,
        correlationId,
      });
    } catch {
      // Anonim hata izleme: ses veya döküm metni ASLA loglanmaz!
      res.status(502).json({
        ok: false,
        errorCode: 'STT_UPSTREAM_FAILED',
        messageTr: 'Ses transkripsiyon servisine şu an ulaşılamadı.',
        correlationId,
      });
    } finally {
      // Ham ses belleğini sıfırla ve referansı kaldır (disk/log yazımı sıfır)
      if (transientAudioBuffer) {
        transientAudioBuffer.fill(0);
        transientAudioBuffer = null;
      }
    }
  });

  return { app, auditLog };
}

// Doğrudan çalıştırıldığında (`npm run dev:server`) sunucuyu başlat
const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, '/').endsWith('server/index.ts');

if (isDirectExecution) {
  const port = Number(process.env.PORT ?? 8787);
  const { app } = createVertexProxyApp();
  app.listen(port, () => {
    console.info(
      `[PediScribe EU Proxy] Listening on http://localhost:${port} (region=${ALLOWED_VERTEX_REGION}, zeroRetention=true)`
    );
  });
}
