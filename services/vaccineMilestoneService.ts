import milestonesJson from '../data/milestones.json';
import vaccineJson from '../data/vaccineSchedule.json';
import type {
  WellChildRoutineVaccineItem,
  WellChildSpecialVaccineItem,
} from '../shared/types';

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

interface RoutineWindowJson {
  ay: number;
  etiket: string;
  routineVaccines: string[];
  not: string;
}

interface SpecialVaccineJson {
  id: string;
  asi_adi: string;
  doz_etiketi: string;
  pencere_etiketi: string;
  hedef_ay_min: number;
  hedef_ay_maks: number;
  ilk_doz_ust_sinir_gun?: number;
  son_doz_ust_sinir_gun?: number;
  gereken_onceki_doz_id?: string;
  sema_notu: string;
  koruyuculuk_aciklamasi: string;
}

interface VaccineExceptionJson {
  id: string;
  kosul: string;
  hedef_ay: number;
  asi_adi: string;
  doz_etiketi: string;
  not: string;
}

interface VaccineScheduleRootJson {
  kaynak: string;
  kaynak_surum_yili: number;
  son_dogrulama: string;
  surum: string;
  istisnalar?: VaccineExceptionJson[];
  aylik_pencereler: RoutineWindowJson[];
  specialVaccinesCEHAD: SpecialVaccineJson[];
}

const VACCINE_ROOT = vaccineJson as unknown as VaccineScheduleRootJson;

export const ROUTINE_VACCINE_WINDOWS: readonly RoutineWindowJson[] =
  VACCINE_ROOT.aylik_pencereler;
export const SPECIAL_VACCINES_CEHAD: readonly SpecialVaccineJson[] =
  VACCINE_ROOT.specialVaccinesCEHAD;
export const HBSAG_POSITIVE_MOTHER_EXCEPTION: VaccineExceptionJson | null =
  VACCINE_ROOT.istisnalar?.find((i) => i.id === 'hbsag_pozitif_anne_hepb_2') ?? null;

/**
 * Aşı takvimi dosyasında kaynak sürüm yılı (`kaynak_surum_yili`) ve son doğrulama tarihi (`son_dogrulama`) zorunludur.
 */
export function validateVaccineScheduleMetadata(data: unknown): string[] {
  const errors: string[] = [];
  if (typeof data !== 'object' || data === null) {
    return ['Aşı takvimi kök nesnesi bulunamadı'];
  }
  const obj = data as Record<string, unknown>;
  if (
    typeof obj.kaynak_surum_yili !== 'number' ||
    !Number.isInteger(obj.kaynak_surum_yili) ||
    obj.kaynak_surum_yili < 2000 ||
    obj.kaynak_surum_yili > 2100
  ) {
    errors.push('kaynak_surum_yili (4 haneli yıl) zorunludur');
  }
  if (
    typeof obj.son_dogrulama !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(obj.son_dogrulama.trim())
  ) {
    errors.push('son_dogrulama (YYYY-AA-GG) zorunludur');
  }
  return errors;
}

export function getVaccineScheduleSourceInfo(): import('../shared/types').VaccineScheduleSourceInfo {
  const errors = validateVaccineScheduleMetadata(VACCINE_ROOT);
  if (errors.length > 0) {
    throw new Error(`data/vaccineSchedule.json zorunlu alan hatası: ${errors.join('; ')}`);
  }
  return {
    kaynak: VACCINE_ROOT.kaynak,
    kaynakSurumYili: VACCINE_ROOT.kaynak_surum_yili,
    sonDogrulama: VACCINE_ROOT.son_dogrulama,
    surum: VACCINE_ROOT.surum,
  };
}

export const ROTAVIRUS_FIRST_DOSE_LOCK_TEXT =
  '1. doz başlangıç üst sınırı (14 hf 6 gün) aşıldığı için başlanmaz';
export const ROTAVIRUS_FAMILY_15TH_WEEK_NOTE =
  'Rotavirüs aşısının 1. dozu en geç 14 hafta 6 günlükken (15. haftadan önce) başlanmalıdır; bu sınır aşıldıysa aşıya başlanmaz. Son doz en geç 32 hafta 0 günde tamamlanır.';

function normalizeTr(s: string): string {
  return s.toLocaleLowerCase('tr-TR').trim();
}

function isVaccineRecorded(completed: string[], idOrName: string, altName?: string): boolean {
  const target = normalizeTr(idOrName);
  const alt = altName ? normalizeTr(altName) : null;
  return completed.some((c) => {
    const n = normalizeTr(c);
    return n === target || (alt !== null && (n === alt || alt.includes(n) && n.length > 6));
  });
}

/**
 * Sağlam çocuk izlemi için KRONOLOJİK yaşa göre T.C. Sağlık Bakanlığı rutin GBP penceresi
 * ve ÇEHAD özel aşı önerilerini döndürür (prematürede de düzeltilmiş yaş KULLANILMAZ).
 */
export function evaluateWellChildVaccineWindow(params: {
  chronologicalAgeMonths: number;
  chronologicalAgeDays: number;
  completedVaccines?: string[];
}): {
  routineWindowMonth: number;
  routineWindowNoteTr: string;
  dueRoutineVaccines: WellChildRoutineVaccineItem[];
  catchUpCheckVaccines: WellChildRoutineVaccineItem[];
  specialVaccinesCEHAD: WellChildSpecialVaccineItem[];
  familySpecialVaccinesPdfNotes: string[];
} {
  const months = Math.max(0, params.chronologicalAgeMonths);
  const days = Math.max(0, params.chronologicalAgeDays);
  const completed = params.completedVaccines ?? [];

  const eligibleWindows = ROUTINE_VACCINE_WINDOWS.filter((w) => w.ay <= months + 0.001);
  const currentWindow =
    eligibleWindows.length > 0
      ? eligibleWindows[eligibleWindows.length - 1]
      : ROUTINE_VACCINE_WINDOWS[0];

  const dueRoutineVaccines = currentWindow.routineVaccines.map((name, idx) => ({
    id: `routine_${currentWindow.ay}_${idx}`,
    name,
    doseLabel: name,
    targetMonth: currentWindow.ay,
    status: isVaccineRecorded(completed, name)
      ? ('yapilmis' as const)
      : ('bu_ay_yapilacak' as const),
    noteTr: currentWindow.not,
  }));

  const catchUpCheckVaccines = ROUTINE_VACCINE_WINDOWS.filter(
    (w) => w.ay < currentWindow.ay
  ).flatMap((w) =>
    w.routineVaccines
      .filter((name) => !isVaccineRecorded(completed, name))
      .map((name, idx) => ({
        id: `catchup_${w.ay}_${idx}`,
        name,
        doseLabel: name,
        targetMonth: w.ay,
        status: 'eksik_kontrol' as const,
        noteTr: `${w.etiket} aşısı kayıtta görünmüyor – aşı kartı/e-Nabız kaydından teyit edin; eksikse hekim kararıyla telafi planlanır.`,
      }))
  );

  const rota1Done =
    isVaccineRecorded(completed, 'cehad_rotavirus_1') ||
    completed.some((c) => /rotavir[üu]s/i.test(c));

  const specialVaccinesCEHAD = SPECIAL_VACCINES_CEHAD.filter(
    (s) => months >= s.hedef_ay_min - 0.001 && months <= s.hedef_ay_maks + 0.999
  ).map((s) => {
    const done = isVaccineRecorded(completed, s.id, `${s.asi_adi} ${s.doz_etiketi}`);
    let status: 'onerilir' | 'yas_siniri_engelli' | 'yapilmis' = done
      ? 'yapilmis'
      : 'onerilir';
    let lockWarningTr: string | undefined;

    if (!done && s.id.startsWith('cehad_rotavirus')) {
      const firstLimit = s.ilk_doz_ust_sinir_gun ?? 104;
      const lastLimit = s.son_doz_ust_sinir_gun ?? 224;
      const isFirstDose = s.id === 'cehad_rotavirus_1';
      if ((isFirstDose || !rota1Done) && days > firstLimit) {
        status = 'yas_siniri_engelli';
        lockWarningTr = isFirstDose
          ? `Bebek ${Math.floor(days / 7)} hafta ${days % 7} günlük: ${ROTAVIRUS_FIRST_DOSE_LOCK_TEXT}.`
          : `Daha önce hiç Rotavirüs aşısı yapılmamış (${Math.floor(days / 7)} hafta ${days % 7} günlük): ${ROTAVIRUS_FIRST_DOSE_LOCK_TEXT}.`;
      } else if (days > lastLimit) {
        status = 'yas_siniri_engelli';
        lockWarningTr =
          'Rotavirüs son doz üst sınırı (32 hf 0 gün) aşıldığı için kalan doz uygulanmaz.';
      }
    }

    return {
      id: s.id,
      name: s.asi_adi,
      doseLabel: s.doz_etiketi,
      windowLabel: s.pencere_etiketi,
      status,
      lockWarningTr,
      scheduleNoteTr: s.sema_notu,
      protectionSummaryTr: s.koruyuculuk_aciklamasi,
    };
  });

  const familySpecialVaccinesPdfNotes: string[] = [];
  const seenNames = new Set<string>();
  for (const sv of specialVaccinesCEHAD) {
    if (sv.status === 'onerilir' && !seenNames.has(sv.name)) {
      seenNames.add(sv.name);
      familySpecialVaccinesPdfNotes.push(sv.protectionSummaryTr);
    }
  }
  if (specialVaccinesCEHAD.some((s) => s.id.startsWith('cehad_rotavirus'))) {
    familySpecialVaccinesPdfNotes.push(ROTAVIRUS_FAMILY_15TH_WEEK_NOTE);
  }

  return {
    routineWindowMonth: currentWindow.ay,
    routineWindowNoteTr: currentWindow.not,
    dueRoutineVaccines,
    catchUpCheckVaccines,
    specialVaccinesCEHAD,
    familySpecialVaccinesPdfNotes,
  };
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
