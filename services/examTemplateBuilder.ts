import {
  DynamicExamTemplate,
  EncounterState,
  ExamTemplateSectionField,
  PreliminaryDiagnosis,
} from '../shared/types';
import { computeGrowthEvaluation } from './growthCurveService';

interface AgeVitalRange {
  label: string;
  kta: [number, number];
  ss: [number, number];
  taSys: [number, number];
  spo2Min: number;
  kdzMax: number;
}

function getAgeSpecificVitalRanges(ageMonths: number | null): AgeVitalRange {
  const m = ageMonths ?? 6;
  if (m < 1) {
    return {
      label: 'Yenidoğan (0–28 gün)',
      kta: [100, 180],
      ss: [30, 60],
      taSys: [60, 90],
      spo2Min: 95,
      kdzMax: 2,
    };
  }
  if (m <= 12) {
    return {
      label: 'Süt Çocuğu (1–12 ay)',
      kta: [100, 160],
      ss: [25, 50],
      taSys: [70, 100],
      spo2Min: 95,
      kdzMax: 2,
    };
  }
  if (m <= 36) {
    return {
      label: 'Erken Çocukluk (1–3 yaş)',
      kta: [90, 150],
      ss: [20, 40],
      taSys: [80, 105],
      spo2Min: 95,
      kdzMax: 2,
    };
  }
  return {
    label: 'Çocukluk Dönemi (>3 yaş)',
    kta: [70, 120],
    ss: [16, 28],
    taSys: [85, 115],
    spo2Min: 95,
    kdzMax: 2,
  };
}

function evalRange(
  val: number | undefined,
  min: number,
  max: number
): 'normal' | 'dusuk' | 'yuksek' | 'belirtilmedi' {
  if (val === undefined || Number.isNaN(val)) return 'belirtilmedi';
  if (val < min) return 'dusuk';
  if (val > max) return 'yuksek';
  return 'normal';
}

/**
 * MODÜL B – Ön Tanılara ve Yaşa Göre Bebeğe Özel Dinamik Muayene Şablonu.
 * Dökümde veya formda olmayan hiçbir bulguyu uydurmaz; "Belirtilmedi – Hekim doldurur" bırakır.
 */
export function buildDynamicExamTemplate(
  state: EncounterState,
  onTanilar: PreliminaryDiagnosis[]
): DynamicExamTemplate {
  const ranges = getAgeSpecificVitalRanges(state.weightAge.yasAy);
  const vitals = state.form.vitalBulgular ?? {};
  const ex = state.extractedExamFindings;

  const vitalAraliklar: DynamicExamTemplate['vitalAraliklar'] = [
    {
      parametre: 'Kalp Tepe Atımı (KTA)',
      normalAralik: `${ranges.kta[0]}–${ranges.kta[1]} /dk`,
      hastaDegeri: vitals.kta !== undefined ? `${vitals.kta} /dk` : 'Belirtilmedi – Hekim doldurur',
      durum: evalRange(vitals.kta, ranges.kta[0], ranges.kta[1]),
    },
    {
      parametre: 'Solunum Sayısı (SS)',
      normalAralik: `${ranges.ss[0]}–${ranges.ss[1]} /dk`,
      hastaDegeri: vitals.ss !== undefined ? `${vitals.ss} /dk` : 'Belirtilmedi – Hekim doldurur',
      durum: evalRange(vitals.ss, ranges.ss[0], ranges.ss[1]),
    },
    {
      parametre: 'Sistolik Kan Basıncı (TA)',
      normalAralik: `${ranges.taSys[0]}–${ranges.taSys[1]} mmHg`,
      hastaDegeri:
        vitals.taSistolik !== undefined
          ? `${vitals.taSistolik}/${vitals.taDiyastolik ?? '?'} mmHg`
          : 'Belirtilmedi – Hekim doldurur',
      durum: evalRange(vitals.taSistolik, ranges.taSys[0], ranges.taSys[1]),
    },
    {
      parametre: 'SpO2',
      normalAralik: `≥%${ranges.spo2Min}`,
      hastaDegeri: vitals.spo2 !== undefined ? `%${vitals.spo2}` : 'Belirtilmedi – Hekim doldurur',
      durum:
        vitals.spo2 === undefined
          ? 'belirtilmedi'
          : vitals.spo2 < ranges.spo2Min
          ? 'dusuk'
          : 'normal',
    },
    {
      parametre: 'Kapiller Dolum Zamanı (KDZ)',
      normalAralik: `≤${ranges.kdzMax} sn`,
      hastaDegeri: vitals.kdzSn !== undefined ? `${vitals.kdzSn} sn` : 'Belirtilmedi – Hekim doldurur',
      durum:
        vitals.kdzSn === undefined
          ? 'belirtilmedi'
          : vitals.kdzSn > ranges.kdzMax
          ? 'yuksek'
          : 'normal',
    },
    {
      parametre: 'Vücut Sıcaklığı (Ateş)',
      normalAralik: '36,5–37,5 °C',
      hastaDegeri:
        vitals.atesC !== undefined
          ? `${vitals.atesC} °C`
          : ex.ates ?? 'Belirtilmedi – Hekim doldurur',
      durum: evalRange(vitals.atesC, 36.0, 37.9),
    },
  ];

  const fieldOrDoctor = (
    key: string,
    label: string,
    extractedVal: string | undefined,
    options?: string[],
    warningLevel?: 'normal' | 'uyari' | 'kritik'
  ): ExamTemplateSectionField => ({
    key,
    label,
    value: extractedVal ?? 'Belirtilmedi – Hekim doldurur',
    source: extractedVal ? 'D' : 'HEKIM_DOLDURUR',
    options,
    warningLevel,
  });

  const genelDurum: ExamTemplateSectionField[] = [
    fieldOrDoctor('aktivite', 'Aktivite / Tonus', ex.aktivite, [
      'Aktif, canlı',
      'Huzursuz',
      'Hipoaktif / Letarjik',
    ]),
    fieldOrDoctor('aglama', 'Ağlama Niteliği', ex.aglama, [
      'Güçlü, teselli edilebilir',
      'İnlemeli / Zayıf',
      'Susturulamayan ağlama',
    ]),
    fieldOrDoctor('goz_temasi', 'Göz Teması ve Çevreye İlgi', ex.goz_temasi, [
      'Doğal, izliyor',
      'Azalmış',
    ]),
    fieldOrDoctor('emme_gucu', 'Emme Gücü / Oral Alım', ex.emme_gucu, [
      'Güçlü emiyor',
      'İştahsız / Azalmış',
      'Emme reddi',
    ]),
  ];

  const hidrasyon: ExamTemplateSectionField[] = [
    fieldOrDoctor('fontanel', 'Ön Fontanel', ex.fontanel, [
      'Normal bombelikte',
      'Çökük (Dehidratasyon)',
      ' Bombe',
    ]),
    fieldOrDoctor('mukoza', 'Ağız Mukozası ve Dil', ex.mukoza, [
      'Islak / Nemli',
      'Hafif kuru',
      'Çok kuru / Çatlak',
    ]),
    fieldOrDoctor('gozyasi', 'Gözyaşı Varlığı', ex.gozyasi, [
      'Mevcut',
      'Azalmış',
      'Yok',
    ]),
    fieldOrDoctor('goz_cukurlasmasi', 'Göz Kürelerinde Çöküklük', ex.goz_cukurlasmasi, [
      'Yok',
      'Hafif çökük',
      'Belirgin çökük',
    ]),
    fieldOrDoctor('cilt_turgoru', 'Cilt Turgoru', ex.cilt_turgoru, [
      'Normal (hemen döner)',
      'Hafif azalmış (1–2 sn)',
      'Hamur kıvamı (>2 sn)',
    ]),
    fieldOrDoctor(
      'kdz',
      'Kapiller Dolum Zamanı (KDZ)',
      vitals.kdzSn !== undefined ? `${vitals.kdzSn} sn` : ex.kdz,
      ['<2 sn', '2–3 sn', '>3 sn']
    ),
    fieldOrDoctor(
      'idrar_bezi_24s',
      'İdrar Çıkışı / Islak Bez Sayısı (24 saat)',
      ex.idrar_bezi_24s,
      ['≥6 ıslak bez/gün', '4–5 bez/gün (Azalmış)', '<4 bez veya >6 saat kuru bez']
    ),
  ];

  const karin: ExamTemplateSectionField[] = [
    fieldOrDoctor('distansiyon', 'Karın Distansiyonu', ex.distansiyon, [
      'Yok, rahat',
      'Hafif meteorizm',
      'Belirgin distansiyon',
    ]),
    fieldOrDoctor('bagirsak_sesleri', 'Bağırsak Sesleri', ex.bagirsak_sesleri, [
      'Normoaktif',
      'Hiperaktif (artmış)',
      'Hipoaktif / Alınmıyor',
    ]),
    fieldOrDoctor('hassasiyet', 'Karın Hassasiyeti / Defans', ex.hassasiyet, [
      'Yok',
      'Huzursuzluk / Hassasiyet var',
      'Defans / Rebound',
    ]),
    fieldOrDoctor('kitle_herni', 'Palpabl Kitle (örn. sosis kitle) / İnguinal Herni', ex.kitle_herni, [
      'Saptanmadı',
      'Şüpheli kitle',
      'İnguinal herni',
    ]),
    fieldOrDoctor('perianal_cilt', 'Perianal Cilt / Rektal Görünüm', ex.perianal_cilt, [
      'Doğal',
      'Perianal eritem / Pişik',
      'Anal fissür',
    ]),
  ];

  const diskiGorunum = state.hasBloodyStool
    ? 'Kanlı ve sulu dışkı'
    : state.hasMucoidStool
    ? `Mukuslu ishal (${state.extractedDuration || 'süre dökümde'})`
    : ex.diski_gorunum;

  const diskiMikroskopi = state.hasStoolLeukocytes
    ? 'Gaita mikroskopisinde bol lökosit (+)'
    : ex.diski_mikroskopi;

  const diski: ExamTemplateSectionField[] = [
    fieldOrDoctor(
      'diski_gorunum',
      'Dışkı Görünümü ve Kıvamı',
      diskiGorunum,
      ['Sulu', 'Mukuslu sulu', 'Kanlı-mukuslu (dizanteriform)', 'Şekilli'],
      state.hasMucoidStool || state.hasBloodyStool ? 'uyari' : undefined
    ),
    fieldOrDoctor(
      'diski_kan',
      'Makroskopik Kan',
      state.hasBloodyStool ? 'Pozitif (+)' : ex.diski_kan,
      ['Yok (hekim/aile teyidi)', 'Çizgi tarzında kan', 'Belirgin kanlı dışkı']
    ),
    fieldOrDoctor(
      'diski_mukus',
      'Mukus Varlığı',
      state.hasMucoidStool ? 'Pozitif (+) – Mukuslu dışkı' : ex.diski_mukus,
      ['Yok', 'Var (+)']
    ),
    fieldOrDoctor('diski_sayi_24s', 'Dışkılama Sayısı / 24 Saat', ex.diski_sayi_24s, [
      '3–5 kez/gün',
      '6–10 kez/gün',
      '>10 kez/gün',
    ]),
    fieldOrDoctor(
      'diski_mikroskopi',
      'Gaita Mikroskopisi (Lökosit / Eritrosit)',
      diskiMikroskopi,
      ['Bakılmadı', 'Lökosit/Eritrosit yok', 'Bol lökosit (+)', 'Lökosit + Eritrosit (+)'],
      state.hasStoolLeukocytes ? 'kritik' : undefined
    ),
  ];

  // Otit öyküsü varsa kulak muayenesi bölümü otomatik eklenir
  const kulakMuayenesi: ExamTemplateSectionField[] | undefined = state.hasOtitisHistory
    ? [
        fieldOrDoctor('otoskopi_sag_sol', 'Otoskopi / Timpanik Membran (Sağ & Sol)', ex.otoskopi, [
          'Hiperemik / Bombe',
          'Matlaşmış, bombeleşme gerilemiş',
          'Doğal sedefi görünüm, ışık refleksi (+)',
          'Otoraji / Akıntı',
        ]),
        fieldOrDoctor(
          'otit_tedavi_yaniti',
          'Önceki Otit Tedavisine (ör. Seftriakson) Klinik Yanıt',
          ex.otit_tedavi_yaniti,
          ['Kulak ağrısı/ateş geriledi', 'Yanıt kısmi', 'Bulgular devam ediyor']
        ),
      ]
    : undefined;

  // Beslenme ve büyüme (WHO büyüme eğrisi modülüyle bağlantılı)
  const growthEval = computeGrowthEvaluation({
    gender: state.weightAge.cinsiyet,
    ageMonths: state.weightAge.yasAy ?? 5,
    correctedAgeMonths: state.weightAge.duzeltilmisYasAy,
    useCorrectedAge: state.weightAge.prematureMi,
    currentWeightKg:
      state.weightAge.kiloKaynagi === 'SESTEN' || state.weightAge.kiloKaynagi === 'FORMDAN'
        ? state.weightAge.kiloKg ?? undefined
        : undefined,
    currentLengthCm: state.form.boyCm,
    currentHeadCm: state.form.basCevresiCm,
    historyVisits: state.form.gecmisMuayeneler ?? [],
  });

  const beslenmeBuyume: ExamTemplateSectionField[] = [
    {
      key: 'kilo_persentil',
      label: 'Güncel Kilo ve WHO Persentili',
      value:
        state.weightAge.kiloKg !== null
          ? `${state.weightAge.kiloKg} kg (${state.weightAge.kiloKaynagi}) — WHO Kanalı: ${growthEval.weightPercentileBand}`
          : 'Belirtilmedi – Hekim doldurur',
      source:
        state.weightAge.kiloKaynagi === 'SESTEN'
          ? 'D'
          : state.weightAge.kiloKaynagi === 'FORMDAN'
          ? 'F'
          : 'HEKIM_DOLDURUR',
    },
    fieldOrDoctor(
      'boy_cm',
      'Boy / Uzunluk (cm) ve Persentil',
      state.form.boyCm ? `${state.form.boyCm} cm (${growthEval.lengthPercentileBand})` : undefined
    ),
    fieldOrDoctor(
      'bas_cevresi_cm',
      'Baş Çevresi (cm) ve Persentil',
      state.form.basCevresiCm
        ? `${state.form.basCevresiCm} cm (${growthEval.headPercentileBand})`
        : undefined
    ),
    fieldOrDoctor(
      'son_kilo_degisimi',
      'Son Tartıya Göre Kilo Değişimi (Akut Dehidratasyon Kaybı %)',
      ex.son_kilo_degisimi
    ),
    fieldOrDoctor(
      'beslenme_sekli',
      'Beslenme Türü (Anne sütü / Formül mama / Ek gıda)',
      state.form.beslenmeTuru ?? ex.beslenme_sekli
    ),
  ];

  const taniyaOzguKontrolListesi = [
    {
      id: 'chk_dehidratasyon',
      metin: 'Ağız mukozası, gözyaşı, ön fontanel ve son 24 saatteki ıslak bez sayısını teyit et',
      isaretli: false,
    },
    {
      id: 'chk_kanli_diski',
      metin: 'Dışkıda taze kan / çilek jölesi görünümü ve aralıklı ağlama krizi (invajinasyon dışlama) sorgula',
      isaretli: false,
    },
    {
      id: 'chk_ab_detay',
      metin: 'Kullanılan antibiyotiğin (ör. seftriakson) tam dozu, uygulama yolu ve son doz saatini doğrula',
      isaretli: false,
    },
    {
      id: 'chk_beslenme_ispa',
      metin: 'Anne sütü / inek sütü bazlı mama maruziyetini ve atopik dermatit eşliğini kontrol et',
      isaretli: false,
    },
  ];

  if (state.hasOtitisHistory) {
    taniyaOzguKontrolListesi.push({
      id: 'chk_otoskopi',
      metin: 'Bilateral otoskopi ile akut otitis media düzelme durumunu değerlendir; ek parenteral antibiyotik gerekliliğini gözden geçir',
      isaretli: false,
    });
  }

  const onerilenTetkikler: DynamicExamTemplate['onerilenTetkikler'] = [
    {
      id: 'lab_gaita_kulturu',
      ad: 'Gaita Kültürü (Salmonella, Shigella, Campylobacter)',
      gerekce:
        'Mukuslu dışkı ve gaita mikroskopisinde bol lökosit varlığında invazif bakteriyel enterit etkenini belirlemek için önerilir.',
      hekimSecimi: state.hasStoolLeukocytes || state.hasBloodyStool,
    },
    {
      id: 'lab_gaita_mikroskopi_kontrol',
      ad: 'Taze Gaita Mikroskopisi (Eritrosit / Parazit / pH / İndirgeyici Madde)',
      gerekce: 'Eşlik eden eritrosit, amip trofozoiti veya sekonder laktoz intoleransını değerlendirmek için.',
      hekimSecimi: false,
    },
    {
      id: 'lab_viral_antijen',
      ad: 'Gaitada Rotavirüs / Adenovirüs Antijeni',
      gerekce: 'Aşı durumu belirsizse eşlik eden viral etiyolojiyi değerlendirmek için.',
      hekimSecimi: false,
    },
    {
      id: 'lab_elektrolit_bobrek',
      ad: 'Serum Elektrolitleri, Üre, Kreatinin, Kan Gazı ve Glukoz',
      gerekce: 'Orta/ağır dehidratasyon, oral alım azlığı veya letarji saptanırsa endikedir.',
      hekimSecimi: state.hasDehydrationSigns,
    },
    {
      id: 'lab_cdiff_uyari',
      ad: 'C. difficile Toksin A/B (DİKKAT: <12 ay rutin önerilmez)',
      gerekce:
        '<12 ay bebeklerde asemptomatik C. difficile kolonizasyonu (%30–50) çok yüksektir; yalnızca ağır psödomembranöz kolit şüphesinde ve diğer etkenler dışlandığında hekim kararıyla yorumlanmalıdır.',
      hekimSecimi: false,
    },
  ];

  // Ön tanılara göre ek spesifik kontrol
  if (onTanilar.some((t) => t.ad.toLowerCase().includes('inek sütü'))) {
    onerilenTetkikler.push({
      id: 'lab_gaita_gizli_kan',
      ad: 'Gaitada Gizli Kan ve Klinik Eliminasyon İzlemi',
      gerekce: 'İnek sütü protein proktokoliti ayırıcı tanısı düşünülürse.',
      hekimSecimi: false,
    });
  }

  return {
    yasGrubuEtiketi: ranges.label,
    vitalAraliklar,
    genelDurum,
    hidrasyon,
    dehidratasyonSkoru: {
      olcek: 'WHO / CDS',
      deger: 'Hekim girer',
      yorum: 'Muayene bulgularına göre Dehidratasyon Yok / Hafif-Orta / Ağır olarak hekim işaretler.',
    },
    karin,
    diski,
    kulakMuayenesi,
    beslenmeBuyume,
    taniyaOzguKontrolListesi,
    onerilenTetkikler,
  };
}
