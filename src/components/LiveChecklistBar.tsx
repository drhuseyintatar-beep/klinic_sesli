import React, { useState } from 'react';
import {
  ChecklistTopicKey,
  LiveChecklistEvaluation,
} from '../services/liveChecklistTracker';

interface LiveChecklistBarProps {
  evaluation: LiveChecklistEvaluation;
  onQuickSelect: (key: ChecklistTopicKey, value: string) => void;
}

const QUICK_PRESETS: Record<
  ChecklistTopicKey,
  { presets: string[]; placeholder: string }
> = {
  age: {
    presets: ['45 günlük', '5 aylık', '12 aylık', '3 yaş'],
    placeholder: 'Örn. 8 aylık veya 2 yaş',
  },
  sex: {
    presets: ['Kız', 'Erkek'],
    placeholder: 'Kız / Erkek',
  },
  weight: {
    presets: ['5,5 kg', '6,4 kg', '10,0 kg', '14,5 kg'],
    placeholder: 'Örn. 12,4 kg',
  },
  fever: {
    presets: ['Ateş yok', '38,0 °C', '38,6 °C', '39,2 °C'],
    placeholder: 'Örn. 38,4',
  },
  allergy: {
    presets: ['Bilinen alerji yok', 'Penisilin', 'İnek sütü proteini'],
    placeholder: 'Alerjen yazın...',
  },
  duration: {
    presets: ['Bugün başladı', '2 gündür', '3 gündür', '1 haftadır'],
    placeholder: 'Örn. 12 saattir',
  },
  hydration: {
    presets: [
      'Oral alım ve idrar çıkışı doğal',
      'Oral alım azalmış',
      'İdrar çıkışı azaldı',
    ],
    placeholder: 'Örn. Günde 6 ıslak bez, emiyor',
  },
  medications: {
    presets: ['İlaç kullanımı yok', 'Ateş düşürücü verildi', 'Antibiyotik kullanıyor'],
    placeholder: 'Örn. Parasetamol / Amoksisilin',
  },
  chronic_history: {
    presets: ['Ek hastalık yok', 'Prematüre öyküsü', 'Astım / Allerjik rinit', 'Konvülziyon öyküsü'],
    placeholder: 'Örn. Doğumsal kalp hastalığı',
  },
  vaccination: {
    presets: ['Aşıları yaşına uygun tam', 'Eksik aşı mevcut', 'Rotavirüs aşısı yapılmış'],
    placeholder: 'Örn. 6. ay aşıları tamam',
  },
  respiratory_distress: {
    presets: ['Solunum rahat, çekilme yok', 'Hışıltı mevcut', 'Hızlı nefes / çekilme var'],
    placeholder: 'Örn. Subkostal çekilme yok',
  },
  vomiting_stool: {
    presets: ['Kusma ve ishal yok', 'Sulu ishal (kan yok)', 'Kusma mevcut', 'Kanlı/mukuslu dışkı'],
    placeholder: 'Örn. Günde 5 kez sulu kaka',
  },
};

export const LiveChecklistBar: React.FC<LiveChecklistBarProps> = ({
  evaluation,
  onQuickSelect,
}) => {
  const [activeKey, setActiveKey] = useState<ChecklistTopicKey | null>(null);
  const [customInput, setCustomInput] = useState<string>('');

  const handleApply = (key: ChecklistTopicKey, val: string) => {
    if (!val.trim()) return;
    onQuickSelect(key, val.trim());
    setCustomInput('');
    setActiveKey(null);
  };

  return (
    <section
      className="live-checklist-bar"
      aria-label="Aktif Muayene Kontrol Çubuğu"
      data-testid="live-checklist-bar"
    >
      <div className="live-checklist-header">
        <span>
          🩺 <strong>Aktif Muayene Kontrol Çubuğu</strong> ({evaluation.completedCount}/
          {evaluation.totalCount})
        </span>
        {evaluation.isInfantUnder3Months && (
          <span
            className="checklist-critical-note"
            data-testid="infant-under-3m-critical-badge"
          >
            ⚠️ &lt;3 Ay Bebek: Ateş ve Oral Alım/İdrar sorgusu kritik önceliklidir
          </span>
        )}
      </div>

      <div className="live-checklist-pills">
        {evaluation.items.map((item) => {
          const pillClass = item.completed
            ? 'checklist-pill completed'
            : item.critical
            ? 'checklist-pill missing critical'
            : 'checklist-pill missing';

          return (
            <button
              key={item.key}
              type="button"
              className={pillClass}
              title={
                item.criticalReason ??
                (item.completed
                  ? `${item.label} algılandı – değiştirmek için tıklayın`
                  : `${item.label} eksik – hızlı eklemek için tıklayın`)
              }
              data-testid={`checklist-pill-${item.key}`}
              data-critical={item.critical ? 'true' : 'false'}
              onClick={() => {
                setActiveKey((curr) => (curr === item.key ? null : item.key));
                setCustomInput('');
              }}
            >
              {item.completed ? (
                <>
                  <span>✓</span>
                  <span>
                    {item.label}: <strong>{item.summaryValue}</strong>
                  </span>
                </>
              ) : (
                <>
                  <span>{item.critical ? '⚠️ ?' : '?'}</span>
                  <span>{item.label}</span>
                </>
              )}
            </button>
          );
        })}
      </div>

      {activeKey && (
        <div
          className="checklist-quick-popover"
          data-testid={`checklist-popover-${activeKey}`}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
              Hızlı Ekle ({evaluation.items.find((i) => i.key === activeKey)?.label}):
            </span>
            {QUICK_PRESETS[activeKey].presets.map((preset) => (
              <button
                key={preset}
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                data-testid={`quick-preset-${activeKey}-${preset}`}
                onClick={() => handleApply(activeKey, preset)}
              >
                + {preset}
              </button>
            ))}

            <input
              type="text"
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleApply(activeKey, customInput);
                }
              }}
              placeholder={QUICK_PRESETS[activeKey].placeholder}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid #cbd5e1',
                fontSize: 12,
                width: 165,
              }}
              data-testid={`quick-input-${activeKey}`}
            />
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={() => handleApply(activeKey, customInput)}
            >
              Ekle
            </button>
            <button
              type="button"
              className="btn"
              style={{ padding: '4px 8px', fontSize: 12 }}
              onClick={() => setActiveKey(null)}
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
