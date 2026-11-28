import {
  canExportClinicalPackage,
  canExportDocument,
  canExportOtcFamilyCard,
  ESTIMATED_WEIGHT_WARNING,
  MANDATORY_DOCUMENT_FOOTER,
  MANDATORY_OTC_FAMILY_CARD_NOTE,
} from './approvalGate';
import { globalAuditLog, ImmutableAuditLog } from './auditLog';
import {
  ClinicalDocumentCardData,
  ClinicalDocumentId,
  ClinicalPackageResult,
} from './types';

export const DOCUMENT_ORDER: ClinicalDocumentId[] = [
  'anamnez',
  'fizik_muayene',
  'on_tani',
  'tetkik_istem',
  'recete',
  'soap_epikriz',
  'aile_karti',
  'kontrol_sevk',
  'rapor_sevk',
];

/**
 * Tek bir belgenin HBYS / klinik bilgi sistemine yapıştırmaya uygun düz metnini döndürür.
 */
export function formatDocumentPlainText(doc: ClinicalDocumentCardData): string {
  const statusLine =
    doc.status === 'onaylandi'
      ? `[ONAYLANDI – ${doc.approvedBy ?? 'Hekim'} – ${doc.approvedAt ?? ''}]`
      : '[TASLAK – Hekim onayı bekleniyor]';
  return `${doc.order}. ${doc.title.toLocaleUpperCase('tr-TR')}\n${statusLine}\n${doc.content.trim()}\n\n${MANDATORY_DOCUMENT_FOOTER}`;
}

/**
 * Tek tıkla "Tümünü Kopyala": 9 belgenin tamamını düzgün biçimlendirilmiş düz metin olarak birleştirir.
 */
export function formatAllDocumentsPlainText(pkg: ClinicalPackageResult): string {
  const headerLines = [
    '=== PEDİSCRİBE KLİNİK PAKET ===',
    `Tarih: ${pkg.state.tarihIso}`,
    `Hasta Özeti: Yaş ${pkg.state.weightAge.yasEtiketi} | Cinsiyet: ${pkg.state.weightAge.cinsiyet} | Kilo: ${
      pkg.state.weightAge.kiloKg !== null ? `${pkg.state.weightAge.kiloKg} kg` : 'Belirtilmedi'
    } (${pkg.state.weightAge.kiloKaynagi})`,
  ];

  if (pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)') {
    headerLines.push(`UYARI: ${ESTIMATED_WEIGHT_WARNING}`);
  }

  if (pkg.moduleA.kirmizi_bayraklar.length > 0) {
    headerLines.push(
      `KIRMIZI BAYRAKLAR: ${pkg.moduleA.kirmizi_bayraklar
        .map((rf) => rf.baslik)
        .join(' | ')}`
    );
  }

  const sections = DOCUMENT_ORDER.map((id) =>
    formatDocumentPlainText(pkg.documents[id])
  );

  return `${headerLines.join('\n')}\n\n${sections.join('\n\n----------------------------------------\n\n')}`;
}

export function formatAllDocumentsMarkdown(pkg: ClinicalPackageResult): string {
  const sections = DOCUMENT_ORDER.map((id) => {
    const doc = pkg.documents[id];
    return `## ${doc.order}. ${doc.title}\n\n${doc.markdown.trim()}\n\n> *${MANDATORY_DOCUMENT_FOOTER}*`;
  });
  return `# PediScribe Klinik Paket\n\n${sections.join('\n\n---\n\n')}`;
}

/**
 * Onay kapısından geçerek tam Klinik Paket PDF (yazdırılabilir HTML/PDF içeriği) üretir.
 * Onaysız dışa aktarım kesin olarak reddedilir.
 */
export function exportClinicalPackagePdfHtml(
  pkg: ClinicalPackageResult,
  actor = ' Sorumlu Hekim',
  audit: ImmutableAuditLog = globalAuditLog
): { ok: boolean; html?: string; errors?: string[] } {
  const gate = canExportClinicalPackage(pkg);
  if (!gate.allowed) {
    return { ok: false, errors: gate.reasons };
  }

  const weightBanner =
    pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)'
      ? `<div style="background:#fef3c7;border:2px solid #d97706;padding:10px;margin-bottom:14px;font-weight:bold;">Doz tahmini kiloya göre hesaplandı (${pkg.state.weightAge.kiloKg} kg – WHO P50). Hekim tarafından teyit edilmiştir.</div>`
      : '';

  const redFlagBanner =
    pkg.moduleA.kirmizi_bayraklar.length > 0
      ? `<div style="background:#fee2e2;border:2px solid #dc2626;padding:10px;margin-bottom:14px;color:#991b1b;"><strong>KIRMIZI BAYRAK UYARILARI:</strong><ul>${pkg.moduleA.kirmizi_bayraklar
          .map((r) => `<li><strong>${r.baslik}:</strong> ${r.aciklama}</li>`)
          .join('')}</ul></div>`
      : '';

  const cardsHtml = DOCUMENT_ORDER.map((id) => {
    const doc = pkg.documents[id];
    const escaped = doc.content
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
    return `<section style="margin-bottom:18px;padding:12px;border:1px solid #cbd5e1;border-radius:6px;">
      <h2 style="margin:0 0 8px 0;font-size:15px;color:#0f172a;">${doc.order}. ${doc.title}</h2>
      <div style="font-size:13px;line-height:1.5;color:#1e293b;">${escaped}</div>
    </section>`;
  }).join('');

  const html = `<!doctype html>
<html lang="tr">
<head><meta charset="utf-8"/><title>PediScribe Klinik Paket PDF</title></head>
<body style="font-family:Arial,sans-serif;padding:24px;color:#0f172a;">
  <h1 style="font-size:20px;margin-bottom:4px;">PediScribe Klinik Muayene Paketi</h1>
  <p style="font-size:12px;color:#475569;">Tarih: ${pkg.state.tarihIso} | Yaş: ${pkg.state.weightAge.yasEtiketi} | Kilo: ${pkg.state.weightAge.kiloKg ?? 'Belirtilmedi'} kg (${pkg.state.weightAge.kiloKaynagi})</p>
  ${weightBanner}
  ${redFlagBanner}
  ${cardsHtml}
  <footer style="margin-top:24px;padding-top:12px;border-top:1px solid #94a3b8;font-size:11px;color:#475569;">
    ${MANDATORY_DOCUMENT_FOOTER}
  </footer>
</body>
</html>`;

  audit.append({
    action: 'EXPORT_GENERATED',
    actor,
    summary: 'Klinik Paket PDF dışa aktarımı oluşturuldu.',
    details: { format: 'PDF', encounterId: pkg.state.encounterId },
  });

  return { ok: true, html };
}

/**
 * Tekil belge DOCX / Sade Metin dışa aktarımı (onay kapısı zorunlu).
 */
export function exportSingleDocument(
  doc: ClinicalDocumentCardData,
  format: 'TXT' | 'DOCX' | 'PDF',
  pkg?: ClinicalPackageResult,
  actor = 'Sorumlu Hekim',
  audit: ImmutableAuditLog = globalAuditLog
): { ok: boolean; payload?: string; mimeType?: string; errors?: string[] } {
  const gate = canExportDocument(doc, pkg);
  if (!gate.allowed) {
    return { ok: false, errors: gate.reasons };
  }

  audit.append({
    action: 'EXPORT_GENERATED',
    actor,
    documentId: doc.id,
    version: doc.versions.length,
    summary: `${doc.title} belgesi ${format} formatında dışa aktarıldı.`,
  });

  if (format === 'TXT') {
    return {
      ok: true,
      payload: formatDocumentPlainText(doc),
      mimeType: 'text/plain;charset=utf-8',
    };
  }

  const htmlPayload = `<!doctype html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="tr"><head><meta charset="utf-8"><title>${doc.title}</title></head><body><h2>${doc.title}</h2><pre style="font-family:Arial,sans-serif;white-space:pre-wrap;">${doc.content}</pre><hr/><p style="font-size:11px;">${MANDATORY_DOCUMENT_FOOTER}</p></body></html>`;

  return {
    ok: true,
    payload: htmlPayload,
    mimeType:
      format === 'DOCX'
        ? 'application/vnd.ms-word;charset=utf-8'
        : 'text/html;charset=utf-8',
  };
}

/**
 * Aile İçin Sade "Evde Bakım ve OTC Öneri Kartı" PDF Üretici (yalnızca hekim onayladıktan sonra).
 */
export function exportOtcFamilyCardPdfHtml(
  pkg: ClinicalPackageResult,
  growthChartSvg?: string,
  actor = 'Sorumlu Hekim',
  audit: ImmutableAuditLog = globalAuditLog
): { ok: boolean; html?: string; errors?: string[] } {
  const gate = canExportOtcFamilyCard(pkg);
  if (!gate.allowed) {
    return { ok: false, errors: gate.reasons };
  }

  const approvedOtc = pkg.receteB.filter((i) => i.hekimOnayDurumu === 'onaylandi');

  const estimatedBanner =
    pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)'
      ? `<div style="background:#fef3c7;border:1px solid #d97706;padding:8px;margin-bottom:12px;font-weight:bold;">Not: Doz tahmini kiloya (${pkg.state.weightAge.kiloKg} kg) göre hesaplanmış ve hekiminizce kontrol edilmiştir.</div>`
      : '';

  const redFlagNotice = pkg.otcKirmiziBayrakUyarisi
    ? `<div style="background:#fee2e2;border:2px solid #dc2626;padding:10px;margin-bottom:12px;color:#991b1b;font-weight:bold;">${pkg.otcKirmiziBayrakUyarisi}</div>`
    : '';

  const otcRows = approvedOtc
    .map(
      (item) => `<div style="border:1px solid #cbd5e1;border-radius:6px;padding:10px;margin-bottom:10px;">
        <strong>${item.product.etkin_madde}</strong> <span style="font-size:12px;color:#475569;">(${item.ornekUrunNotu})</span><br/>
        <div style="margin-top:4px;"><strong>Kullanım:</strong> ${item.dozSonucu.familyPlainDoseLine}</div>
        <div style="font-size:12px;margin-top:4px;">
          • <strong>Ne zaman başlanır:</strong> ${item.product.aile_bilgilendirme.ne_zaman_baslanir}<br/>
          • <strong>Kaç gün kullanılır:</strong> ${item.product.aile_bilgilendirme.kac_gun_kullanilir}<br/>
          • <strong>Hangi durumda doktora dönülür:</strong> ${item.product.aile_bilgilendirme.doktora_donus_durumlari}<br/>
          • <strong>Ölçü uyarısı:</strong> ${item.product.aile_bilgilendirme.olcu_kabi_uyarisi}
        </div>
      </div>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="tr">
<head><meta charset="utf-8"/><title>Evde Bakım ve OTC Öneri Kartı</title></head>
<body style="font-family:Arial,sans-serif;padding:24px;color:#0f172a;">
  <h1 style="font-size:19px;margin-bottom:6px;">Evde Bakım ve Destek Öneri Kartı</h1>
  <p style="font-size:13px;font-weight:bold;color:#0369a1;">${MANDATORY_OTC_FAMILY_CARD_NOTE}</p>
  ${estimatedBanner}
  ${redFlagNotice}
  <section style="margin-bottom:14px;">
    <h2 style="font-size:15px;">Evde Bakım Özeti</h2>
    <p style="white-space:pre-wrap;font-size:13px;">${pkg.documents.aile_karti.content}</p>
  </section>
  <section style="margin-bottom:14px;">
    <h2 style="font-size:15px;">Onaylanan Destek / OTC Ürünler</h2>
    ${otcRows || '<p style="font-size:13px;">Ek reçetesiz ürün önerilmemiştir; sıvı ve beslenme desteğini sürdürünüz.</p>'}
  </section>
  ${growthChartSvg ? `<section style="margin-bottom:14px;"><h2 style="font-size:15px;">Büyüme Eğrisi</h2>${growthChartSvg}</section>` : ''}
  <footer style="margin-top:20px;padding-top:10px;border-top:1px solid #cbd5e1;font-size:11px;color:#475569;">
    ${MANDATORY_OTC_FAMILY_CARD_NOTE} | ${MANDATORY_DOCUMENT_FOOTER}
  </footer>
</body>
</html>`;

  audit.append({
    action: 'EXPORT_GENERATED',
    actor,
    documentId: 'aile_karti',
    summary: 'Evde Bakım ve OTC Öneri Kartı PDF oluşturuldu.',
  });

  return { ok: true, html };
}
