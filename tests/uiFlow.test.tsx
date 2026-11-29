import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

describe('Sadeleştirilmiş 3 Adımlı Poliklinik Arayüzü (Klinik Paket Tek Ekran Testi)', () => {
  it('"Muayeneyi Bitir" sonrası hekim ek tıklama yapmadan 9 belgenin tamamı tek sayfada açılır ve "Tümünü Kopyala" çalışır', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText: writeTextMock },
    });

    render(<App />);

    // Örnek Vaka 1'i yükle ve "Muayeneyi Bitir" düğmesine bas
    const sampleBtn = screen.getByTestId('load-case_5m_ishal_seftriakson');
    fireEvent.click(sampleBtn);

    const finishBtn = screen.getByTestId('finish-encounter-btn');
    fireEvent.click(finishBtn);

    // Tıklama gerekmeden doğrudan Klinik Paket sayfası ve 6 belge kartı görünmeli
    await waitFor(() => {
      expect(screen.getByTestId('clinical-package-page')).toBeInTheDocument();
      expect(screen.getByTestId('doc-card-anamnez')).toBeInTheDocument();
      expect(screen.getByTestId('doc-card-aile_karti')).toBeInTheDocument();
    });

    const expectedDocIds = [
      'anamnez',
      'fizik_muayene',
      'on_tani',
      'tetkik_istem',
      'recete',
      'aile_karti',
    ];
    for (const id of expectedDocIds) {
      expect(screen.getByTestId(`doc-card-${id}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('doc-card-soap_epikriz')).not.toBeInTheDocument();
    expect(screen.queryByTestId('doc-card-kontrol_sevk')).not.toBeInTheDocument();
    expect(screen.queryByTestId('doc-card-rapor_sevk')).not.toBeInTheDocument();

    // Üstte Hızlı Bakış Kutusu, Kırmızı Bayraklar ve yeşil SESTEN – 6,4 kg rozeti görünmeli
    expect(screen.getByTestId('quick-glance-box')).toBeInTheDocument();
    expect(screen.getByTestId('top-redflags-banner')).toBeInTheDocument();
    expect(screen.getByTestId('weight-badge-reported')).toHaveTextContent(
      'SESTEN – 6,4 kg'
    );

    // Tek tıkla "Tümünü Kopyala" tüm 6 belgeyi kopyalamalı
    fireEvent.click(screen.getByTestId('copy-all-btn'));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledTimes(1);
    });
    const copiedPayload = writeTextMock.mock.calls[0][0] as string;
    expect(copiedPayload).toContain('1. ANAMNEZ');
    expect(copiedPayload).toContain('5. REÇETE A (HEKİM) & REÇETE B (OTC)');
    expect(copiedPayload).toContain('6. AİLE KARTI');
    expect(copiedPayload).not.toContain('SOAP EPİKRİZ');
    expect(copiedPayload).not.toContain('KONTROL & SEVK');
    expect(copiedPayload).not.toContain('RAPOR / SEVK YAZISI');
  });
});
