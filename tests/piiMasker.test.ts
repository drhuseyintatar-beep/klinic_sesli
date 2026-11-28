import { afterEach, describe, expect, it } from 'vitest';
import {
  assertZeroPiiLeak,
  maskPii,
  normalizeClinicalTranscript,
  unmaskPii,
} from '../shared/piiMasker';
import {
  generateStructuredClinicalJson,
  setCustomModelTransportForTesting,
} from '../services/geminiService';

describe('Sprint 1–5 Kimlik Maskeleme (Sıfır Sızıntı) ve Yazım Normalizasyonu', () => {
  afterEach(() => {
    setCustomModelTransportForTesting(null);
  });

  it('TCKN, telefon, e-posta, adres, protokol no ve hasta/veli isimlerini sıfır sızıntıyla maskeler ve yerel geri açar', () => {
    const raw =
      'Hasta adı Ahmet Yılmaz, TCKN 12345678901, doğum tarihi: 14.06.2026. Anne Ayşe Yılmaz tel 0532 444 55 66, e-posta ayse.yilmaz@ornek.com, Atatürk Mahallesi Çiçek Sok. No:12, protokol PRT-998877. 5 aylık bebekte ishal var.';

    const form = {
      adSoyad: 'Ahmet Yılmaz',
      veliAdSoyad: 'Ayşe Yılmaz',
      tcKimlikNo: '12345678901',
      telefon: '0532 444 55 66',
      eposta: 'ayse.yilmaz@ornek.com',
      protokolNo: 'PRT-998877',
      dogumTarihi: '14.06.2026',
    };

    const { maskedText, vault, maskedCount } = maskPii(raw, form);
    expect(maskedCount).toBeGreaterThanOrEqual(6);

    const leakCheck = assertZeroPiiLeak(maskedText, [
      form.adSoyad,
      form.veliAdSoyad,
      form.tcKimlikNo,
      form.telefon,
      form.eposta,
      form.protokolNo,
      'Atatürk Mahallesi',
    ]);
    expect(leakCheck.safe).toBe(true);
    expect(leakCheck.leaked).toEqual([]);

    // Klinik bilgi korunmalı
    expect(maskedText).toContain('5 aylık bebekte ishal var');

    // Yerel geri yerleştirme eksiksiz çalışmalı
    const restored = unmaskPii(maskedText, vault);
    expect(restored).toContain('12345678901');
    expect(restored).toContain('Ahmet Yılmaz');
    expect(restored).toContain('0532 444 55 66');
  });

  it('ilaç yazım hatalarını (örn. seftreakson -> seftriakson) düzeltir ve teyit listesi için kaydeder', () => {
    const res = normalizeClinicalTranscript(
      'Otit nedeniyle 3 gündür seftreakson kullanıyor, gaitada bol lökösit görülmüş.'
    );
    expect(res.normalizedText).toContain('seftriakson');
    expect(res.normalizedText).toContain('lökosit');
    expect(res.normalizations.some((n) => n.normalized === 'seftriakson')).toBe(
      true
    );
  });

  it('geminiService çağrısında giden yükte PII bulunmaz, bozuk JSON gelirse 1 kez yeniden dener ve AB sıfır saklama başlıklarını gönderir', async () => {
    let callCount = 0;
    let capturedHeaders: Record<string, string> = {};
    let capturedPrompt = '';

    setCustomModelTransportForTesting(async (params) => {
      callCount += 1;
      capturedHeaders = params.headers;
      capturedPrompt = params.maskedPrompt;
      if (callCount === 1) {
        return '{ bozuk json !!! ';
      }
      return JSON.stringify({ sonuc: 'Tamam', hastaRef: '[MASK_HASTA_AD_3]' });
    });

    const resp = await generateStructuredClinicalJson<{
      sonuc: string;
      hastaRef: string;
    }>({
      taskName: 'test_retry',
      tier: 'fast',
      rawPrompt: 'Bebek Zeynep Kaya 5 aylık mukuslu ishal.',
      formContext: {
        adSoyad: 'Zeynep Kaya',
        tcKimlikNo: '23456789012',
        telefon: '0544 123 45 67',
      },
      schema: { requiredKeys: ['sonuc'] },
      localDeterministicBuilder: () => ({ sonuc: 'Yedek', hastaRef: '' }),
    });

    expect(callCount).toBe(2);
    expect(resp.ok).toBe(true);
    expect(resp.retriedInvalidJson).toBe(true);
    expect(capturedHeaders['X-Vertex-AI-Data-Retention']).toBe('zero');
    expect(capturedPrompt).not.toContain('Zeynep Kaya');
    expect(capturedPrompt).not.toContain('23456789012');
    expect(capturedPrompt).not.toContain('0544 123 45 67');
  });
});
