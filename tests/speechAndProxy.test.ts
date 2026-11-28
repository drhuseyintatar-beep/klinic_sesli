import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_VERTEX_REGION,
  createVertexProxyApp,
  VertexUpstreamCallParams,
} from '../server/index';
import {
  generateStructuredClinicalJson,
  setBackendProxyBaseUrl,
} from '../services/geminiService';
import { createAuditLog } from '../shared/auditLog';
import {
  MaskedDictationPayload,
  prepareMaskedDictationForAnalyzer,
  SpeechCaptureController,
} from '../src/services/speechCaptureService';

async function startEphemeralServer(
  app: ReturnType<typeof createVertexProxyApp>['app']
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

describe('Canlı Türkçe STT Katmanı ve Güvenli AB (europe-west1) Vertex AI Proxy Testleri', () => {
  afterEach(() => {
    setBackendProxyBaseUrl(null);
  });

  it('1) dikte metnindeki TCKN ve hasta adı proxyye ulaşmadan maskelenir; sunucu PII güvenlik duvarı maskesiz veriyi 400 ile engeller ve auditLog kaydı üretir', async () => {
    const serverAudit = createAuditLog();
    const upstreamCalls: VertexUpstreamCallParams[] = [];

    const { app } = createVertexProxyApp({
      projectId: 'pediscribe-eu-prod',
      auditLog: serverAudit,
      tokenProvider: {
        getAccessToken: async () => 'mock-adc-least-privilege-token',
      },
      upstreamInvoker: async (params) => {
        upstreamCalls.push(params);
        return {
          text: JSON.stringify({
            onayDurumu: 'Maskeli İstek Başarılı',
            hastaEtiketi: '[MASK_HASTA_AD_2]',
          }),
        };
      },
    });

    const srv = await startEphemeralServer(app);
    try {
      // A) Önce dikte ön işleme hattının PII sızdırmadığını doğrula
      const rawDictation =
        'Hasta adı Kerem Aydın, TCKN 12345678901, 5 aylık bebekte seftreakson sonrası mukuslu ishal, takip ne ve kapiler dolum 2 sn.';
      const maskedDictation = prepareMaskedDictationForAnalyzer(rawDictation, {
        adSoyad: 'Kerem Aydın',
        tcKimlikNo: '12345678901',
      });

      expect(maskedDictation.maskedText).not.toContain('Kerem Aydın');
      expect(maskedDictation.maskedText).not.toContain('12345678901');
      expect(maskedDictation.maskedText).toContain('seftriakson');
      expect(maskedDictation.maskedText).toContain('takipne');
      expect(maskedDictation.maskedText).toContain('kapiller dolum');

      // B) geminiService üzerinden proxy'ye giden istek maskeli gider ve yerel geri açılır
      setBackendProxyBaseUrl(srv.baseUrl);
      const clientResp = await generateStructuredClinicalJson<{
        onayDurumu: string;
        hastaEtiketi: string;
      }>({
        taskName: 'proxy_e2e_masked',
        tier: 'reasoning',
        rawPrompt: rawDictation,
        formContext: {
          adSoyad: 'Kerem Aydın',
          tcKimlikNo: '12345678901',
        },
        schema: { requiredKeys: ['onayDurumu'] },
        localDeterministicBuilder: () => ({
          onayDurumu: 'Yerel',
          hastaEtiketi: '',
        }),
      });

      expect(clientResp.ok).toBe(true);
      expect(clientResp.data?.hastaEtiketi).toBe('Kerem Aydın');
      expect(upstreamCalls).toHaveLength(1);
      expect(upstreamCalls[0].endpointUrl).toContain(
        `https://${ALLOWED_VERTEX_REGION}-aiplatform.googleapis.com/v1beta/projects/pediscribe-eu-prod/locations/${ALLOWED_VERTEX_REGION}`
      );
      expect(upstreamCalls[0].headers['X-Vertex-AI-Data-Retention']).toBe('zero');
      expect(upstreamCalls[0].headers.Authorization).toBe(
        'Bearer mock-adc-least-privilege-token'
      );
      expect(JSON.stringify(upstreamCalls[0].body)).not.toContain('Kerem Aydın');
      expect(JSON.stringify(upstreamCalls[0].body)).not.toContain('12345678901');

      // C) Kötü niyetli / hatalı istemci doğrudan maskesiz TCKN ve hasta adı gönderirse 400 Bad Request döner!
      const unmaskedResp = await fetch(`${srv.baseUrl}/api/clinical/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Correlation-Id': 'corr-pii-block-01',
        },
        body: JSON.stringify({
          tier: 'fast',
          maskedPrompt:
            'Hasta adı Kerem Aydın, TC 12345678901, tel 0532 999 88 77, ateş ve öksürük.',
        }),
      });

      expect(unmaskedResp.status).toBe(400);
      const blockedJson = (await unmaskedResp.json()) as {
        ok: boolean;
        errorCode: string;
        leakedTypes: string[];
        correlationId: string;
      };
      expect(blockedJson.ok).toBe(false);
      expect(blockedJson.errorCode).toBe('PII_LEAK_DETECTED');
      expect(blockedJson.leakedTypes).toContain('UNMASKED_TCKN');
      expect(blockedJson.leakedTypes).toContain('UNMASKED_PATIENT_NAME');
      expect(blockedJson.correlationId).toBe('corr-pii-block-01');

      // Upstream Vertex AI'a kesinlikle ikinci bir istek gitmemiş olmalı!
      expect(upstreamCalls).toHaveLength(1);

      // Sunucu auditLog içinde PII_FIREWALL_BLOCKED kaydı oluşmalı ve ham TCKN içermemeli
      const auditEntries = serverAudit.getEntries();
      const firewallEntry = auditEntries.find(
        (e) => e.action === 'PII_FIREWALL_BLOCKED'
      );
      expect(firewallEntry).toBeDefined();
      expect(JSON.stringify(firewallEntry)).not.toContain('12345678901');
      expect(serverAudit.verifyIntegrity()).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('2) mikrofon durdurulduğunda ham ses belleği (Blob ve ArrayBuffer) sıfırlanıp null atanır ve yerel depolamaya yazılmaz', async () => {
    const receivedSegments: MaskedDictationPayload[] = [];
    let capturedBytesLength = 0;

    const controller = new SpeechCaptureController({
      enableServerBackupTranscribe: true,
      formContext: {
        adSoyad: 'Elif Yıldız',
        tcKimlikNo: '34567890123',
      },
      customTranscribeTransport: async ({ audioBytes }) => {
        capturedBytesLength = audioBytes.byteLength;
        return {
          transcript:
            'Bebek Elif Yıldız 34567890123, sağ kulakta otöre, retraksyon ve seftreakson öyküsü var.',
        };
      },
      onFinalMaskedSegment: (seg) => {
        receivedSegments.push(seg);
      },
    });

    await controller.start();

    // Sahte 16kHz PCM/Opus ses tamponu oluştur ve denetleyiciye besle
    const rawBuffer = new ArrayBuffer(8);
    const rawView = new Uint8Array(rawBuffer);
    rawView.set([65, 66, 67, 68, 69, 70, 71, 72]);
    const fakeBlob = new Blob([rawView], { type: 'audio/webm;codecs=opus' });
    controller.ingestRawAudioChunkForBuffer(fakeBlob, rawBuffer);

    expect(controller.getMemoryCleanupState().audioChunksIsNull).toBe(false);

    // Kaydı durdur -> yedek transkripsiyon çalışmalı, ardından tüm ses tamponları sıfırlanıp null olmalı!
    await controller.stop();

    expect(capturedBytesLength).toBe(8);
    expect(receivedSegments).toHaveLength(1);
    expect(receivedSegments[0].maskedText).not.toContain('Elif Yıldız');
    expect(receivedSegments[0].maskedText).not.toContain('34567890123');
    expect(receivedSegments[0].maskedText).toContain('otore');
    expect(receivedSegments[0].maskedText).toContain('retraksiyon');
    expect(receivedSegments[0].maskedText).toContain('seftriakson');

    const cleanup = controller.getMemoryCleanupState();
    expect(cleanup.status).toBe('stopped');
    expect(cleanup.audioChunksIsNull).toBe(true);
    expect(cleanup.lastArrayBufferIsNull).toBe(true);
    expect(cleanup.finalBlobIsNull).toBe(true);
    expect(cleanup.persistedToBrowserStorage).toBe(false);
    // Ham ArrayBuffer içeriği sıfırlanmış olmalı
    expect(Array.from(rawView)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('3) birincil model zaman aşımını (10 sn kuralı / AbortController) aştığında proxy otomatik olarak hızlı yedek modele (gemini-2.5-flash-lite) düşer', async () => {
    const serverAudit = createAuditLog();
    const attemptedModels: string[] = [];

    const { app } = createVertexProxyApp({
      projectId: 'pediscribe-eu-prod',
      primaryTimeoutMs: 60, // Test hızı için 10 sn AbortController eşiğini 60 ms ile simüle et
      auditLog: serverAudit,
      tokenProvider: {
        getAccessToken: async () => 'mock-adc-token',
      },
      upstreamInvoker: async (params) => {
        attemptedModels.push(params.modelName);
        if (params.modelName === 'gemini-2.5-pro') {
          // Birincil model yanıt vermiyor -> AbortController signal tetiklenene kadar bekle
          return await new Promise<{ text: string }>((_resolve, reject) => {
            params.signal.addEventListener('abort', () => {
              reject(new Error('AbortError: Primary model exceeded timeout'));
            });
          });
        }
        // Yedek hızlı model (gemini-2.5-flash-lite) anında yanıt döner
        return {
          text: JSON.stringify({ durum: 'Hızlı yedek model yanıtı' }),
        };
      },
    });

    const srv = await startEphemeralServer(app);
    try {
      setBackendProxyBaseUrl(srv.baseUrl);
      const resp = await generateStructuredClinicalJson<{ durum: string }>({
        taskName: 'timeout_fallback_test',
        tier: 'reasoning',
        rawPrompt: '5 aylık bebekte mukuslu ishal ve gaitada lökosit.',
        schema: { requiredKeys: ['durum'] },
        localDeterministicBuilder: () => ({ durum: 'Yerel' }),
      });

      expect(resp.ok).toBe(true);
      expect(resp.usedFastFallback).toBe(true);
      expect(resp.modelUsed).toBe('gemini-2.5-flash-lite');
      expect(resp.data?.durum).toBe('Hızlı yedek model yanıtı');
      expect(attemptedModels).toEqual([
        'gemini-2.5-pro',
        'gemini-2.5-flash-lite',
      ]);

      expect(
        serverAudit
          .getEntries()
          .some((e) => e.action === 'PROXY_FALLBACK_ACTIVATED')
      ).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('4) AB dışı bölge yapılandırmasını reddeder, /api/transcribe uç noktası pediatrik terimleri sıfır saklamayla döndürür ve hız sınırını uygular', async () => {
    expect(() =>
      createVertexProxyApp({ region: 'us-central1' })
    ).toThrow(/europe-west1/);

    const { app } = createVertexProxyApp({
      rateLimitMaxPerMinute: 2,
      tokenProvider: { getAccessToken: async () => 'mock-adc-token' },
      upstreamInvoker: async () => ({
        text: '5 aylık bebekte takip ne, retraksyon ve seftreakson kullanımı mevcut.',
      }),
    });

    const srv = await startEphemeralServer(app);
    try {
      const sttResp = await fetch(`${srv.baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Doctor-Session': 'session-rate-test',
        },
        body: JSON.stringify({
          audioBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
          mimeType: 'audio/webm;codecs=opus',
        }),
      });

      expect(sttResp.status).toBe(200);
      const sttJson = (await sttResp.json()) as {
        ok: boolean;
        transcript: string;
        zeroDataRetention: boolean;
        region: string;
      };
      expect(sttJson.ok).toBe(true);
      expect(sttJson.region).toBe('europe-west1');
      expect(sttJson.zeroDataRetention).toBe(true);
      expect(sttJson.transcript).toContain('takipne');
      expect(sttJson.transcript).toContain('retraksiyon');
      expect(sttJson.transcript).toContain('seftriakson');

      // 2. istek geçer, 3. istek 429 Rate Limit alır
      await fetch(`${srv.baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Doctor-Session': 'session-rate-test',
        },
        body: JSON.stringify({ audioBase64: 'AQID' }),
      });

      const rateLimited = await fetch(`${srv.baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Doctor-Session': 'session-rate-test',
        },
        body: JSON.stringify({ audioBase64: 'AQID' }),
      });
      expect(rateLimited.status).toBe(429);
    } finally {
      await srv.close();
    }
  });
});
