# PediScribe — Pediatrik Klinik Paket ve Karar Destek Sistemi

Poliklinik odasında hekimin yazı yükünü en aza indirmek için tasarlanmış; **Sıfır PII Sızıntılı Kimlik Maskeleme**, **Deterministik Pediatrik Doz Motoru**, **Çift Reçete (Reçete A & OTC Reçete B)**, **Çift Modlu Türkçe Tıbbi STT** ve **AB (`europe-west1`) Sıfır Veri Saklamalı Vertex AI Proxy** mimarisine sahip klinik karar destek uygulaması.

## Temel Özellikler
- **3 Adımlı Sade Poliklinik Akışı:** Tek tuş mikrofon/dikte → Otomatik analiz → Tek sayfada 9 açık klinik belge kartı (`Anamnez`, `Fizik Muayene`, `Ön Tanı & ICD-10`, `Tetkik & İstem`, `Reçete A & B`, `SOAP Epikriz`, `Aile Kartı`, `Kontrol & Sevk`, `Rapor / Sevk Yazısı`).
- **Deterministik Doz Motoru (`utils/doseEngine.ts`):** Doz hesapları (`mg` ve `mL`) asla LLM tarafından yapılmaz; `data/formulary.json`, `data/otc_formulary.json` ve `data/who_weight_p50.json` üzerinden saf fonksiyonlarla hesaplanır.
- **KVKK / GDPR Güvenlik Duvarı (`shared/piiMasker.ts` & `server/index.ts`):** İstemci ve sunucu tarafında çift katmanlı PII maskeleme, ham ses belleğini anında sıfırlama, silinemez değişiklik kaydı (`shared/auditLog.ts`) ve hekim onay kapısı (`shared/approvalGate.ts`).
- **Ek Modüller (`Daha Fazla / Ayarlar > Gelişmiş`):** Bebeğe özel dinamik muayene şablonu, ses komutuyla düzenleme, hasta geçmişi birleştirme, T.C. Sağlık Bakanlığı ulusal aşı & gelişim takvimi, WHO büyüme eğrisi grafiği, hekim üslubu öğrenme ve p50/p95 performans izleme.

## Kurulum ve Çalıştırma

```bash
npm install

# AB (europe-west1) Vertex AI Backend Proxy (http://localhost:8787)
npm run dev:server

# İstemci Arayüzü (http://localhost:5173)
npm run dev

# Testler ve Üretim Derlemesi
npm test
npm run build
```

---

**Bu uygulama Dr. Hüseyin Tatar tarafından hazırlanmıştır. Copyright 2026**

