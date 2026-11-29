import React, { useState } from 'react';
import {
  ClinicalPackageResult,
  OtcDraftItem,
  PrescriptionDraftItem,
} from '../../shared/types';
import { calculateRxDose, formatTrNumber } from '../../utils/doseEngine';

interface PrescriptionPanelProps {
  pkg: ClinicalPackageResult;
  onUpdatePackage: (next: ClinicalPackageResult) => void;
  onExportOtcFamilyCard: () => void;
}

export const PrescriptionPanel: React.FC<PrescriptionPanelProps> = ({
  pkg,
  onUpdatePackage,
  onExportOtcFamilyCard,
}) => {
  const [subTab, setSubTab] = useState<'recete_a' | 'recete_b' | 'karsilastirma'>('recete_a');
  const [manualEditId, setManualEditId] = useState<string | null>(null);
  const [manualMgInput, setManualMgInput] = useState<string>('');
  const [otcEditId, setOtcEditId] = useState<string | null>(null);
  const [otcCustomDoseInput, setOtcCustomDoseInput] = useState<string>('');

  const handleRxStatus = (
    kalemId: string,
    status: 'bekliyor' | 'onaylandi' | 'reddedildi'
  ) => {
    const updatedA: PrescriptionDraftItem[] = pkg.receteA.map((item) =>
      item.kalemId === kalemId ? { ...item, hekimOnayDurumu: status } : item
    );
    onUpdatePackage({ ...pkg, receteA: updatedA });
  };

  const handleAntibioticGateToggle = (kalemId: string, evet: boolean) => {
    const updatedA: PrescriptionDraftItem[] = pkg.receteA.map((item) =>
      item.kalemId === kalemId
        ? {
            ...item,
            antibiyotikHekimEvetOnayi: evet,
            hekimOnayDurumu: evet ? item.hekimOnayDurumu : 'bekliyor',
          }
        : item
    );
    onUpdatePackage({ ...pkg, receteA: updatedA });
  };

  const handleRxFormSelect = (kalemId: string, newFormId: string) => {
    const updatedA = pkg.receteA.map((item) => {
      if (item.kalemId !== kalemId) return item;
      const newDose = calculateRxDose({
        drug: item.drug,
        weightKg: pkg.state.weightAge.kiloKg,
        weightSource: pkg.state.weightAge.kiloKaynagi,
        ageDays: pkg.state.weightAge.yasGun,
        selectedFormId: newFormId,
        manualDoseMgOverride: item.elleDuzenlendiMi ? item.elleDuzenlenenMg : undefined,
      });
      return {
        ...item,
        secilenFormId: newFormId,
        dozSonucu: newDose,
      };
    });
    onUpdatePackage({ ...pkg, receteA: updatedA });
  };

  const handleManualDoseSave = (kalemId: string) => {
    const parsed = parseFloat(manualMgInput.replace(',', '.'));
    if (Number.isNaN(parsed) || parsed <= 0) return;

    const updatedA = pkg.receteA.map((item) => {
      if (item.kalemId !== kalemId) return item;
      const newDose = calculateRxDose({
        drug: item.drug,
        weightKg: pkg.state.weightAge.kiloKg,
        weightSource: pkg.state.weightAge.kiloKaynagi,
        ageDays: pkg.state.weightAge.yasGun,
        selectedFormId: item.secilenFormId,
        manualDoseMgOverride: parsed,
      });
      return {
        ...item,
        dozSonucu: newDose,
        elleDuzenlendiMi: true,
        elleDuzenlenenMg: parsed,
        hekimOnayDurumu: 'bekliyor' as const,
      };
    });

    const anyLocked = updatedA.some((i) => i.dozSonucu.kilitli);
    onUpdatePackage({
      ...pkg,
      receteA: updatedA,
      receteKilitliMi: anyLocked,
    });
    setManualEditId(null);
    setManualMgInput('');
  };

  const handleOtcStatus = (
    kalemId: string,
    status: 'bekliyor' | 'onaylandi' | 'reddedildi'
  ) => {
    const updatedB: OtcDraftItem[] = pkg.receteB.map((item) =>
      item.kalemId === kalemId ? { ...item, hekimOnayDurumu: status } : item
    );
    onUpdatePackage({ ...pkg, receteB: updatedB });
  };

  const handleOtcRemove = (kalemId: string) => {
    const updatedB: OtcDraftItem[] = pkg.receteB.filter(
      (item) => item.kalemId !== kalemId
    );
    onUpdatePackage({ ...pkg, receteB: updatedB });
  };

  const handleOtcDoseSave = (kalemId: string) => {
    if (!otcCustomDoseInput.trim()) return;
    const cleanDose = otcCustomDoseInput.trim();
    const updatedB: OtcDraftItem[] = pkg.receteB.map((item) =>
      item.kalemId === kalemId
        ? {
            ...item,
            elleDuzenlendiMi: true,
            elleDuzenlenenDozSatiri: cleanDose,
            hekimOnayDurumu: 'bekliyor',
            dozSonucu: {
              ...item.dozSonucu,
              manualOverrideActive: true,
              displayDoseLine: `Doz: ${cleanDose}`,
              familyPlainDoseLine: cleanDose,
            },
          }
        : item
    );
    onUpdatePackage({ ...pkg, receteB: updatedB });
    setOtcEditId(null);
    setOtcCustomDoseInput('');
  };

  return (
    <div style={{ marginTop: 10 }}>
      {pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' && (
        <div className="yellow-warning-box">
          ⚠️ TAHMİNİ KİLO – doz öncesi gerçek kiloyu teyit edin. Doz tahmini kiloya ({formatTrNumber(pkg.state.weightAge.kiloKg ?? 0)} kg) göre hesaplandı.
        </div>
      )}

      {pkg.receteKilitliMi && (
        <div className="red-flag-box">
          <strong>🔒 Taslak – Kilitli:</strong>{' '}
          {pkg.receteKilitNedenleri.join(' | ') || 'Güvenlik veya aralık dışı doz kilidi aktif.'}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <button
          type="button"
          className={`btn ${subTab === 'recete_a' ? 'btn-primary' : ''}`}
          onClick={() => setSubTab('recete_a')}
        >
          REÇETE A – Hekim Reçetesi ({pkg.receteA.length})
        </button>
        <button
          type="button"
          className={`btn ${subTab === 'recete_b' ? 'btn-primary' : ''}`}
          onClick={() => setSubTab('recete_b')}
        >
          REÇETE B – OTC / Reçetesiz Destek ({pkg.receteB.length})
        </button>
        <button
          type="button"
          className={`btn ${subTab === 'karsilastirma' ? 'btn-primary' : ''}`}
          onClick={() => setSubTab('karsilastirma')}
        >
          Karşılaştırma Görünümü (Reçeteli | OTC)
        </button>
        <button
          type="button"
          className="btn"
          onClick={onExportOtcFamilyCard}
          title="Yalnızca hekim onayladıktan sonra üretilir"
        >
          Evde Bakım ve OTC Öneri Kartı PDF
        </button>
      </div>

      {subTab === 'recete_a' && (
        <div>
          {pkg.receteA.length === 0 ? (
            <p style={{ fontSize: 13, color: '#475569' }}>
              Ön tanılar için doğrudan reçeteli ilaç adayı seçilmedi; destek tedavi önerileri aşağıdadır.
            </p>
          ) : (
            pkg.receteA.map((item) => (
              <div
                key={item.kalemId}
                style={{
                  border: item.dozSonucu.kilitli ? '2px solid #dc2626' : '1px solid #cbd5e1',
                  borderRadius: 8,
                  padding: 12,
                  marginBottom: 10,
                  background: item.hekimOnayDurumu === 'reddedildi' ? '#f8fafc' : '#ffffff',
                  opacity: item.hekimOnayDurumu === 'reddedildi' ? 0.6 : 1,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <strong>{item.drug.etkin_madde}</strong>
                    {item.drug.ticari_ornekler.length > 0 && (
                      <span style={{ fontSize: 12, color: '#0369a1', fontWeight: 600 }}>
                        {' '}
                        ({item.drug.ticari_ornekler.slice(0, 3).join(', ')})
                      </span>
                    )}{' '}
                    <span style={{ fontSize: 12, color: '#64748b' }}>
                      [{item.yol} — Kutu tahmini: {item.dozSonucu.estimatedBottlesOrBoxes ?? 1}]
                    </span>
                    <span className="draft-tag" style={{ marginLeft: 8 }}>
                      {item.hekimOnayDurumu === 'onaylandi'
                        ? 'Hekim Onayladı'
                        : item.hekimOnayDurumu === 'reddedildi'
                        ? 'Reddedildi'
                        : 'Hekim onayı bekliyor'}
                    </span>
                    {item.elleDuzenlendiMi && (
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          padding: '2px 7px',
                          borderRadius: 4,
                          background: '#ede9fe',
                          color: '#5b21b6',
                          fontWeight: 700,
                        }}
                      >
                        Elle düzenlendi (Motor önerisi: {formatTrNumber(item.dozSonucu.engineSuggestedMgPerDose ?? 0)} mg /{' '}
                        {formatTrNumber(item.dozSonucu.engineSuggestedMlPerDose ?? 0)} mL)
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-success"
                      disabled={
                        item.dozSonucu.kilitli ||
                        (item.drug.antibiyotik_mi && !item.antibiyotikHekimEvetOnayi)
                      }
                      onClick={() => handleRxStatus(item.kalemId, 'onaylandi')}
                    >
                      Kabul
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setManualEditId(item.kalemId);
                        setManualMgInput(String(item.dozSonucu.mgPerDose ?? ''));
                      }}
                    >
                      Doz Düzenle
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => handleRxStatus(item.kalemId, 'reddedildi')}
                    >
                      Ret
                    </button>
                  </div>
                </div>

                {/* Çok formlu ürünlerde form seçimi */}
                <div style={{ marginTop: 6, fontSize: 12 }}>
                  <label>
                    Ürün Formu:{' '}
                    <select
                      value={item.secilenFormId}
                      onChange={(e) => handleRxFormSelect(item.kalemId, e.target.value)}
                      style={{ padding: '2px 6px', borderRadius: 4 }}
                    >
                      {item.drug.formlar.map((f) => (
                        <option key={f.form_id} value={f.form_id}>
                          {f.ad} ({f.konsantrasyon_etiketi})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ marginTop: 6, fontWeight: 700, fontSize: 14 }}>
                  {item.dozSonucu.displayDoseLine}
                </div>
                <div className="dose-calc-gray">{item.dozSonucu.formulaSummaryLine}</div>

                {manualEditId === item.kalemId && (
                  <div style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="text"
                      value={manualMgInput}
                      onChange={(e) => setManualMgInput(e.target.value)}
                      placeholder="Tek doz mg girin"
                      style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #94a3b8' }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => handleManualDoseSave(item.kalemId)}
                    >
                      Kaydet
                    </button>
                    <button type="button" className="btn" onClick={() => setManualEditId(null)}>
                      İptal
                    </button>
                  </div>
                )}

                {item.drug.antibiyotik_mi && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: 8,
                      background: '#fff7ed',
                      border: '1px solid #fdba74',
                      borderRadius: 6,
                      fontSize: 12,
                    }}
                  >
                    <label style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={item.antibiyotikHekimEvetOnayi}
                        onChange={(e) => handleAntibioticGateToggle(item.kalemId, e.target.checked)}
                      />
                      Ampirik antibiyotik başlatılsın mı? (Evet – Son karar hekime aittir)
                    </label>
                    {item.kulturAntibiyogramNotu && (
                      <div style={{ marginTop: 4, color: '#9a3412' }}>
                        📌 {item.kulturAntibiyogramNotu}
                      </div>
                    )}
                  </div>
                )}

                {item.cakismaUyarilari.map((w, idx) => (
                  <div
                    key={idx}
                    style={{
                      marginTop: 6,
                      fontSize: 12,
                      color: '#b45309',
                      background: '#fef3c7',
                      padding: '4px 8px',
                      borderRadius: 4,
                    }}
                  >
                    ⚠️ {w}
                  </div>
                ))}

                {item.dozSonucu.redAlerts.map((ra, idx) => (
                  <div
                    key={idx}
                    style={{
                      marginTop: 6,
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#991b1b',
                      background: '#fee2e2',
                      padding: '6px 8px',
                      borderRadius: 4,
                    }}
                  >
                    🚨 {ra}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'recete_b' && (
        <div>
          {pkg.otcKirmiziBayrakUyarisi && (
            <div className="red-flag-box" data-testid="otc-redflag-warning">
              🚨 <strong>{pkg.otcKirmiziBayrakUyarisi}</strong>
            </div>
          )}

          {pkg.receteB.map((otc) => (
            <div
              key={otc.kalemId}
              style={{
                border: '1px solid #cbd5e1',
                borderRadius: 8,
                padding: 12,
                marginBottom: 10,
                background: otc.hekimOnayDurumu === 'reddedildi' ? '#f8fafc' : '#ffffff',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong>{otc.product.etkin_madde}</strong>
                  {otc.product.ticari_urun_ornekleri.length > 0 && (
                    <span style={{ fontSize: 12, color: '#0369a1', fontWeight: 600 }}>
                      {' '}
                      ({otc.product.ticari_urun_ornekleri.slice(0, 3).join(', ')})
                    </span>
                  )}{' '}
                  <span style={{ fontSize: 12, color: '#475569' }}>({otc.ornekUrunNotu})</span>
                  <span className="draft-tag" style={{ marginLeft: 8 }}>
                    {otc.hekimOnayDurumu === 'onaylandi'
                      ? 'Hekim Onayladı'
                      : otc.hekimOnayDurumu === 'reddedildi'
                      ? 'Reddedildi'
                      : 'TASLAK – Hekim onayı bekliyor'}
                  </span>
                  {otc.elleDuzenlendiMi && (
                    <span
                      style={{
                        marginLeft: 8,
                        fontSize: 11,
                        padding: '2px 7px',
                        borderRadius: 4,
                        background: '#ede9fe',
                        color: '#5b21b6',
                        fontWeight: 700,
                      }}
                    >
                      Elle düzenlendi
                    </span>
                  )}
                  {otc.kaynakSorguRozeti && (
                    <div
                      style={{
                        marginTop: 5,
                        display: 'inline-block',
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: '#ecfdf5',
                        color: '#047857',
                        border: '1px solid #6ee7b7',
                      }}
                      data-testid={`otc-source-badge-${otc.product.id}`}
                    >
                      {otc.kaynakSorguRozeti}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-success"
                    onClick={() => handleOtcStatus(otc.kalemId, 'onaylandi')}
                  >
                    Kabul
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setOtcEditId(otc.kalemId);
                      setOtcCustomDoseInput(otc.dozSonucu.displayDoseLine.replace(/^Doz:\s*/, ''));
                    }}
                  >
                    Doz Düzenle
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => handleOtcRemove(otc.kalemId)}
                  >
                    Çıkar
                  </button>
                </div>
              </div>

              <div style={{ marginTop: 6, fontWeight: 700, fontSize: 14 }}>
                {otc.dozSonucu.displayDoseLine}
              </div>
              <div className="dose-calc-gray">{otc.dozSonucu.formulaSummaryLine}</div>

              {otcEditId === otc.kalemId && (
                <div style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="text"
                    value={otcCustomDoseInput}
                    onChange={(e) => setOtcCustomDoseInput(e.target.value)}
                    placeholder="Örn. 10 mg (5 mL) × 1/gün × 10 gün"
                    style={{ flex: 1, padding: '4px 8px', borderRadius: 6, border: '1px solid #94a3b8' }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleOtcDoseSave(otc.kalemId)}
                  >
                    Kaydet
                  </button>
                  <button type="button" className="btn" onClick={() => setOtcEditId(null)}>
                    İptal
                  </button>
                </div>
              )}

              <div
                style={{
                  marginTop: 8,
                  fontSize: 12,
                  background: '#f8fafc',
                  padding: 8,
                  borderRadius: 6,
                }}
              >
                <div>• <strong>Ne zaman başlanır:</strong> {otc.product.aile_bilgilendirme.ne_zaman_baslanir}</div>
                <div>• <strong>Kaç gün kullanılır:</strong> {otc.product.aile_bilgilendirme.kac_gun_kullanilir}</div>
                <div>• <strong>Doktora dönüş durumları:</strong> {otc.product.aile_bilgilendirme.doktora_donus_durumlari}</div>
                <div>• <strong>Kaynak:</strong> {otc.product.kaynak} (Son doğrulama: {otc.product.son_dogrulama_tarihi})</div>
              </div>

              {otc.cakismaUyarilari.map((cw, idx) => (
                <div
                  key={idx}
                  style={{
                    marginTop: 6,
                    fontSize: 12,
                    color: '#991b1b',
                    background: '#fee2e2',
                    padding: '4px 8px',
                    borderRadius: 4,
                    fontWeight: 700,
                  }}
                >
                  ⚠️ {cw}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {subTab === 'karsilastirma' && (
        <div>
          {pkg.moduleA.on_tanilar.map((diag) => {
            const matchingA = pkg.receteA.filter((r) => r.iliskiliOnTaniId === diag.id);
            const matchingB = pkg.receteB.filter((o) => o.iliskiliOnTaniId === diag.id);
            return (
              <div
                key={diag.id}
                style={{
                  border: '1px solid #cbd5e1',
                  borderRadius: 8,
                  padding: 12,
                  marginBottom: 10,
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 8 }}>
                  {diag.duzenlenmisAd ?? diag.ad} ({diag.icd10})
                </div>
                <div className="comparison-grid">
                  <div style={{ background: '#f8fafc', padding: 10, borderRadius: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#0369a1', marginBottom: 4 }}>
                      Reçeteli Seçenek (Reçete A)
                    </div>
                    {matchingA.length > 0 ? (
                      matchingA.map((a) => (
                        <div key={a.kalemId} style={{ fontSize: 13, marginBottom: 4 }}>
                          • <strong>{a.drug.etkin_madde}</strong>
                          {a.drug.ticari_ornekler.length > 0
                            ? ` (${a.drug.ticari_ornekler.slice(0, 3).join(', ')})`
                            : ''}
                          : {a.dozSonucu.displayDoseLine}
                        </div>
                      ))
                    ) : (
                      <span style={{ fontSize: 12, color: '#64748b' }}>
                        Rutin reçeteli ilaç önerilmedi (izlem / kültür sonucu beklenir).
                      </span>
                    )}
                  </div>
                  <div style={{ background: '#f0fdf4', padding: 10, borderRadius: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#15803d', marginBottom: 4 }}>
                      OTC / Destek Seçenek (Reçete B)
                    </div>
                    {matchingB.length > 0 ? (
                      matchingB.map((b) => (
                        <div key={b.kalemId} style={{ fontSize: 13, marginBottom: 4 }}>
                          • <strong>{b.product.etkin_madde}</strong>
                          {b.product.ticari_urun_ornekleri.length > 0
                            ? ` (${b.product.ticari_urun_ornekleri.slice(0, 3).join(', ')})`
                            : ''}
                          : {b.dozSonucu.displayDoseLine}
                        </div>
                      ))
                    ) : (
                      <span style={{ fontSize: 12, color: '#64748b' }}>Genel sıvı/beslenme desteği</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Engelli / Yaş Altı / Doğrulanmamış İlaçlar Güvenlik Özeti */}
      <details style={{ marginTop: 10, fontSize: 12 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#b91c1c' }}>
          Güvenlik Duvarı: Engelli / Yaş Altı / Doğrulanmamış Ürünler ({pkg.engelliIlaclar.length})
        </summary>
        <ul style={{ marginTop: 6, paddingLeft: 18 }}>
          {pkg.engelliIlaclar.map((b) => (
            <li key={b.id} style={{ marginBottom: 4 }}>
              <strong>[{b.sebepKodu}] {b.etkinMadde}:</strong> {b.gerekce}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
};
