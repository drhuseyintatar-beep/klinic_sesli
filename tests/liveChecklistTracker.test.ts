import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App';
import {
  applyQuickChecklistSelection,
  evaluateLiveChecklist,
} from '../src/services/liveChecklistTracker';

describe('Aktif Muayene Kontrol Çubuğu (Live Clinical Checklist – liveChecklistTracker.ts)', () => {
  it('1) dikte metni parça parça (interim + final) aktıkça 7 major başlığı otomatik tamamlar ve açık PII saklamaz', () => {
    // Başlangıç: tümü eksik (12 parametre)
    const emptyEval = evaluateLiveChecklist({ finalTranscript: '' });
    expect(emptyEval.completedCount).toBe(0);
    expect(emptyEval.items).toHaveLength(12);

    // 1. Parça: yaş, cinsiyet ve kilo
    const step1 = evaluateLiveChecklist({
      finalTranscript: 'Hasta adı Zeynep Demir, 18 aylık kız bebek, tartısı 14,5 kg.',
      form: { adSoyad: 'Zeynep Demir', tcKimlikNo: '12345678901' },
    });
    expect(step1.items.find((i) => i.key === 'age')?.completed).toBe(true);
    expect(step1.items.find((i) => i.key === 'sex')?.summaryValue).toBe('Kız');
    expect(step1.items.find((i) => i.key === 'weight')?.summaryValue).toBe('14,5 kg');
    expect(step1.items.find((i) => i.key === 'fever')?.completed).toBe(false);
    expect(step1.items.find((i) => i.key === 'allergy')?.completed).toBe(false);

    // 2. Parça: interim (canlı ara metin) ile süre, ateş ve hidrasyon gelir
    const step2 = evaluateLiveChecklist({
      finalTranscript: '18 aylık kız bebek, tartısı 14,5 kg.',
      interimTranscript: '3 gündür öksürük var, ateşi 38,6 derece, emmesi iyi, 6 ıslak bez',
    });
    expect(step2.items.find((i) => i.key === 'duration')?.summaryValue).toBe('3 gündür');
    expect(step2.items.find((i) => i.key === 'fever')?.summaryValue).toBe('38,6 °C');
    expect(step2.items.find((i) => i.key === 'hydration')?.completed).toBe(true);
    expect(step2.completedCount).toBe(6);

    // Hiçbir özet alanında PII bulunmamalı
    expect(JSON.stringify(step1)).not.toContain('Zeynep Demir');
    expect(JSON.stringify(step1)).not.toContain('12345678901');
  });

  it('2) yaş <3 ay olarak algılandığında fever ve hydration maddelerini critical: true olarak işaretler', () => {
    const newbornEval = evaluateLiveChecklist({
      finalTranscript: '45 günlük erkek bebek, huzursuzluk yakınmasıyla getirildi.',
    });

    expect(newbornEval.isInfantUnder3Months).toBe(true);
    const feverItem = newbornEval.items.find((i) => i.key === 'fever')!;
    const hydrationItem = newbornEval.items.find((i) => i.key === 'hydration')!;
    const allergyItem = newbornEval.items.find((i) => i.key === 'allergy')!;

    expect(feverItem.critical).toBe(true);
    expect(hydrationItem.critical).toBe(true);
    expect(allergyItem.critical).toBe(false);

    // ≥3 ay bebekte critical: false olmalı
    const olderEval = evaluateLiveChecklist({
      finalTranscript: '5 aylık erkek bebek, öksürük.',
    });
    expect(olderEval.isInfantUnder3Months).toBe(false);
    expect(olderEval.items.find((i) => i.key === 'fever')?.critical).toBe(false);
  });

  it('3) hızlı dokunuşla "Bilinen alerji yok" seçildiğinde hem servis durumu hem de Adım 1 LiveChecklistBar rozeti anında güncellenir', () => {
    // Saf fonksiyon kontrolü
    const applied = applyQuickChecklistSelection({
      currentTranscript: '5 aylık erkek bebek, 6,4 kg',
      currentForm: {},
      key: 'allergy',
      rawValue: 'Bilinen alerji yok',
    });
    const afterEval = evaluateLiveChecklist({
      finalTranscript: applied.nextTranscript,
      form: applied.nextForm,
    });
    expect(afterEval.items.find((i) => i.key === 'allergy')?.completed).toBe(true);
    expect(afterEval.items.find((i) => i.key === 'allergy')?.summaryValue).toBe(
      'Alerji yok'
    );

    // UI bileşen etkileşimi kontrolü
    render(React.createElement(App));
    const allergyPill = screen.getByTestId('checklist-pill-allergy');
    expect(allergyPill).toHaveTextContent('?Alerji');

    // Eksik hapa tıkla -> 1 sn hızlı seçim penceresi açılır -> "+ Bilinen alerji yok" tıkla
    fireEvent.click(allergyPill);
    const noAllergyPreset = screen.getByTestId(
      'quick-preset-allergy-Bilinen alerji yok'
    );
    fireEvent.click(noAllergyPreset);

    expect(screen.getByTestId('checklist-pill-allergy')).toHaveTextContent(
      '✓Alerji: Alerji yok'
    );
  });

  it('4) yeni eklenen 5 pediatrik parametre (ilaç, kronik hastalık, aşı, solunum sıkıntısı, kusma/dışkılama) hem dikteden hem hızlı seçimle güncellenir', () => {
    const evalDictated = evaluateLiveChecklist({
      finalTranscript:
        '2 yaş erkek çocuk, 12 kg, parasetamol verildi, ek hastalık yok, aşıları yaşına uygun tam, solunum rahat çekilme yok, kusma ve ishal yok.',
    });

    expect(evalDictated.items.find((i) => i.key === 'medications')?.completed).toBe(true);
    expect(evalDictated.items.find((i) => i.key === 'chronic_history')?.summaryValue).toBe(
      'Ek hastalık yok'
    );
    expect(evalDictated.items.find((i) => i.key === 'vaccination')?.summaryValue).toBe(
      'Aşıları tam'
    );
    expect(evalDictated.items.find((i) => i.key === 'respiratory_distress')?.completed).toBe(
      true
    );
    expect(evalDictated.items.find((i) => i.key === 'vomiting_stool')?.summaryValue).toBe(
      'Kusma ve ishal yok'
    );

    const quick = applyQuickChecklistSelection({
      currentTranscript: '4 aylık bebek',
      currentForm: {},
      key: 'vaccination',
      rawValue: 'Aşıları yaşına uygun tam',
    });
    expect(quick.nextForm.asiKayitlari).toContain('Aşıları yaşına uygun tam');
    expect(
      evaluateLiveChecklist({
        finalTranscript: quick.nextTranscript,
        form: quick.nextForm,
      }).items.find((i) => i.key === 'vaccination')?.completed
    ).toBe(true);
  });
});
