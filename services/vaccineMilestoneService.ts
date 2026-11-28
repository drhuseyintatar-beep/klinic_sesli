import milestonesJson from '../data/milestones.json';
import vaccineJson from '../data/vaccineSchedule.json';

export interface VaccineItemStatus {
  id: string;
  asiAdi: string;
  dozSirasi: string;
  hedefAy: number;
  durum: 'yapilmis' | 'yaklasan' | 'geciken' | 'eksik';
  telafiOnerisiHekimKarari?: string;
}

export interface MilestoneCheckItem {
  id: string;
  kategori: 'kaba_motor' | 'ince_motor' | 'dil' | 'sosyal_duygusal';
  aciklama: string;
  tamamlandi: boolean;
}

export interface VaccineAndMilestoneEvaluation {
  kaynakAsi: string;
  sonDogrulamaAsi: string;
  kaynakGelisim: string;
  sonDogrulamaGelisim: string;
  yasAy: number;
  yapilmisAsilar: VaccineItemStatus[];
  yaklasanAsilar: VaccineItemStatus[];
  gecikenAsilar: VaccineItemStatus[];
  eksikAsilar: VaccineItemStatus[];
  gelisimBasamaklari: MilestoneCheckItem[];
  gelisimSapmaUyarisi: string | null;
  onerilenKontrolTarihi: string;
  muayeneNotuBolumu: string;
  aileKartiOzeti: string;
}

/**
 * ÖZELLİK 4 – T.C. SAĞLIK BAKANLIĞI AŞI TAKVİMİ VE GELİŞİM BASAMAKLARI
 * Değerleri modelin ezberinden değil, doğrudan `data/vaccineSchedule.json` ve `data/milestones.json` dosyalarından okur.
 */
export function evaluateVaccinesAndMilestones(params: {
  ageMonths: number;
  completedVaccineIdsOrNames: string[];
  uncheckedMilestoneIds?: string[];
  referenceDateIso?: string;
}): VaccineAndMilestoneEvaluation {
  const { ageMonths, completedVaccineIdsOrNames, uncheckedMilestoneIds = [] } = params;
  const refDate = params.referenceDateIso
    ? new Date(params.referenceDateIso)
    : new Date();

  const normalizedDone = completedVaccineIdsOrNames.map((s) => s.toLowerCase().trim());

  const yapilmisAsilar: VaccineItemStatus[] = [];
  const yaklasanAsilar: VaccineItemStatus[] = [];
  const gecikenAsilar: VaccineItemStatus[] = [];
  const eksikAsilar: VaccineItemStatus[] = [];

  for (const v of vaccineJson.asilar) {
    const fullLabel = `${v.asi_adi} ${v.doz_sirasi}`.toLowerCase();
    const isCompleted =
      normalizedDone.includes(v.id.toLowerCase()) ||
      normalizedDone.some((d) => d === fullLabel || fullLabel.includes(d));

    if (isCompleted) {
      yapilmisAsilar.push({
        id: v.id,
        asiAdi: v.asi_adi,
        dozSirasi: v.doz_sirasi,
        hedefAy: v.hedef_ay,
        durum: 'yapilmis',
      });
    } else if (ageMonths >= v.gecikme_esik_ay) {
      // Yaşı gecikme eşiğini geçmiş ama yapılmamış -> GECİKEN ("Hekim kararı" telafi notuyla!)
      const item: VaccineItemStatus = {
        id: v.id,
        asiAdi: v.asi_adi,
        dozSirasi: v.doz_sirasi,
        hedefAy: v.hedef_ay,
        durum: 'geciken',
        telafiOnerisiHekimKarari: v.telafi_notu,
      };
      gecikenAsilar.push(item);
      eksikAsilar.push({ ...item, durum: 'eksik' });
    } else if (v.hedef_ay <= ageMonths) {
      // Tam hedef ayında, henüz gecikme eşiğine girmemiş -> EKSİK / ŞİMDİ ZAMANI
      eksikAsilar.push({
        id: v.id,
        asiAdi: v.asi_adi,
        dozSirasi: v.doz_sirasi,
        hedefAy: v.hedef_ay,
        durum: 'eksik',
        telafiOnerisiHekimKarari: `Hekim kararı: ${v.hedef_ay}. ay takvim dozu zamanı gelmiştir.`,
      });
    } else if (v.hedef_ay <= ageMonths + 2) {
      // Önümüzdeki 1–2 ay içinde yapılacak -> YAKLAŞAN
      yaklasanAsilar.push({
        id: v.id,
        asiAdi: v.asi_adi,
        dozSirasi: v.doz_sirasi,
        hedefAy: v.hedef_ay,
        durum: 'yaklasan',
      });
    }
  }

  // Yaşa uygun gelişim basamakları
  const matchingBand =
    milestonesJson.basamaklar.find(
      (b) => ageMonths >= b.yas_ay_min && ageMonths <= b.yas_ay_maks
    ) ?? milestonesJson.basamaklar[milestonesJson.basamaklar.length - 1];

  const gelisimBasamaklari: MilestoneCheckItem[] = [];
  const addCat = (
    cat: MilestoneCheckItem['kategori'],
    items: string[]
  ) => {
    items.forEach((txt, idx) => {
      const id = `ms_${cat}_${idx}`;
      gelisimBasamaklari.push({
        id,
        kategori: cat,
        aciklama: txt,
        tamamlandi: !uncheckedMilestoneIds.includes(id),
      });
    });
  };

  addCat('kaba_motor', matchingBand.kaba_motor);
  addCat('ince_motor', matchingBand.ince_motor);
  addCat('dil', matchingBand.dil);
  addCat('sosyal_duygusal', matchingBand.sosyal_duygusal);

  const missedCount = gelisimBasamaklari.filter((m) => !m.tamamlandi).length;
  const gelisimSapmaUyarisi =
    missedCount > 0
      ? `Yaşa göre ${missedCount} gelişim basamağında gecikme/sapma işaretlendi — ayrıntılı gelişimsel değerlendirme ve yakın izlem (hekim değerlendirmesi) önerilir.`
      : null;

  // Kontrol randevusu tarihi önerisi (yaklaşan aşı ayına veya 30 gün sonrasına)
  const nextVaccineMonth = yaklasanAsilar[0]?.hedefAy;
  const monthsUntilNext =
    nextVaccineMonth !== undefined ? Math.max(1, nextVaccineMonth - ageMonths) : 1;
  const followUpDate = new Date(
    refDate.getTime() + monthsUntilNext * 30 * 24 * 60 * 60 * 1000
  )
    .toISOString()
    .slice(0, 10);

  const muayeneNotuBolumu = [
    `AŞI VE GELİŞİM DEĞERLENDİRMESİ (${ageMonths}. ay):`,
    `• Yapılmış Aşılar: ${
      yapilmisAsilar.map((a) => `${a.asiAdi} (${a.dozSirasi})`).join(', ') || 'Kayıt girilmedi'
    }`,
    `• Geciken Aşılar: ${
      gecikenAsilar
        .map((a) => `${a.asiAdi} ${a.dozSirasi} [${a.telafiOnerisiHekimKarari}]`)
        .join('; ') || 'Yok'
    }`,
    `• Yaklaşan Aşılar: ${
      yaklasanAsilar
        .map((a) => `${a.asiAdi} ${a.dozSirasi} (${a.hedefAy}. ay)`)
        .join(', ') || 'Yok'
    }`,
    `• Gelişim İzlemi: ${
      gelisimSapmaUyarisi ?? 'Yaşa uygun gelişim basamakları uyumlu.'
    }`,
    `• Önerilen Rutin İzlem/Aşı Tarihi: ${followUpDate}`,
  ].join('\n');

  const aileKartiOzeti =
    gecikenAsilar.length > 0
      ? `Bebeğinizin eksik/geciken aşıları (${gecikenAsilar
          .map((a) => `${a.asiAdi} ${a.dozSirasi}`)
          .join(', ')}) için hekiminizin belirlediği telafi takvimine uyunuz. Bir sonraki rutin izlem önerisi: ${followUpDate}.`
      : `Sıradaki rutin aşınız: ${
          yaklasanAsilar
            .map((a) => `${a.asiAdi} ${a.dozSirasi} (${a.hedefAy}. ay)`)
            .join(', ') || 'Takvim yaşına uygun'
        }. Önerilen kontrol tarihi: ${followUpDate}.`;

  return {
    kaynakAsi: vaccineJson.kaynak,
    sonDogrulamaAsi: vaccineJson.son_dogrulama,
    kaynakGelisim: milestonesJson.kaynak,
    sonDogrulamaGelisim: milestonesJson.son_dogrulama,
    yasAy: ageMonths,
    yapilmisAsilar,
    yaklasanAsilar,
    gecikenAsilar,
    eksikAsilar,
    gelisimBasamaklari,
    gelisimSapmaUyarisi,
    onerilenKontrolTarihi: followUpDate,
    muayeneNotuBolumu,
    aileKartiOzeti,
  };
}
