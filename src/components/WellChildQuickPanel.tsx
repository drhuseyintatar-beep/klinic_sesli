import React from 'react';
import {
  HipUsgStatusOption,
  WellChildProtocolResult,
} from '../../shared/types';

interface WellChildQuickPanelProps {
  protocol: WellChildProtocolResult;
  onMarkMilestone: (milestoneId: string, status: 'yapiyor' | 'yapmiyor') => void;
  onSelectHipUsgStatus: (status: HipUsgStatusOption) => void;
  onTransferProphylaxisToPrescriptions: () => void;
}

const HIP_OPTIONS: HipUsgStatusOption[] = [
  'USG İstendi (4-6. hafta)',
  'Graf Tip Ia/Ib (Normal)',
  'Graf Tip IIa (Kontrol USG)',
  'Patolojik / Ortopedi Sevki',
];

const boxStyle: React.CSSProperties = {
  background: '#f8fafc',
  border: '1px solid #cbd5e1',
  borderRadius: 8,
  padding: '8px 10px',
  marginBottom: 8,
  fontSize: 12,
};

export const WellChildQuickPanel: React.FC<WellChildQuickPanelProps> = ({
  protocol,
  onMarkMilestone,
  onSelectHipUsgStatus,
  onTransferProphylaxisToPrescriptions,
}) => {
  const p = protocol;
  const hipScreening = p.requiredScreenings.find((s) => s.category === 'kalca_gkd');

  return (
    <section
      style={{
        background: '#ffffff',
        border: '1px solid #99f6e4',
        borderRadius: 12,
        padding: '12px 14px',
        marginBottom: 14,
      }}
      data-testid="well-child-quick-panel"
    >
      <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 6 }}>
        👶 Sağlam Bebek Özet Kartı — Kronolojik: {p.chronologicalAgeMonths} ay
        {p.correctedAgeMonths !== null && (
          <span style={{ color: '#7c3aed' }}>
            {' '}
            | Düzeltilmiş yaş: {p.correctedAgeMonths} ay (gelişim basamakları buna göre; aşılar kronolojik yaşa göre)
          </span>
        )}
      </div>

      {p.milestoneRedFlagWarning && (
        <div className="red-flag-box" data-testid="wc-milestone-redflag">
          🚨 {p.milestoneRedFlagWarning}
        </div>
      )}
      {p.gkdHighRiskWarning && (
        <div className="red-flag-box" data-testid="wc-gkd-risk">
          🚨 {p.gkdHighRiskWarning}
        </div>
      )}
      {p.carryOverReminders.map((r) => (
        <div key={r} className="yellow-warning-box" data-testid="wc-carry-over">
          ⚠️ {r}
        </div>
      ))}
      {p.teyitGerekenNoktalar.length > 0 && (
        <div data-testid="wc-teyit-noktalari">
          {p.teyitGerekenNoktalar.map((pt, i) => (
            <div
              key={i}
              className={pt.severity === 'kirmizi' ? 'red-flag-box' : 'yellow-warning-box'}
            >
              {pt.text}
            </div>
          ))}
        </div>
      )}

      {/* 1) CDC 2022 Gelişim Basamakları */}
      <div style={boxStyle} data-testid="wc-milestones">
        <strong>CDC 2022 Gelişim Basamakları ({p.milestones[0]?.targetMonth}. ay)</strong>
        {p.milestones.map((m) => (
          <div
            key={m.id}
            style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 4 }}
          >
            <span style={{ flex: '1 1 280px' }}>
              <em>{m.domain}:</em> {m.text}{' '}
              <code
                style={{ color: m.status === 'sorgulanmadi' ? '#b45309' : '#15803d' }}
              >
                {m.badgeText}
              </code>
            </span>
            <button
              type="button"
              className="btn"
              style={{ padding: '1px 8px', fontSize: 11 }}
              data-testid={`ms-yes-${m.id}`}
              onClick={() => onMarkMilestone(m.id, 'yapiyor')}
            >
              Yapıyor
            </button>
            <button
              type="button"
              className="btn btn-danger"
              style={{ padding: '1px 8px', fontSize: 11 }}
              data-testid={`ms-no-${m.id}`}
              onClick={() => onMarkMilestone(m.id, 'yapmiyor')}
            >
              Yapmıyor
            </button>
          </div>
        ))}
      </div>

      {/* 2) Taramalar + 1. ay kalça USG tek tık durum */}
      {p.requiredScreenings.length > 0 && (
        <div style={boxStyle} data-testid="wc-screenings">
          <strong>Zorunlu Taramalar / Hatırlatıcılar</strong>
          <ul style={{ margin: '4px 0 0 0', paddingLeft: 18 }}>
            {p.requiredScreenings.map((s) => (
              <li key={s.id}>
                <strong>{s.title}</strong> — {s.statusBadge}
              </li>
            ))}
          </ul>
          {hipScreening && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
              {HIP_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={`btn ${p.hipUsgStatus === opt ? 'btn-primary' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  data-testid={`hip-usg-${opt}`}
                  onClick={() => onSelectHipUsgStatus(opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3) Profilaksi doz kutusu */}
      <div style={boxStyle} data-testid="wc-prophylaxis">
        <strong>Profilaksi Doz Kutusu (data/prophylaxis.json)</strong>
        {!p.prophylaxisDataStatus.usable ? (
          <div
            className="red-flag-box"
            style={{ marginTop: 6, marginBottom: 4 }}
            data-testid="wc-prophylaxis-unverified"
          >
            ⚠️ <strong>Veri doğrulanmadı</strong> — {p.prophylaxisDataStatus.message}
          </div>
        ) : (
          <>
            <div style={{ marginTop: 4 }}>{p.prophylaxis.vitaminD.summaryLine}</div>
            <div style={{ marginTop: 2 }}>{p.prophylaxis.iron.summaryLine}</div>
          </>
        )}
        {p.prophylaxis.iron.hemogramFerritinReminder && (
          <div style={{ marginTop: 2, color: '#b45309' }}>
            {p.prophylaxis.iron.hemogramFerritinReminder}
          </div>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={!p.prophylaxisDataStatus.usable}
          style={{ marginTop: 6, padding: '3px 10px', fontSize: 12 }}
          data-testid="wc-transfer-prophylaxis-btn"
          onClick={onTransferProphylaxisToPrescriptions}
        >
          {p.prophylaxisDataStatus.usable ? "Reçete A/B'ye Aktar" : 'Veri doğrulanmadı (Aktarılamaz)'}
        </button>
      </div>

      {/* 4) Aşı kutusu — iki alt başlık */}
      <div style={boxStyle} data-testid="wc-vaccines">
        <div style={{ fontWeight: 700 }}>
          T.C. Sağlık Bakanlığı Rutin Aşı Takvimi (Kaynak Yılı: {p.vaccineSourceInfo.kaynakSurumYili} • Son Doğrulama: {p.vaccineSourceInfo.sonDogrulama})
        </div>
        <div style={{ marginTop: 2 }}>{p.routineWindowNoteTr}</div>
        {p.dueRoutineVaccines.length > 0 && (
          <ul style={{ margin: '4px 0', paddingLeft: 18 }} data-testid="wc-routine-list">
            {p.dueRoutineVaccines.map((v) => (
              <li key={v.id}>
                {v.name} {v.status === 'yapilmis' ? '✓ yapıldı' : ''}
              </li>
            ))}
          </ul>
        )}
        {p.catchUpCheckVaccines.length > 0 && (
          <div style={{ color: '#b45309' }}>
            Önceki aylardan kayıtta görünmeyenler (kontrol):{' '}
            {p.catchUpCheckVaccines.map((v) => v.name).join(', ')}
          </div>
        )}

        <div style={{ fontWeight: 700, marginTop: 8 }}>
          ÇEHAD Özel Aşılama Önerileri (İsteğe Bağlı / Aile Bilgilendirme)
        </div>
        {p.specialVaccinesCEHAD.length === 0 ? (
          <div>Bu yaş penceresinde özel aşı önerisi yok.</div>
        ) : (
          <ul style={{ margin: '4px 0', paddingLeft: 18 }} data-testid="wc-special-list">
            {p.specialVaccinesCEHAD.map((v) => (
              <li key={v.id} style={{ color: v.status === 'yas_siniri_engelli' ? '#b91c1c' : undefined }}>
                {v.name} ({v.doseLabel})
                {v.lockWarningTr ? ` — ⛔ ${v.lockWarningTr}` : ` — ${v.scheduleNoteTr}`}
              </li>
            ))}
          </ul>
        )}
        <div style={{ marginTop: 6, color: '#0369a1' }}>{p.vaccineReactionFamilyNote}</div>
      </div>
    </section>
  );
};
