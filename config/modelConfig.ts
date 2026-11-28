export interface ModelTierSpec {
  id: string;
  modelName: string;
  thinkingBudget: number;
  maxOutputTokens: number;
  temperature: number;
  description: string;
}

export const EU_VERTEX_AI_CONFIG = Object.freeze({
  apiVersion: 'v1beta',
  region: 'europe-west1',
  endpointBaseUrl:
    'https://europe-west1-aiplatform.googleapis.com/v1beta/projects/pediscribe-eu/locations/europe-west1/publishers/google/models',
  zeroDataRetention: true,
  defaultTemperature: 0.2,
  timeoutBeforeFastFallbackMs: 10_000,
  maxJsonRetries: 1,
  mandatoryHeaders: Object.freeze({
    'Content-Type': 'application/json',
    'X-Vertex-AI-Data-Retention': 'zero',
    'X-Goog-User-Data-Processing-Region': 'eu',
  }),
});

export const MODEL_TIERS: Readonly<Record<'fast' | 'reasoning' | 'fallbackFast', ModelTierSpec>> =
  Object.freeze({
    fast: {
      id: 'fast',
      modelName: 'gemini-2.5-flash',
      thinkingBudget: 0,
      maxOutputTokens: 1200,
      temperature: 0.2,
      description: 'Hızlı Flash katmanı (artımlı çıkarım ve paralel belge kartları)',
    },
    reasoning: {
      id: 'reasoning',
      modelName: 'gemini-2.5-pro',
      thinkingBudget: 1024,
      maxOutputTokens: 1800,
      temperature: 0.2,
      description: 'Klinik muhakeme katmanı (karmaşık ayırıcı tanı, orta thinking bütçesi)',
    },
    fallbackFast: {
      id: 'fallbackFast',
      modelName: 'gemini-2.5-flash-lite',
      thinkingBudget: 0,
      maxOutputTokens: 1024,
      temperature: 0.2,
      description: '10 sn aşımı veya hata durumunda otomatik devreye giren hızlı yedek model',
    },
  });
