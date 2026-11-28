import { describe, expect, it } from 'vitest';
import { createAuditLog } from '../shared/auditLog';
import {
  exportClinicalPackagePdfHtml,
  exportOtcFamilyCardPdfHtml,
  formatAllDocumentsMarkdown,
  formatAllDocumentsPlainText,
} from '../shared/exportService';
import {
  approveEntireClinicalPackage,
  approveSingleDocument,
  editDocumentContentByDoctor,
  generateClinicalPackageParallel,
  regenerateSingleDocumentWithInstruction,
} from '../services/clinicalPackageOrchestrator';

describe('Örnek Vaka (5 aylık, 6,4 kg, mukuslu ishal, seftriakson, gaitada lökosit) – 9 Belge, Muayene Şablonu ve Onay Kapısı', () => {
  const SAMPLE_TRANSCRIPT =
    '5 aylık, 6 kg 400 g, 3 gündür mukuslu ishal, otit nedeniyle 3 gündür seftreakson, gaita mikroskopisinde bol lökosit.';

  it('ön tanılarda antibiyotikle ilişkili ishal ve invazif bakteriyel enterit bulunur; şablonda hidrasyon, dışkı ve kulak bölümleri yer alır; uydurma bulgu olmaz', async () => {
    const audit = createAuditLog();
    const pkg = await generateClinicalPackageParallel({
      transcript: SAMPLE_TRANSCRIPT,
      form: { cinsiyet: 'erkek' },
      audit,
    });

    // 1) Yazım hatası düzeltmesi ("seftreakson" -> "seftriakson") ve teyit listesi
    expect(pkg.state.normalizedTranscript).toContain('seftriakson');
    expect(
      pkg.moduleA.hekim_teyidi_gereken_noktalar.some((n) =>
        n.toLowerCase().includes('seftriakson')
      )
    ).toBe(true);

    // 2) Kilo kaynağı "bildirilen" / "SESTEN" ve 6.4 kg
    expect(pkg.moduleA.hasta_ozeti.kilo_kaynagi).toBe('bildirilen');
    expect(pkg.state.weightAge.kiloKaynagi).toBe('SESTEN');
    expect(pkg.state.weightAge.kiloKg).toBe(6.4);

    // 3) Ön tanılarda hem invazif bakteriyel enterit hem antibiyotikle ilişkili ishal bulunmalı + C. difficile bebek kolonizasyon notu olmalı
    const diagNames = pkg.moduleA.on_tanilar.map((d) =>
      d.ad.toLocaleLowerCase('tr-TR')
    );
    expect(
      diagNames.some((n) => n.includes('invazif') && n.includes('bakteriyel enterit'))
    ).toBe(true);
    expect(
      diagNames.some((n) => n.includes('antibiyotikle ilişkili ishal'))
    ).toBe(true);
    const abDiarrhea = pkg.moduleA.on_tanilar.find((d) =>
      d.ad.toLocaleLowerCase('tr-TR').includes('antibiyotikle ilişkili ishal')
    )!;
    expect(
      abDiarrhea.ayirici_tanida_dislanmasi_gerekenler.some((x) =>
        x.toLocaleLowerCase('tr-TR').includes('kolonizasyon')
      )
    ).toBe(true);

    // 4) Kırmızı bayrak (mukuslu ishal + bol lökosit) ve OTC kırmızı uyarı kutusu çıkmalı
    expect(pkg.moduleA.kirmizi_bayraklar.length).toBeGreaterThanOrEqual(1);
    expect(pkg.otcKirmiziBayrakUyarisi).toContain(
      'OTC ile bekleme önerilmez – hekim değerlendirmesi gerekir'
    );

    // 5) Muayene şablonunda hidrasyon, dışkı (dolu) ve otit nedeniyle kulak muayenesi bulunmalı; geçmeyen alanlar "Belirtilmedi" kalmalı
    expect(pkg.examTemplate.hidrasyon.length).toBeGreaterThanOrEqual(6);
    expect(pkg.examTemplate.dehidratasyonSkoru.deger).toBe('Hekim girer');
    expect(
      pkg.examTemplate.diski.some((f) => f.value.includes('bol lökosit'))
    ).toBe(true);
    expect(pkg.examTemplate.kulakMuayenesi).toBeDefined();
    expect(
      pkg.examTemplate.genelDurum.every((f) => f.value.includes('Belirtilmedi'))
    ).toBe(true);

    // 6) 9 belgenin tamamı üretilmiş ve aralarında tutarsızlık olmamalı
    expect(Object.keys(pkg.documents)).toHaveLength(9);
    expect(pkg.consistencyWarnings).toEqual([]);

    // 7) Düz metin ve Markdown kopyalama çıktıları eksiksiz üretilmeli
    const plainAll = formatAllDocumentsPlainText(pkg);
    const mdAll = formatAllDocumentsMarkdown(pkg);
    expect(plainAll).toContain('1. ANAMNEZ');
    expect(plainAll).toContain('9. RAPOR / SEVK YAZISI');
    expect(plainAll).toContain(
      'Yapay zekâ destekli taslak; hekim tarafından gözden geçirilmiştir.'
    );
    expect(mdAll).toContain('## 5. Reçete A (Hekim) & Reçete B (OTC)');
  });

  it('hekimin yaptığı düzenleme "Yeniden Üret" sonrasında kilitli bölüm olarak korunur', async () => {
    let pkg = await generateClinicalPackageParallel({
      transcript: SAMPLE_TRANSCRIPT,
    });

    pkg = editDocumentContentByDoctor({
      pkg,
      docId: 'anamnez',
      sectionKey: 'Beslenme / Aşı / Özgeçmiş / Soygeçmiş',
      newContent: 'Yalnızca anne sütü alıyor; rotavirüs aşısı 1. doz yapılmış (Hekim ekledi)',
    });

    pkg = regenerateSingleDocumentWithInstruction({
      pkg,
      docId: 'anamnez',
      instruction: 'daha kısa yaz',
    });

    expect(pkg.documents.anamnez.content).toContain(
      'Yalnızca anne sütü alıyor; rotavirüs aşısı 1. doz yapılmış (Hekim ekledi)'
    );
  });

  it('onaysız PDF ve OTC aile kartı dışa aktarımını kesin olarak engeller; onay sonrası izin verir', async () => {
    const audit = createAuditLog();
    const pkg = await generateClinicalPackageParallel({
      transcript: SAMPLE_TRANSCRIPT,
      audit,
    });

    // Onaysız dışa aktarım engellenmeli
    const blockedPdf = exportClinicalPackagePdfHtml(pkg, 'Dr. Test', audit);
    expect(blockedPdf.ok).toBe(false);
    expect(blockedPdf.errors!.length).toBeGreaterThan(0);

    const blockedOtcPdf = exportOtcFamilyCardPdfHtml(pkg, undefined, 'Dr. Test', audit);
    expect(blockedOtcPdf.ok).toBe(false);

    // Tümünü onayla ve tekrar dışa aktar
    const { pkg: approvedPkg, blockedReasons } = approveEntireClinicalPackage({
      pkg,
      doctorName: 'Uzm. Dr. Hüseyin Tatar',
      audit,
    });
    expect(blockedReasons).toEqual([]);

    const allowedPdf = exportClinicalPackagePdfHtml(
      approvedPkg,
      'Uzm. Dr. Hüseyin Tatar',
      audit
    );
    expect(allowedPdf.ok).toBe(true);
    expect(allowedPdf.html).toContain(
      'Yapay zekâ destekli taslak; hekim tarafından gözden geçirilmiştir.'
    );

    const allowedOtcPdf = exportOtcFamilyCardPdfHtml(
      approvedPkg,
      '<svg></svg>',
      'Uzm. Dr. Hüseyin Tatar',
      audit
    );
    expect(allowedOtcPdf.ok).toBe(true);
    expect(allowedOtcPdf.html).toContain(
      'Bu öneriler hekiminizin onayıyla verilmiştir.'
    );

    // Tekil onay kaydı da sürüm geçmişinde saklanmalı
    expect(approvedPkg.documents.soap_epikriz.status).toBe('onaylandi');
    expect(audit.verifyIntegrity()).toBe(true);
  });
});
