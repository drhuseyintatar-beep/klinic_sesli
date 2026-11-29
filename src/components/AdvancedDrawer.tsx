import React, { useState } from 'react';
import { EU_VERTEX_AI_CONFIG } from '../../config/modelConfig';
import { APP_AUTHOR_COPYRIGHT } from '../../shared/approvalGate';
import { globalAuditLog } from '../../shared/auditLog';
import {
  exportSingleDocument,
  formatAllDocumentsMarkdown,
} from '../../shared/exportService';
import { defaultQuotaManager } from '../../shared/subscriptionQuota';
import { ClinicalDocumentId, ClinicalPackageResult } from '../../shared/types';
import { computeGrowthEvaluation } from '../../services/growthCurveService';
import { buildPatientHistorySummary } from '../../services/patientHistoryService';
import { getPerformanceStats } from '../../services/performanceTracker';
import { defaultStyleProfileStore } from '../../services/styleLearningService';
import { evaluateVaccinesAndMilestones } from '../../services/vaccineMilestoneService';
import {
  applyConfirmedVoiceCommand,
  defaultVoiceUndoStack,
  parseVoiceEditCommand,
  VoiceCommandIntent,
} from '../../services/voiceCommandService';

interface AdvancedDrawerProps {
  open: boolean;
  onClose: () => void;
  pkg: ClinicalPackageResult | null;
  onUpdatePackage: (next: ClinicalPackageResult) => void;
  onToast: (msg: string) => void;
}

type DrawerTab =
  | 'muayene_sablonu'
  | 'ses_komutu'
  | 'gecmis'
  | 'asi_gelisim'
  | 'buyume_egrisi'
  | 'surum_disa_aktar'
  | 'ayarlar_gelismis';

export const AdvancedDrawer: React.FC<AdvancedDrawerProps> = ({
  open,
  onClose,
  pkg,
  onUpdatePackage,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('muayene_sablonu');
  const [voiceInput, setVoiceInput] = useState('');
  const [voicePreview, setVoicePreview] = useState<VoiceCommandIntent | null>(null);
  const [uncheckedMilestones, setUncheckedMilestones] = useState<string[]>([]);
  const [useCorrectedAge, setUseCorrectedAge] = useState<boolean>(true);
  const [dehydrationScoreInput, setDehydrationScoreInput] = useState<string>('Hekim girer');
  const [selectedHistoryDoc, setSelectedHistoryDoc] = useState<ClinicalDocumentId>('anamnez');
  const [, forceRerender] = useState(0);

  if (!open) return null;

  const styleProfile = defaultStyleProfileStore.getProfile();
  const perfStats = getPerformanceStats();
  const quotaState = defaultQuotaManager.getState();
  const auditEntries = globalAuditLog.getEntries();

  const historySummary = pkg
    ? buildPatientHistorySummary(
        pkg.state.form.hastaId ?? 'ANONYMOUS',
        pkg.state.form.gecmisMuayeneler ?? [],
        pkg.state.weightAge.kiloKg ?? undefined
      )
    : null;

  const vaccineEval = pkg
    ? evaluateVaccinesAndMilestones({
        ageMonths: pkg.state.weightAge.yasAy ?? 5,
        completedVaccineIdsOrNames: pkg.state.form.asiKayitlari ?? [],
        uncheckedMilestoneIds: uncheckedMilestones,
      })
    : null;

  const growthEval = pkg
    ? computeGrowthEvaluation({
        gender: pkg.state.weightAge.cinsiyet,
        ageMonths: pkg.state.weightAge.yasAy ?? 5,
        correctedAgeMonths: pkg.state.weightAge.duzeltilmisYasAy,
        useCorrectedAge,
        currentWeightKg: pkg.state.weightAge.kiloKg ?? undefined,
        currentLengthCm: pkg.state.form.boyCm,
        currentHeadCm: pkg.state.form.basCevresiCm,
        historyVisits: pkg.state.form.gecmisMuayeneler ?? [],
      })
    : null;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Daha Fazla & Ayarlar &gt; Gelişmiş</h2>
          <button type="button" className="btn" onClick={onClose}>
            Kapat ✕
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
          {[
            { id: 'muayene_sablonu', label: 'Muayene Şablonu' },
            { id: 'ses_komutu', label: 'Ses / Talimat Komutu' },
            { id: 'gecmis', label: 'Geçmiş Özeti' },
            { id: 'asi_gelisim', label: 'Aşı & Gelişim' },
            { id: 'buyume_egrisi', label: 'WHO Büyüme Eğrisi' },
            { id: 'surum_disa_aktar', label: 'Sürüm / DOCX / Kayıt' },
            { id: 'ayarlar_gelismis', label: 'Ayarlar > Gelişmiş' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              className={`btn ${activeTab === t.id ? 'btn-primary' : ''}`}
              onClick={() => setActiveTab(t.id as DrawerTab)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* 1) Dinamik Bebeğe Özel Muayene Şablonu */}
        {activeTab === 'muayene_sablonu' && (
          <div>
            {!pkg ? (
              <p>Muayene şablonunu görmek için önce ses analizini tamamlayın.</p>
            ) : (
              <div>
                <h3 style={{ fontSize: 15 }}>
                  Bebeğe Özel Muayene Şablonu ({pkg.examTemplate.yasGrubuEtiketi})
                </h3>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 12 }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                      <th style={{ padding: 6 }}>Vital Parametre</th>
                      <th style={{ padding: 6 }}>Yaşa Göre Normal</th>
                      <th style={{ padding: 6 }}>Hasta Değeri</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pkg.examTemplate.vitalAraliklar.map((v) => (
                      <tr key={v.parametre} style={{ borderBottom: '1px solid #e2e8f0' }}>
                        <td style={{ padding: 6, fontWeight: 600 }}>{v.parametre}</td>
                        <td style={{ padding: 6 }}>{v.normalAralik}</td>
                        <td
                          style={{
                            padding: 6,
                            fontWeight: 700,
                            color:
                              v.durum === 'yuksek' || v.durum === 'dusuk'
                                ? '#dc2626'
                                : v.durum === 'normal'
                                ? '#15803d'
                                : '#64748b',
                          }}
                        >
                          {v.hastaDegeri}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div style={{ marginBottom: 12, padding: 10, background: '#f8fafc', borderRadius: 8 }}>
                  <strong>Dehidratasyon Skoru ({pkg.examTemplate.dehidratasyonSkoru.olcek}): </strong>
                  <select
                    value={dehydrationScoreInput}
                    onChange={(e) => setDehydrationScoreInput(e.target.value)}
                    style={{ padding: '4px 8px', borderRadius: 6 }}
                  >
                    <option value="Hekim girer">Hekim girer</option>
                    <option value="0 – Dehidratasyon Yok">0 – Dehidratasyon Yok</option>
                    <option value="1–4 – Hafif/Orta Dehidratasyon">1–4 – Hafif/Orta Dehidratasyon</option>
                    <option value="5–8 – Ağır Dehidratasyon">5–8 – Ağır Dehidratasyon</option>
                  </select>
                </div>

                {[
                  { title: 'Genel Durum', items: pkg.examTemplate.genelDurum },
                  { title: 'Hidrasyon Bulguları', items: pkg.examTemplate.hidrasyon },
                  { title: 'Karın Muayenesi', items: pkg.examTemplate.karin },
                  { title: 'Dışkı Özellikleri', items: pkg.examTemplate.diski },
                  ...(pkg.examTemplate.kulakMuayenesi
                    ? [{ title: 'Kulak / Otoskopi (Otit Öyküsü)', items: pkg.examTemplate.kulakMuayenesi }]
                    : []),
                  { title: 'Beslenme ve Büyüme', items: pkg.examTemplate.beslenmeBuyume },
                ].map((sec) => (
                  <div key={sec.title} style={{ marginBottom: 12 }}>
                    <h4 style={{ margin: '0 0 6px 0', fontSize: 13, color: '#0369a1' }}>{sec.title}</h4>
                    {sec.items.map((f) => (
                      <div key={f.key} style={{ fontSize: 12, marginBottom: 4 }}>
                        <strong>{f.label}:</strong> {f.value}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2) Ses Komutuyla / Hekim Talimatıyla Düzenleme */}
        {activeTab === 'ses_komutu' && (
          <div>
            <h3 style={{ fontSize: 15 }}>Ses Komutuyla / Talimatla Belge Düzenleme</h3>
            {!pkg ? (
              <p>Aktif klinik paket bulunmuyor.</p>
            ) : (
              <div>
                <p style={{ fontSize: 12, color: '#475569' }}>
                  Örnek komutlar: <code>"kiloyu 6,8 yap"</code>, <code>"ateşi 38,5 yap"</code>,{' '}
                  <code>"otit öyküsünü anamneze ekle"</code>, <code>"ayırıcı tanıya laktoz intoleransı ekle"</code>
                </p>
                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                  <input
                    type="text"
                    value={voiceInput}
                    onChange={(e) => setVoiceInput(e.target.value)}
                    placeholder="Ses komutunu söyleyin veya yazın..."
                    style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      if (!voiceInput.trim()) return;
                      setVoicePreview(parseVoiceEditCommand(voiceInput, pkg));
                    }}
                  >
                    Önizle
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!defaultVoiceUndoStack.canUndo()}
                    onClick={() => {
                      const prev = defaultVoiceUndoStack.pop();
                      if (prev) {
                        onUpdatePackage(prev);
                        onToast('Son ses komutu geri alındı.');
                      }
                    }}
                  >
                    Geri Al
                  </button>
                </div>

                {voicePreview && (
                  <div style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: 12 }}>
                    {voicePreview.engellendiMi && (
                      <div className="red-flag-box">{voicePreview.engelNedeni}</div>
                    )}
                    {voicePreview.belirsizMi && (
                      <div className="yellow-warning-box">❓ {voicePreview.hekimeTekSoru}</div>
                    )}
                    {!voicePreview.engellendiMi && !voicePreview.belirsizMi && (
                      <>
                        <div style={{ fontSize: 12, marginBottom: 6 }}>
                          <strong>Hedef:</strong> {voicePreview.belge} ({voicePreview.bolum}) — İşlem:{' '}
                          {voicePreview.islem}
                        </div>
                        <div style={{ fontSize: 12, background: '#fee2e2', padding: 8, borderRadius: 6, marginBottom: 6 }}>
                          <strong>Önce:</strong> {voicePreview.onizlemeOnce}
                        </div>
                        <div style={{ fontSize: 12, background: '#dcfce7', padding: 8, borderRadius: 6, marginBottom: 10 }}>
                          <strong>Sonra:</strong> {voicePreview.onizlemeSonra}
                        </div>
                        <button
                          type="button"
                          className="btn btn-success"
                          onClick={() => {
                            const updated = applyConfirmedVoiceCommand({
                              intent: voicePreview,
                              pkg,
                            });
                            onUpdatePackage(updated);
                            setVoicePreview(null);
                            setVoiceInput('');
                            onToast('Komut uygulandı ve değişiklik kaydına yazıldı.');
                          }}
                        >
                          Uygula
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 3) Hasta Geçmişi Özeti */}
        {activeTab === 'gecmis' && (
          <div>
            <h3 style={{ fontSize: 15 }}>Hasta Geçmişi Birleştirme Özeti</h3>
            {!historySummary || !historySummary.hasHistory ? (
              <p style={{ fontSize: 13 }}>Bu hastaya ait önceki muayene kaydı bulunmuyor.</p>
            ) : (
              <div>
                {historySummary.warnings.map((w, i) => (
                  <div key={i} className="yellow-warning-box" style={{ fontSize: 12 }}>
                    ⚠️ {w}
                  </div>
                ))}
                {historySummary.linkedRows.map((r, i) => (
                  <div
                    key={i}
                    style={{
                      padding: 10,
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      marginBottom: 8,
                      fontSize: 12,
                    }}
                  >
                    <span className="source-chip source-chip-GECMIS">[GEÇMİŞ]</span> {r.ozet}{' '}
                    <a href={r.belgeBaglantisi} style={{ color: '#0284c7' }}>
                      Belgeyi Aç
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 4) Aşı ve Gelişim Takvimi */}
        {activeTab === 'asi_gelisim' && vaccineEval && (
          <div>
            <h3 style={{ fontSize: 15 }}>Ulusal Aşı ve Gelişim Takvimi ({vaccineEval.yasAy}. Ay)</h3>
            <p style={{ fontSize: 11, color: '#64748b' }}>
              Kaynak: {vaccineEval.kaynakAsi} (Son doğrulama: {vaccineEval.sonDogrulamaAsi})
            </p>
            <div style={{ fontSize: 12, marginBottom: 10 }}>
              <div>
                <strong>Yapılmış Aşılar:</strong>{' '}
                {vaccineEval.yapilmisAsilar.map((a) => `${a.asiAdi} ${a.dozSirasi}`).join(', ') || 'Yok'}
              </div>
              <div style={{ color: '#b91c1c', marginTop: 4 }}>
                <strong>Geciken Aşılar:</strong>{' '}
                {vaccineEval.gecikenAsilar.length > 0
                  ? vaccineEval.gecikenAsilar
                      .map((a) => `${a.asiAdi} ${a.dozSirasi} (${a.telafiOnerisiHekimKarari})`)
                      .join(' | ')
                  : 'Yok'}
              </div>
              <div style={{ color: '#0369a1', marginTop: 4 }}>
                <strong>Yaklaşan Aşılar:</strong>{' '}
                {vaccineEval.yaklasanAsilar
                  .map((a) => `${a.asiAdi} ${a.dozSirasi} (${a.hedefAy}. ay)`)
                  .join(', ') || 'Yok'}
              </div>
            </div>

            <h4 style={{ fontSize: 13 }}>Gelişim Basamakları Kontrol Listesi</h4>
            {vaccineEval.gelisimBasamaklari.map((m) => (
              <label key={m.id} style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
                <input
                  type="checkbox"
                  checked={m.tamamlandi}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setUncheckedMilestones((prev) => prev.filter((id) => id !== m.id));
                    } else {
                      setUncheckedMilestones((prev) => [...prev, m.id]);
                    }
                  }}
                />{' '}
                <strong>[{m.kategori}]</strong> {m.aciklama}
              </label>
            ))}
            {vaccineEval.gelisimSapmaUyarisi && (
              <div className="yellow-warning-box" style={{ marginTop: 8, fontSize: 12 }}>
                {vaccineEval.gelisimSapmaUyarisi}
              </div>
            )}
          </div>
        )}

        {/* 5) WHO Büyüme Eğrisi Grafiği */}
        {activeTab === 'buyume_egrisi' && growthEval && (
          <div>
            <h3 style={{ fontSize: 15 }}>WHO Büyüme Eğrisi Grafiği</h3>
            <p style={{ fontSize: 12, color: '#64748b' }}>{growthEval.standartKaynagi}</p>
            {pkg?.state.weightAge.prematureMi && (
              <label style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
                <input
                  type="checkbox"
                  checked={useCorrectedAge}
                  onChange={(e) => setUseCorrectedAge(e.target.checked)}
                />{' '}
                Prematüre düzeltilmiş yaşı kullan
              </label>
            )}
            {growthEval.warnings.map((w, i) => (
              <div key={i} className="yellow-warning-box" style={{ fontSize: 12 }}>
                ⚠️ {w}
              </div>
            ))}
            <div
              style={{ overflowX: 'auto', marginBottom: 10 }}
              dangerouslySetInnerHTML={{ __html: growthEval.svgChart }}
            />
            <div style={{ fontSize: 12 }}>
              Yaşa Göre Ağırlık: <strong>{growthEval.weightPercentileBand}</strong> | Boy:{' '}
              <strong>{growthEval.lengthPercentileBand}</strong> | Baş Çevresi:{' '}
              <strong>{growthEval.headPercentileBand}</strong>
            </div>
          </div>
        )}

        {/* 6) Sürüm Geçmişi / Ek Dışa Aktarım / Silinemez Değişiklik Kaydı */}
        {activeTab === 'surum_disa_aktar' && (
          <div>
            <h3 style={{ fontSize: 15 }}>Sürüm Geçmişi, Ek Dışa Aktarım & Değişiklik Kaydı</h3>
            {pkg && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(formatAllDocumentsMarkdown(pkg));
                      onToast('Tüm belgeler Markdown olarak kopyalandı.');
                    }}
                  >
                    Markdown Olarak Kopyala
                  </button>
                  <select
                    value={selectedHistoryDoc}
                    onChange={(e) => setSelectedHistoryDoc(e.target.value as ClinicalDocumentId)}
                    style={{ padding: '4px 8px', borderRadius: 6 }}
                  >
                    {Object.values(pkg.documents).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.order}. {d.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const res = exportSingleDocument(
                        pkg.documents[selectedHistoryDoc],
                        'DOCX',
                        pkg
                      );
                      if (!res.ok) {
                        onToast(res.errors?.[0] ?? 'Onay kapısı engelledi.');
                        return;
                      }
                      onToast(`${pkg.documents[selectedHistoryDoc].title} DOCX dışa aktarıma hazır.`);
                    }}
                  >
                    Seçili Belge DOCX İndir
                  </button>
                </div>

                <h4 style={{ fontSize: 13 }}>
                  Seçili Belge Sürüm Geçmişi ({pkg.documents[selectedHistoryDoc].versions.length} sürüm)
                </h4>
                {pkg.documents[selectedHistoryDoc].versions.map((v) => (
                  <div
                    key={v.versionNumber}
                    style={{
                      fontSize: 12,
                      padding: 8,
                      border: '1px solid #e2e8f0',
                      borderRadius: 6,
                      marginBottom: 6,
                    }}
                  >
                    <strong>v{v.versionNumber} ({v.kind})</strong> — {v.author} ({v.createdAt})
                  </div>
                ))}
              </div>
            )}

            <h4 style={{ fontSize: 13 }}>Silinemez Değişiklik Kaydı ({auditEntries.length} kayıt)</h4>
            <div style={{ maxHeight: 220, overflowY: 'auto', fontSize: 11 }}>
              {auditEntries.map((a) => (
                <div key={a.id} style={{ padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
                  <code>{a.hash.slice(0, 8)}</code> | <strong>{a.action}</strong> — {a.summary} ({a.actor})
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 7) Ayarlar > Gelişmiş (Üslup Öğrenme, Performans p50/p95, Kota, AB Vertex AI) */}
        {activeTab === 'ayarlar_gelismis' && (
          <div>
            <h3 style={{ fontSize: 15 }}>Hekim Üslubu Öğrenme Profili</h3>
            <div style={{ fontSize: 12, padding: 10, border: '1px solid #e2e8f0', borderRadius: 8, marginBottom: 14 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={styleProfile.learningEnabled}
                  onChange={(e) => {
                    defaultStyleProfileStore.setLearningEnabled(e.target.checked);
                    forceRerender((n) => n + 1);
                  }}
                />
                Hekim üslubu öğrenme aktif (Kimlik bilgisi içermez; klinik içeriği/dozu değiştirmez)
              </label>
              <div style={{ marginTop: 6 }}>
                Onaylı düzenleme sayısı: <strong>{styleProfile.approvedEditCount}</strong> | Cümle stili:{' '}
                <strong>{styleProfile.sentenceStyle}</strong>
              </div>
              <div style={{ marginTop: 4 }}>
                Öğrenilen kısaltmalar:{' '}
                {Object.values(styleProfile.abbreviations).length > 0
                  ? Object.values(styleProfile.abbreviations)
                      .map((a) => `${a.fromPhrase} → ${a.toAbbreviation} (${a.seenCount}x)`)
                      .join(', ')
                  : 'Henüz kalıp birikmedi'}
              </div>
              <button
                type="button"
                className="btn"
                style={{ marginTop: 8 }}
                onClick={() => {
                  defaultStyleProfileStore.resetProfile();
                  forceRerender((n) => n + 1);
                  onToast('Hekim üslup profili sıfırlandı.');
                }}
              >
                Profili Sıfırla
              </button>
            </div>

            <h3 style={{ fontSize: 15 }}>Poliklinik Performans Ölçümleri (Son 50 Muayene)</h3>
            <div style={{ fontSize: 12, padding: 10, border: '1px solid #e2e8f0', borderRadius: 8, marginBottom: 14 }}>
              <div>Örneklem: <strong>{perfStats.sampleCount}</strong> muayene</div>
              <div>
                İlk Kullanılabilir Çıktı: Ortalama <strong>{perfStats.meanFirstOutputMs} ms</strong> | p95:{' '}
                <strong>{perfStats.p95FirstOutputMs} ms</strong> (Hedef ≤5000 ms)
              </div>
              <div>
                Tam 9 Belge Paketi: Ortalama <strong>{perfStats.meanFullPackageMs} ms</strong> | p95:{' '}
                <strong>{perfStats.p95FullPackageMs} ms</strong> (Hedef ≤20000 ms)
              </div>
            </div>

            <h3 style={{ fontSize: 15 }}>AB Vertex AI & Abonelik / Kota Durumu</h3>
            <div style={{ fontSize: 12, padding: 10, border: '1px solid #e2e8f0', borderRadius: 8 }}>
              <div>Bölge: <strong>{EU_VERTEX_AI_CONFIG.region}</strong> | Veri Saklama: <strong>Sıfır Saklama (Zero Retention)</strong></div>
              <div>Temperature: <strong>{EU_VERTEX_AI_CONFIG.defaultTemperature}</strong></div>
              <div>
                Plan: <strong>{quotaState.tier.toUpperCase()}</strong> — Kullanılan Kota:{' '}
                <strong>{quotaState.usedEncounters} / {quotaState.monthlyEncounterLimit}</strong>
              </div>
            </div>
          </div>
        )}

        <footer
          style={{
            marginTop: 22,
            paddingTop: 12,
            borderTop: '1px solid #e2e8f0',
            fontSize: 12,
            color: '#475569',
            textAlign: 'center',
            fontWeight: 600,
          }}
        >
          © {APP_AUTHOR_COPYRIGHT}
        </footer>
      </div>
    </div>
  );
};
