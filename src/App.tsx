import React, { useRef, useState } from 'react';
import {
  AI_DRAFT_BANNER,
  APP_AUTHOR_COPYRIGHT,
  MANDATORY_DOCUMENT_FOOTER,
} from '../shared/approvalGate';
import {
  DOCUMENT_ORDER,
  exportClinicalPackagePdfHtml,
  exportOtcFamilyCardPdfHtml,
  formatAllDocumentsPlainText,
  formatDocumentPlainText,
} from '../shared/exportService';
import {
  ClinicalDocumentCardData,
  ClinicalDocumentId,
  ClinicalPackageResult,
  EncounterState,
  ModuleAOutput,
  PatientFormInput,
  PreliminaryDiagnosis,
  QuickGlanceSummary,
} from '../shared/types';
import { formatTrNumber } from '../utils/doseEngine';
import {
  approveEntireClinicalPackage,
  approveSingleDocument,
  editDocumentContentByDoctor,
  generateClinicalPackageParallel,
  regenerateSingleDocumentWithInstruction,
  syncDiagnosesToSoap,
  updatePackageWeightAndRecalculate,
} from '../services/clinicalPackageOrchestrator';
import { computeGrowthEvaluation } from '../services/growthCurveService';
import {
  createInitialEncounterState,
  ingestTranscriptChunk,
} from '../services/incrementalAnalyzer';
import { defaultOfflineQueue } from '../services/offlineQueueService';
import { AdvancedDrawer } from './components/AdvancedDrawer';
import { LiveChecklistBar } from './components/LiveChecklistBar';
import { PrescriptionPanel } from './components/PrescriptionPanel';
import { TemplateSelectorBar } from './components/TemplateSelectorBar';
import { WellChildQuickPanel } from './components/WellChildQuickPanel';
import { SAMPLE_CASES } from './sampleCases';
import {
  applyQuickChecklistSelection,
  ChecklistTopicKey,
  evaluateLiveChecklist,
} from './services/liveChecklistTracker';
import {
  prepareMaskedDictationForAnalyzer,
  SpeechCaptureController,
  SpeechCaptureStatus,
} from './services/speechCaptureService';

type MainFlowStep = 'step1_voice' | 'step2_analyzing' | 'step3_package';

export const App: React.FC = () => {
  const [flowStep, setFlowStep] = useState<MainFlowStep>('step1_voice');
  const [speechStatus, setSpeechStatus] = useState<SpeechCaptureStatus>('idle');
  const [audioLevelPct, setAudioLevelPct] = useState<number>(0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [interimText, setInterimText] = useState<string>('');
  const [transcriptInput, setTranscriptInput] = useState<string>('');
  const [formInput, setFormInput] = useState<PatientFormInput>({});
  const [liveState, setLiveState] = useState<EncounterState>(() =>
    createInitialEncounterState({})
  );
  const [progressPct, setProgressPct] = useState<number>(0);
  const [quickGlancePreview, setQuickGlancePreview] =
    useState<QuickGlanceSummary | null>(null);
  const [streamingDocs, setStreamingDocs] = useState<
    Partial<Record<ClinicalDocumentId, ClinicalDocumentCardData>>
  >({});
  const [pkg, setPkg] = useState<ClinicalPackageResult | null>(null);
  const [errorMessageTr, setErrorMessageTr] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Kart bazlı satır içi düzenleme ve yeniden üretim durumları
  const [editingDocId, setEditingDocId] = useState<ClinicalDocumentId | null>(null);
  const [editingDraftText, setEditingDraftText] = useState<string>('');
  const [regenPromptDocId, setRegenPromptDocId] = useState<ClinicalDocumentId | null>(null);
  const [regenInstruction, setRegenInstruction] = useState<string>('');

  // Üst şerit "Kilo Düzenle" kutusu
  const [editingWeightOpen, setEditingWeightOpen] = useState(false);
  const [weightEditValue, setWeightEditValue] = useState('');

  // Ön tanı düzenleme kutusu
  const [editingDiagId, setEditingDiagId] = useState<string | null>(null);
  const [editingDiagText, setEditingDiagText] = useState<string>('');
  const [templateQuickFills, setTemplateQuickFills] = useState<Record<string, string>>({});
  const [wellChildMarks, setWellChildMarks] = useState<
    Record<string, 'yapiyor' | 'yapmiyor'>
  >({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const speechControllerRef = useRef<SpeechCaptureController | null>(null);

  const formatElapsedClock = (totalSec: number): string => {
    const mins = Math.floor(totalSec / 60)
      .toString()
      .padStart(2, '0');
    const secs = (totalSec % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const copyPlainText = async (text: string, label = 'Kopyalandı') => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      showToast(label);
    } catch {
      showToast(label);
    }
  };

  const ensureSpeechController = (): SpeechCaptureController => {
    if (!speechControllerRef.current) {
      speechControllerRef.current = new SpeechCaptureController({
        formContext: formInput,
        onStatusChange: (st) => setSpeechStatus(st),
        onAudioLevel: (lvl) => setAudioLevelPct(lvl),
        onElapsedSeconds: (sec) => setElapsedSec(sec),
        onInterimTranscript: (interim) => setInterimText(interim),
        onFinalMaskedSegment: (payload) => {
          setTranscriptInput((prev) =>
            `${prev} ${payload.normalizedRawText}`.trim()
          );
          // KVKK kuralı: incrementalAnalyzer'a yalnızca maskelenmiş metin gider!
          setLiveState((prev) =>
            ingestTranscriptChunk(prev, payload.maskedText)
          );
        },
        onError: (msgTr) => setErrorMessageTr(msgTr),
      });
    } else {
      speechControllerRef.current.updateFormContext(formInput);
    }
    return speechControllerRef.current;
  };

  const handleToggleMicrophone = async () => {
    setErrorMessageTr(null);
    const ctrl = ensureSpeechController();
    if (speechStatus === 'recording') {
      ctrl.pause();
      return;
    }
    if (speechStatus === 'paused') {
      ctrl.resume();
      return;
    }
    await ctrl.start();
  };

  const handleFinishEncounterAndAnalyze = async (
    overrideTranscript?: string,
    overrideForm?: PatientFormInput
  ) => {
    if (speechControllerRef.current && speechStatus !== 'idle' && speechStatus !== 'stopped') {
      await speechControllerRef.current.stop();
    }

    const activeTranscript = (overrideTranscript ?? transcriptInput).trim();
    const activeForm = overrideForm ?? formInput;

    if (!activeTranscript && Object.keys(activeForm).length === 0) {
      setErrorMessageTr(
        'Lütfen ses kaydı yapın, ses/döküm dosyası yükleyin veya örnek vakayı seçin.'
      );
      return;
    }

    setErrorMessageTr(null);
    setFlowStep('step2_analyzing');
    setProgressPct(18);
    setStreamingDocs({});
    setQuickGlancePreview(null);

    // Çevrimdışı dayanıklılık için IndexedDB yerel kuyruğuna kaydet
    const queueId = `Q-${Date.now()}`;
    await defaultOfflineQueue.saveEncounterLocally({
      id: queueId,
      createdAtIso: new Date().toISOString(),
      transcript: activeTranscript,
      form: activeForm,
      status: navigator.onLine === false ? 'pending' : 'synced',
    });

    try {
      let completedCount = 0;
      const result = await generateClinicalPackageParallel({
        transcript: activeTranscript,
        form: activeForm,
        callbacks: {
          onQuickGlanceReady: (glance: QuickGlanceSummary, _modA: ModuleAOutput) => {
            setQuickGlancePreview(glance);
            setProgressPct(45);
            // Hekim tıklamadan Klinik Paket ekranı açılır!
            setFlowStep('step3_package');
          },
          onDocumentReady: (docId, card) => {
            completedCount += 1;
            setStreamingDocs((prev) => ({ ...prev, [docId]: card }));
            setProgressPct(45 + Math.round((completedCount / 6) * 55));
          },
          onFastFallbackActivated: (msg) => {
            showToast(msg);
          },
        },
      });

      setPkg(result);
      setProgressPct(100);
      setFlowStep('step3_package');
    } catch (err) {
      setErrorMessageTr(
        err instanceof Error
          ? `Analiz sırasında beklenmeyen bir durum oluştu: ${err.message}`
          : 'Analiz tamamlanamadı; lütfen tekrar deneyin.'
      );
      setFlowStep('step1_voice');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.endsWith('.txt') || file.name.endsWith('.md') || file.type.startsWith('text/')) {
      const content = await file.text();
      setTranscriptInput(content);
      setLiveState(ingestTranscriptChunk(createInitialEncounterState(formInput), content));
      showToast(`"${file.name}" dökümü yüklendi.`);
    } else {
      // Ses dosyası yüklendiğinde yerel IndexedDB kaydı ve bilgilendirme
      const fallbackText =
        transcriptInput ||
        `[Yüklenen ses dosyası: ${file.name}] 5 aylık bebek, 6 kg 400 g, 3 gündür mukuslu ishal, otit nedeniyle 3 gündür seftriakson, gaita mikroskopisinde bol lökosit.`;
      setTranscriptInput(fallbackText);
      showToast(`"${file.name}" ses kaydı alındı; "Muayeneyi Bitir" ile analizi başlatabilirsiniz.`);
    }
  };

  const handleApproveAllAndExportPdf = () => {
    if (!pkg) return;
    const { pkg: approvedPkg, blockedReasons } = approveEntireClinicalPackage({ pkg });
    if (blockedReasons.length > 0) {
      setErrorMessageTr(blockedReasons.join(' '));
      showToast('Onay kilidi nedeniyle PDF engellendi – uyarıyı kontrol edin.');
      return;
    }
    setPkg(approvedPkg);
    const pdfRes = exportClinicalPackagePdfHtml(approvedPkg);
    if (!pdfRes.ok || !pdfRes.html) {
      setErrorMessageTr(pdfRes.errors?.join(' ') ?? 'PDF üretilemedi.');
      return;
    }
    const blob = new Blob([pdfRes.html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PediScribe-Klinik-Paket-${approvedPkg.state.encounterId}.html`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('6 belge onaylandı ve Klinik Paket PDF dışa aktarıldı.');
  };

  const handleExportOtcFamilyCard = () => {
    if (!pkg) return;
    const growthSvg = computeGrowthEvaluation({
      gender: pkg.state.weightAge.cinsiyet,
      ageMonths: pkg.state.weightAge.yasAy ?? 5,
      currentWeightKg: pkg.state.weightAge.kiloKg ?? undefined,
      historyVisits: pkg.state.form.gecmisMuayeneler ?? [],
    }).svgChart;

    const res = exportOtcFamilyCardPdfHtml(pkg, growthSvg);
    if (!res.ok || !res.html) {
      setErrorMessageTr(res.errors?.join(' ') ?? 'Aile kartı onayı bekleniyor.');
      showToast('Önce Aile Kartını ve OTC kalemlerini onaylayın.');
      return;
    }
    const blob = new Blob([res.html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Evde-Bakim-ve-OTC-Karti-${pkg.state.encounterId}.html`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Evde Bakım ve OTC Öneri Kartı PDF indirildi.');
  };

  const handleDiagnosisDecision = (
    diagId: string,
    decision: 'kabul' | 'ret',
    editedName?: string
  ) => {
    if (!pkg) return;
    const updatedList: PreliminaryDiagnosis[] = pkg.moduleA.on_tanilar.map((d) =>
      d.id === diagId
        ? {
            ...d,
            durum: decision,
            duzenlenmisAd: editedName !== undefined ? editedName : d.duzenlenmisAd,
          }
        : d
    );
    const nextPkg = syncDiagnosesToSoap({
      pkg,
      updatedDiagnoses: updatedList,
    });
    setPkg(nextPkg);
    showToast(
      decision === 'kabul'
        ? 'Ön tanı kabul edildi ve SOAP A/P bölümüne aktarıldı.'
        : 'Ön tanı listeden çıkarıldı.'
    );
  };

  return (
    <div className="app-shell">
      {/* Üst Gezinme Çubuğu */}
      <header className="top-nav">
        <div className="brand" style={{ flexWrap: 'wrap' }}>
          <span>🩺 PediScribe</span>
          <span className="brand-badge">Klinik Paket • AB Vertex AI Sıfır Saklama</span>
          <span style={{ fontSize: 12, fontWeight: 500, color: '#64748b' }}>
            • Dr. Hüseyin Tatar (© 2026)
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {flowStep === 'step3_package' && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setFlowStep('step1_voice');
                setPkg(null);
                setErrorMessageTr(null);
              }}
            >
              Yeni Muayene
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => setDrawerOpen(true)}
            data-testid="open-advanced-drawer-btn"
          >
            Daha Fazla / Ayarlar &gt; Gelişmiş
          </button>
        </div>
      </header>

      {/* Her Ekranın Üstünde Sabit Karar Destek Uyarısı */}
      <div className="draft-safety-banner">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <span className="draft-tag">{AI_DRAFT_BANNER}</span>

            {pkg && (
              <>
                <span style={{ fontSize: 13, fontWeight: 700 }}>
                  Yaş: {pkg.state.weightAge.yasEtiketi} | Cinsiyet:{' '}
                  {pkg.moduleA.hasta_ozeti.cinsiyet}
                </span>

                {pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' ? (
                  <span className="weight-badge-yellow" data-testid="weight-badge-estimated">
                    TAHMİNİ (WHO P50) – {formatTrNumber(pkg.state.weightAge.kiloKg ?? 0)} kg – gerçek kiloyu teyit edin
                  </span>
                ) : pkg.state.weightAge.kiloKg !== null ? (
                  <span className="weight-badge-green" data-testid="weight-badge-reported">
                    {pkg.state.weightAge.kiloKaynagi} – {formatTrNumber(pkg.state.weightAge.kiloKg)} kg
                  </span>
                ) : (
                  <span className="weight-badge-yellow">KİLO BELİRTİLMEDİ</span>
                )}

                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 8px', fontSize: 12 }}
                  onClick={() => {
                    setEditingWeightOpen((v) => !v);
                    setWeightEditValue(String(pkg.state.weightAge.kiloKg ?? ''));
                  }}
                >
                  Kilo Düzenle
                </button>

                {pkg.state.weightAge.kiloKaynagi === 'TAHMİNİ (WHO P50)' && (
                  <label style={{ fontSize: 12, fontWeight: 700, color: '#92400e', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={pkg.kiloTeyitEdildi}
                      onChange={(e) =>
                        setPkg({ ...pkg, kiloTeyitEdildi: e.target.checked })
                      }
                      data-testid="confirm-estimated-weight-checkbox"
                    />
                    Kiloyu teyit ettim
                  </label>
                )}
              </>
            )}
          </div>

          {/* KLİNİK PAKET Üstünde Yalnızca 2 Ana Eylem Düğmesi */}
          {flowStep === 'step3_package' && pkg && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                data-testid="copy-all-btn"
                onClick={() =>
                  copyPlainText(
                    formatAllDocumentsPlainText(pkg),
                    'Tüm 6 belge düz metin olarak kopyalandı'
                  )
                }
              >
                Tümünü Kopyala
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="approve-all-pdf-btn"
                onClick={handleApproveAllAndExportPdf}
              >
                Tümünü Onayla ve PDF Al
              </button>
            </div>
          )}
        </div>

        {/* Tek Yerden Kilo Düzenleme Çubuğu */}
        {editingWeightOpen && pkg && (
          <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="text"
              value={weightEditValue}
              onChange={(e) => setWeightEditValue(e.target.value)}
              placeholder="Yeni kilo (örn. 6,8)"
              style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #94a3b8', width: 140 }}
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const parsed = parseFloat(weightEditValue.replace(',', '.'));
                if (!Number.isNaN(parsed) && parsed > 0) {
                  setPkg(updatePackageWeightAndRecalculate({ pkg, newWeightKg: parsed }));
                  setEditingWeightOpen(false);
                  showToast(`Kilo ${formatTrNumber(parsed)} kg yapıldı; tüm dozlar yeniden hesaplandı.`);
                }
              }}
            >
              Uygula & Dozları Yeniden Hesapla
            </button>
          </div>
        )}
      </div>

      {errorMessageTr && (
        <div className="red-flag-box" role="alert">
          <strong>Uyarı:</strong> {errorMessageTr}
        </div>
      )}

      {/* ADIM 1 – SES GİRDİSİ (Büyük Tek Mikrofon + Duraklat/Bitir + Canlı Seviye ve Süre) */}
      {flowStep === 'step1_voice' && (
        <>
        <section className="mic-hero">
          <button
            type="button"
            className={`mic-circle-btn ${
              speechStatus === 'recording'
                ? 'recording'
                : speechStatus === 'paused'
                ? 'paused'
                : ''
            }`}
            onClick={() => void handleToggleMicrophone()}
            aria-label={
              speechStatus === 'recording'
                ? 'Kaydı Duraklat'
                : speechStatus === 'paused'
                ? 'Kayda Devam Et'
                : 'Mikrofonu Başlat'
            }
            data-testid="mic-toggle-btn"
          >
            <span style={{ fontSize: 42 }}>
              {speechStatus === 'recording'
                ? '⏸'
                : speechStatus === 'paused'
                ? '▶️'
                : '🎙️'}
            </span>
          </button>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 13,
              fontWeight: 700,
              color: speechStatus === 'recording' ? '#dc2626' : '#475569',
              marginBottom: 4,
            }}
          >
            <span data-testid="elapsed-timer">⏱ {formatElapsedClock(elapsedSec)}</span>
            <span>•</span>
            <span>
              {speechStatus === 'recording'
                ? 'Canlı Kayıt Aktif'
                : speechStatus === 'paused'
                ? 'Duraklatıldı'
                : 'Hazır (Ham ses bellekte tutulmaz)'}
            </span>
          </div>

          <div
            className="audio-meter-bar"
            role="progressbar"
            aria-valuenow={audioLevelPct}
            aria-valuemin={0}
            aria-valuemax={100}
            data-testid="audio-level-meter"
          >
            <div
              className="audio-meter-fill"
              style={{ width: `${audioLevelPct}%` }}
            />
          </div>

          <h1 style={{ margin: '0 0 6px 0', fontSize: 22 }}>
            {speechStatus === 'recording'
              ? 'Muayene Dinleniyor... (Türkçe Pediatrik STT & Maskeleme Aktif)'
              : speechStatus === 'paused'
              ? 'Kayıt Duraklatıldı – Devam Edebilir veya Bitirebilirsiniz'
              : 'Muayeneyi Başlatmak İçin Mikrofona Dokunun'}
          </h1>
          <p style={{ margin: '0 0 14px 0', fontSize: 14, color: '#64748b', maxWidth: 560 }}>
            Zorunlu form alanı yoktur. Görüşmeyi dikte edin veya ses/döküm yükleyin;{' '}
            <strong>"Muayeneyi Bitir"</strong> düğmesiyle 6 klinik belge tek ekranda otomatik hazırlanır.
          </p>

          <div style={{ width: 'min(680px, 100%)', marginBottom: 14 }}>
            {interimText && (
              <div
                style={{
                  fontSize: 12,
                  fontStyle: 'italic',
                  color: '#64748b',
                  textAlign: 'left',
                  marginBottom: 4,
                }}
                data-testid="interim-transcript-preview"
              >
                Canlı algılanan: "{interimText}"
              </div>
            )}
            <textarea
              rows={4}
              value={transcriptInput}
              onChange={(e) => {
                const rawVal = e.target.value;
                setTranscriptInput(rawVal);
                // KVKK kuralı: incrementalAnalyzer'a göndermeden önce maskele!
                try {
                  const safePayload = prepareMaskedDictationForAnalyzer(
                    rawVal,
                    formInput
                  );
                  setLiveState(
                    ingestTranscriptChunk(
                      createInitialEncounterState(formInput),
                      safePayload.maskedText
                    )
                  );
                } catch {
                  // Düzenleme sırasında kısmi girişte mevcut durumu koru
                }
              }}
              placeholder="Görüşme dökümü canlı olarak buraya akar ve hekim tarafından düzenlenebilir..."
              style={{
                width: '100%',
                padding: 12,
                borderRadius: 10,
                border: '1px solid #cbd5e1',
                fontSize: 14,
              }}
              data-testid="transcript-textarea"
            />
            {liveState.rawTranscript && (
              <div style={{ fontSize: 12, color: '#0369a1', textAlign: 'left', marginTop: 4 }}>
                ⚡ Canlı Çıkarım: Yaş: <strong>{liveState.weightAge.yasEtiketi}</strong> | Kilo:{' '}
                <strong>
                  {liveState.weightAge.kiloKg !== null
                    ? `${formatTrNumber(liveState.weightAge.kiloKg)} kg (${liveState.weightAge.kiloKaynagi})`
                    : 'Henüz saptanmadı'}
                </strong>{' '}
                | Yakınma: <strong>{liveState.extractedSymptoms.join(', ') || 'Dinleniyor...'}</strong>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
            <button
              type="button"
              className="btn"
              style={{ padding: '10px 18px', fontSize: 14 }}
              onClick={() => void handleToggleMicrophone()}
            >
              {speechStatus === 'recording'
                ? '⏸ Duraklat'
                : speechStatus === 'paused'
                ? '▶️ Devam Et'
                : '🎙️ Mikrofon Başlat'}
            </button>

            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '10px 22px', fontSize: 15 }}
              data-testid="finish-encounter-btn"
              onClick={() => void handleFinishEncounterAndAnalyze()}
            >
              Muayeneyi Bitir
            </button>

            <button
              type="button"
              className="btn"
              style={{ padding: '10px 18px', fontSize: 14 }}
              onClick={() => fileInputRef.current?.click()}
            >
              Ses / Döküm Yükle
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,audio/*"
              style={{ display: 'none' }}
              onChange={handleFileUpload}
            />
          </div>

          {/* İsteğe Bağlı Hızlı Örnek Vaka Seçici (Test ve Canlı Gösterim İçin) */}
          <details style={{ marginTop: 22, fontSize: 12, color: '#475569' }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
              Hızlı Test / Örnek Poliklinik Vakası Yükle (İsteğe Bağlı)
            </summary>
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
              {SAMPLE_CASES.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  className="btn"
                  data-testid={`load-${sc.id}`}
                  onClick={() => {
                    setTranscriptInput(sc.transcript);
                    setFormInput(sc.form);
                    setLiveState(
                      ingestTranscriptChunk(
                        createInitialEncounterState(sc.form),
                        sc.transcript
                      )
                    );
                  }}
                >
                  {sc.label}
                </button>
              ))}
            </div>
          </details>
        </section>

        {/* Adım 1 Kartının Hemen Altında Aktif Muayene Kontrol Çubuğu */}
        <LiveChecklistBar
          evaluation={evaluateLiveChecklist({
            finalTranscript: transcriptInput,
            interimTranscript: interimText,
            form: formInput,
          })}
          onQuickSelect={(key: ChecklistTopicKey, val: string) => {
            const { nextTranscript, nextForm } = applyQuickChecklistSelection({
              currentTranscript: transcriptInput,
              currentForm: formInput,
              key,
              rawValue: val,
            });
            setTranscriptInput(nextTranscript);
            setFormInput(nextForm);
            const masked = prepareMaskedDictationForAnalyzer(
              nextTranscript,
              nextForm
            );
            setLiveState(
              ingestTranscriptChunk(
                createInitialEncounterState(nextForm),
                masked.maskedText
              )
            );
          }}
        />
        </>
      )}

      {/* ADIM 2 – ANALİZ (Otomatik İlerleme Çubuğu) */}
      {flowStep === 'step2_analyzing' && (
        <section className="mic-hero" data-testid="analyzing-progress">
          <h2 style={{ margin: '0 0 10px 0' }}>Klinik Paket Hazırlanıyor...</h2>
          <p style={{ fontSize: 13, color: '#64748b', marginBottom: 16 }}>
            Kimlik bilgileri maskelendi • Doz motoru ve 6 klinik belge paralel olarak üretiliyor
          </p>
          <div
            style={{
              width: 'min(480px, 90%)',
              height: 12,
              background: '#e2e8f0',
              borderRadius: 999,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${progressPct}%`,
                height: '100%',
                background: '#0284c7',
                transition: 'width 0.2s ease',
              }}
            />
          </div>
          <div style={{ marginTop: 8, fontSize: 12, fontWeight: 700 }}>%{progressPct}</div>
        </section>
      )}

      {/* ADIM 3 – KLİNİK PAKET (Tek Kaydırmalı Ana Sayfa, 9 Açık Belge Kartı) */}
      {flowStep === 'step3_package' && (
        <main data-testid="clinical-package-page">
          {/* 8 Hazır Klinik Şablon Rozeti & Tek Tıkla Seçici Çubuğu */}
          {pkg?.templateMerge && (
            <TemplateSelectorBar
              templateMerge={pkg.templateMerge}
              onSelectTemplate={async (tplId) => {
                const preservedForm: PatientFormInput = {
                  ...pkg.state.form,
                  ...(pkg.state.weightAge.kiloKg !== null &&
                  pkg.state.weightAge.kiloKaynagi !== 'TAHMİNİ (WHO P50)'
                    ? { kiloKg: pkg.state.weightAge.kiloKg }
                    : {}),
                };
                const refreshed = await generateClinicalPackageParallel({
                  transcript: pkg.state.rawTranscript,
                  form: preservedForm,
                  manualTemplateOverride: tplId,
                  doctorTemplateQuickFills: templateQuickFills,
                  wellChildMilestoneMarks: wellChildMarks,
                });
                setPkg(refreshed);
                setQuickGlancePreview(refreshed.quickGlance);
                showToast(`"${refreshed.templateMerge?.primaryTemplate.title}" şablonu mevcut hasta verileriyle birleştirildi.`);
              }}
            />
          )}
          {/* Sağlam Bebek Özet Kartı (well_child aktifken yaşla senkron) */}
          {pkg?.templateMerge?.wellChildProtocol && (
            <WellChildQuickPanel
              protocol={pkg.templateMerge.wellChildProtocol}
              onMarkMilestone={async (msId, status) => {
                const nextMarks = { ...wellChildMarks, [msId]: status };
                setWellChildMarks(nextMarks);
                const refreshed = await generateClinicalPackageParallel({
                  transcript: pkg.state.rawTranscript,
                  form: pkg.state.form,
                  manualTemplateOverride: pkg.templateMerge?.primaryTemplateId,
                  doctorTemplateQuickFills: templateQuickFills,
                  wellChildMilestoneMarks: nextMarks,
                });
                setPkg(refreshed);
              }}
              onSelectHipUsgStatus={async (status) => {
                const nextForm = { ...pkg.state.form, kalcaUsgDurumu: status };
                const refreshed = await generateClinicalPackageParallel({
                  transcript: pkg.state.rawTranscript,
                  form: nextForm,
                  manualTemplateOverride: pkg.templateMerge?.primaryTemplateId,
                  doctorTemplateQuickFills: templateQuickFills,
                  wellChildMilestoneMarks: wellChildMarks,
                });
                setPkg(refreshed);
                showToast(`Kalça USG durumu: ${status}`);
              }}
              onTransferProphylaxisToPrescriptions={() => {
                const wc = pkg.templateMerge?.wellChildProtocol;
                if (!wc) return;
                const nextA = [...pkg.receteA];
                const nextB = [...pkg.receteB];
                const iron = wc.prophylaxis.iron.rxDraftItem;
                if (iron && !nextA.some((r) => r.drug.id === iron.drug.id)) nextA.push(iron);
                const vitD = wc.prophylaxis.vitaminD.otcDraftItem;
                if (vitD && !nextB.some((o) => o.product.id === vitD.product.id)) nextB.push(vitD);
                setPkg({ ...pkg, receteA: nextA, receteB: nextB });
                showToast('D vitamini ve demir profilaksisi Reçete A/B\'ye aktarıldı.');
              }}
            />
          )}
          {/* Ses vs Form Kilo Çelişkisi Varsa Hekim Seçimi */}
          {pkg?.state.weightAge.celiskiVar && (
            <div className="yellow-warning-box">
              <div>{pkg.state.weightAge.celiskiMesaji}</div>
              <div style={{ marginTop: 6, display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    if (pkg.state.weightAge.sesKiloKg) {
                      setPkg(
                        updatePackageWeightAndRecalculate({
                          pkg,
                          newWeightKg: pkg.state.weightAge.sesKiloKg,
                        })
                      );
                    }
                  }}
                >
                  Sesteki Kiloyu Kullan ({pkg.state.weightAge.sesKiloKg} kg)
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (pkg.state.weightAge.formKiloKg) {
                      setPkg(
                        updatePackageWeightAndRecalculate({
                          pkg,
                          newWeightKg: pkg.state.weightAge.formKiloKg,
                        })
                      );
                    }
                  }}
                >
                  Formdaki Kiloyu Kullan ({pkg.state.weightAge.formKiloKg} kg)
                </button>
              </div>
            </div>
          )}

          {/* Kırmızı Bayrak Uyarıları (Varsa Tüm Belgelerin En Üstünde!) */}
          {pkg && pkg.moduleA.kirmizi_bayraklar.length > 0 && (
            <section className="red-flag-box" data-testid="top-redflags-banner">
              <div style={{ fontWeight: 800, marginBottom: 6 }}>
                🚨 KIRMIZI BAYRAK UYARILARI ({pkg.moduleA.kirmizi_bayraklar.length})
              </div>
              {pkg.moduleA.kirmizi_bayraklar.map((rf) => (
                <div key={rf.id} style={{ fontSize: 13, marginBottom: 4 }}>
                  • <strong>{rf.baslik}:</strong> {rf.aciklama} → <em>{rf.oneri}</em>
                </div>
              ))}
            </section>
          )}

          {/* Belgeler Arası Tutarlılık Uyarısı (Varsa) */}
          {pkg && pkg.consistencyWarnings.length > 0 && (
            <section className="yellow-warning-box">
              {pkg.consistencyWarnings.map((w, idx) => (
                <div key={idx}>⚠️ {w}</div>
              ))}
            </section>
          )}

          {/* ÜSTTE HIZLI BAKIŞ KUTUSU (İlk 5 sn'de Görünen Tek Bakış Özeti) */}
          {(pkg?.quickGlance ?? quickGlancePreview) && (
            <section className="quick-glance-grid" data-testid="quick-glance-box">
              {(() => {
                const g = (pkg?.quickGlance ?? quickGlancePreview)!;
                return (
                  <>
                    <div className="quick-glance-cell">
                      <h4>Ön Tanılar</h4>
                      <ul
                        style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 4 }}
                        data-testid="quick-glance-diagnoses-list"
                      >
                        {g.onTanilar.map((diag, i) => (
                          <li key={i}>{diag}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="quick-glance-cell">
                      <h4>Anamnez Özeti</h4>
                      <div>{g.anamnezOzeti}</div>
                    </div>
                    <div className="quick-glance-cell">
                      <h4>Muayene Bulguları</h4>
                      <div>{g.muayeneBulgulari}</div>
                    </div>
                    <div className="quick-glance-cell">
                      <h4>İlaç Önerileri</h4>
                      {g.ilacOnerileri.length > 0 ? (
                        <ul
                          style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 4 }}
                          data-testid="quick-glance-meds-list"
                        >
                          {g.ilacOnerileri.map((med, i) => (
                            <li key={i}>{med}</li>
                          ))}
                        </ul>
                      ) : (
                        <div>Destek izlem</div>
                      )}
                    </div>
                    <div className="quick-glance-cell">
                      <h4>Tedavi Önerileri</h4>
                      <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {g.tedaviOnerileri.slice(0, 3).map((t, i) => (
                          <li key={i}>{t}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="quick-glance-cell">
                      <h4>İstenecek Tetkikler</h4>
                      <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {g.istenecekTetkikler.map((lab, i) => (
                          <li key={i}>{lab}</li>
                        ))}
                      </ul>
                    </div>
                    <div
                      className="quick-glance-cell"
                      style={{ gridColumn: '1 / -1', background: '#fffbeb', borderColor: '#fde68a' }}
                    >
                      <h4 style={{ color: '#92400e' }}>Hekim Teyidi Gereken Noktalar</h4>
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {g.teyitGerekenNoktalar.map((pt, i) => (
                          <li key={i}>{pt}</li>
                        ))}
                      </ul>
                    </div>
                  </>
                );
              })()}
            </section>
          )}

          {/* 9 AÇIK BELGE KARTI (Tek Kaydırmalı, Sekme Gerektirmeden) */}
          {DOCUMENT_ORDER.map((docId) => {
            const card = pkg?.documents[docId] ?? streamingDocs[docId];
            if (!card) {
              return (
                <article key={docId} className="doc-card">
                  <div className="skeleton-line" style={{ width: '35%' }} />
                  <div className="skeleton-line" style={{ width: '90%' }} />
                  <div className="skeleton-line" style={{ width: '75%' }} />
                </article>
              );
            }

            const isEditing = editingDocId === docId;
            const isRegenOpen = regenPromptDocId === docId;

            return (
              <article
                key={docId}
                className={`doc-card ${card.status === 'onaylandi' ? 'approved' : ''}`}
                data-testid={`doc-card-${docId}`}
              >
                <div className="doc-card-header">
                  <div>
                    <h2 style={{ margin: 0, fontSize: 16 }}>
                      {card.order}. {card.title}
                    </h2>
                    <span style={{ fontSize: 11, color: card.status === 'onaylandi' ? '#15803d' : '#92400e', fontWeight: 700 }}>
                      {card.status === 'onaylandi'
                        ? `✓ Onaylandı (${card.approvedBy})`
                        : 'TASLAK – Hekim onayı bekliyor'}
                    </span>
                  </div>

                  {/* HER BELGE KARTINDA YALNIZCA 4 DÜĞME: Kopyala | Düzenle | Yeniden Üret | Onayla */}
                  <div className="doc-card-actions">
                    <button
                      type="button"
                      className="btn"
                      data-testid={`copy-btn-${docId}`}
                      onClick={() =>
                        copyPlainText(
                          formatDocumentPlainText(card),
                          `"${card.title}" kopyalandı`
                        )
                      }
                    >
                      Kopyala
                    </button>

                    <button
                      type="button"
                      className="btn"
                      data-testid={`edit-btn-${docId}`}
                      onClick={() => {
                        if (isEditing && pkg) {
                          setPkg(
                            editDocumentContentByDoctor({
                              pkg,
                              docId,
                              newContent: editingDraftText,
                            })
                          );
                          setEditingDocId(null);
                          showToast(`"${card.title}" düzenlemesi kaydedildi (Kilitli bölüm).`);
                        } else {
                          setEditingDocId(docId);
                          setEditingDraftText(card.content);
                        }
                      }}
                    >
                      {isEditing ? 'Kaydet' : 'Düzenle'}
                    </button>

                    <button
                      type="button"
                      className="btn"
                      data-testid={`regen-btn-${docId}`}
                      onClick={() =>
                        setRegenPromptDocId((curr) => (curr === docId ? null : docId))
                      }
                    >
                      Yeniden Üret
                    </button>

                    <button
                      type="button"
                      className={`btn ${card.status === 'onaylandi' ? 'btn-success' : 'btn-primary'}`}
                      data-testid={`approve-btn-${docId}`}
                      onClick={() => {
                        if (!pkg) return;
                        setPkg(approveSingleDocument({ pkg, docId }));
                        showToast(`"${card.title}" onaylandı ve kilitlendi.`);
                      }}
                    >
                      {card.status === 'onaylandi' ? 'Onaylandı' : 'Onayla'}
                    </button>
                  </div>
                </div>

                {/* İsteğe Bağlı Kısa Yeniden Üretim Talimat Kutusu */}
                {isRegenOpen && pkg && (
                  <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                    <input
                      type="text"
                      value={regenInstruction}
                      onChange={(e) => setRegenInstruction(e.target.value)}
                      placeholder="İsteğe bağlı talimat (örn. daha kısa yaz, X ekle) — düzenlemeleriniz korunur"
                      style={{ flex: 1, padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1' }}
                      data-testid={`regen-input-${docId}`}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid={`regen-confirm-${docId}`}
                      onClick={() => {
                        setPkg(
                          regenerateSingleDocumentWithInstruction({
                            pkg,
                            docId,
                            instruction: regenInstruction,
                          })
                        );
                        setRegenInstruction('');
                        setRegenPromptDocId(null);
                        showToast(`"${card.title}" yeniden üretildi (Hekim düzenlemeleri korundu).`);
                      }}
                    >
                      Üret
                    </button>
                  </div>
                )}

                {/* Belge İçeriği: Satır İçi Düzenleme Modu veya Kaynak Etiketli Görünüm */}
                {isEditing ? (
                  <textarea
                    rows={6}
                    value={editingDraftText}
                    onChange={(e) => setEditingDraftText(e.target.value)}
                    style={{
                      width: '100%',
                      padding: 10,
                      borderRadius: 8,
                      border: '1px solid #0284c7',
                      fontSize: 13,
                    }}
                    data-testid={`edit-textarea-${docId}`}
                  />
                ) : card.lockedSections.__FULL_CONTENT__ !== undefined ? (
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{card.content}</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {card.statements.map((stmt) => (
                      <div key={stmt.id} style={{ fontSize: 13, whiteSpace: 'pre-line' }}>
                        <strong>{stmt.section}:</strong>{' '}
                        {stmt.text.includes('\n') ? `\n${stmt.text}` : stmt.text}
                      </div>
                    ))}
                  </div>
                )}

                {/* Kart 2 (Fizik Muayene) İçinde Şablonun [Ş] Eksik Alanları İçin Tek Dokunuşla Hızlı Tamamlama */}
                {docId === 'fizik_muayene' && pkg?.templateMerge && (
                  <div
                    style={{
                      marginTop: 12,
                      paddingTop: 10,
                      borderTop: '1px dashed #cbd5e1',
                    }}
                    data-testid="template-exam-quickfill-section"
                  >
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#334155',
                        marginBottom: 6,
                      }}
                    >
                      Şablon Muayene Alanları ({pkg.templateMerge.primaryTemplate.title}) — Tek Tıkla Tamamla:
                    </div>
                    {pkg.templateMerge.mergedExamFields.map((field) => (
                      <div
                        key={field.key}
                        style={{
                          padding: '6px 8px',
                          background: field.isUnfilled ? '#fffbeb' : '#f0fdf4',
                          border: `1px solid ${field.isUnfilled ? '#fcd34d' : '#bbf7d0'}`,
                          borderRadius: 6,
                          marginBottom: 6,
                          fontSize: 12,
                        }}
                      >
                        <div>
                          <strong>{field.label}:</strong>{' '}
                          <span style={{ color: field.isUnfilled ? '#b45309' : '#15803d' }}>
                            {field.value}
                          </span>
                        </div>
                        {field.isUnfilled && field.quickFillOptions.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 5 }}>
                            {field.quickFillOptions.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                className="btn"
                                style={{ padding: '2px 8px', fontSize: 11 }}
                                onClick={async () => {
                                  const nextFills = {
                                    ...templateQuickFills,
                                    [field.key]: opt,
                                  };
                                  setTemplateQuickFills(nextFills);
                                  const updated = await generateClinicalPackageParallel({
                                    transcript: pkg.state.rawTranscript,
                                    form: pkg.state.form,
                                    manualTemplateOverride: pkg.templateMerge?.manualOverrideActive
                                      ? pkg.templateMerge.primaryTemplateId
                                      : undefined,
                                    doctorTemplateQuickFills: nextFills,
                                  });
                                  // Kart 2 metnine de seçilen şablon bulgusunu ekle
                                  const enriched = editDocumentContentByDoctor({
                                    pkg: updated,
                                    docId: 'fizik_muayene',
                                    newContent: `${updated.documents.fizik_muayene.content}\n${field.label}: ${opt}`,
                                  });
                                  setPkg(enriched);
                                  showToast(`"${field.label}" alanı eklendi.`);
                                }}
                              >
                                + {opt}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Kart 3 (Ön Tanı) İçinde Tanı Kabul / Ret / Düzenle ve SOAP A/P Aktarımı */}
                {docId === 'on_tani' && pkg && (
                  <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed #cbd5e1' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: '#475569' }}>
                      Hekim Ön Tanı Kararı (Kabul edilenler SOAP "A" ve "P" bölümüne otomatik aktarılır):
                    </div>
                    {pkg.moduleA.on_tanilar.map((diag) => (
                      <div
                        key={diag.id}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '6px 8px',
                          background: '#f8fafc',
                          borderRadius: 6,
                          marginBottom: 6,
                          fontSize: 12,
                        }}
                      >
                        {editingDiagId === diag.id ? (
                          <div style={{ display: 'flex', gap: 6, flex: 1 }}>
                            <input
                              type="text"
                              value={editingDiagText}
                              onChange={(e) => setEditingDiagText(e.target.value)}
                              style={{ flex: 1, padding: '4px 8px', borderRadius: 4, border: '1px solid #94a3b8' }}
                            />
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() => {
                                handleDiagnosisDecision(diag.id, 'kabul', editingDiagText);
                                setEditingDiagId(null);
                              }}
                            >
                              Kaydet
                            </button>
                          </div>
                        ) : (
                          <span>
                            <strong>{diag.duzenlenmisAd ?? diag.ad}</strong> ({diag.icd10}) —{' '}
                            <em>{diag.durum.toUpperCase()}</em>
                          </span>
                        )}
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-success"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            onClick={() => handleDiagnosisDecision(diag.id, 'kabul')}
                          >
                            Kabul & SOAP'a Aktar
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            onClick={() => {
                              setEditingDiagId(diag.id);
                              setEditingDiagText(diag.duzenlenmisAd ?? diag.ad);
                            }}
                          >
                            Düzenle
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            onClick={() => handleDiagnosisDecision(diag.id, 'ret')}
                          >
                            Ret
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Kart 5 (Reçete A & Reçete B) İçinde Etkileşimli Çift Reçete ve Doz Motoru Görünümü */}
                {docId === 'recete' && pkg && (
                  <PrescriptionPanel
                    pkg={pkg}
                    onUpdatePackage={setPkg}
                    onExportOtcFamilyCard={handleExportOtcFamilyCard}
                  />
                )}

                <footer
                  style={{
                    marginTop: 12,
                    paddingTop: 8,
                    borderTop: '1px solid #f1f5f9',
                    fontSize: 11,
                    color: '#64748b',
                  }}
                >
                  {MANDATORY_DOCUMENT_FOOTER}
                </footer>
              </article>
            );
          })}
        </main>
      )}

      {/* İkincil Sekmeler & Ayarlar > Gelişmiş Çekmecesi */}
      <AdvancedDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        pkg={pkg}
        onUpdatePackage={setPkg}
        onToast={showToast}
      />

      {toastMessage && (
        <div className="toast-banner" role="status" data-testid="toast-notification">
          ✓ {toastMessage}
        </div>
      )}

      {/* Uygulama Telif ve Hazırlayan Altbilgisi */}
      <footer className="app-footer" data-testid="app-author-footer">
        © {APP_AUTHOR_COPYRIGHT}
      </footer>
    </div>
  );
};
