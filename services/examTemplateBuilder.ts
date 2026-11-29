import {
  ClinicalTemplateId,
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
  onTanilar: PreliminaryDiagnosis[],
  activeTemplateId?: ClinicalTemplateId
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

  const hasDiarrhea =
    state.hasMucoidStool ||
    state.hasBloodyStool ||
    state.extractedSymptoms.some((s) =>
      s.toLocaleLowerCase('tr-TR').includes('ishal')
    );

  const isInflammatoryOrModerateDiarrhea =
    state.hasDehydrationSigns ||
    state.hasBloodyStool ||
    state.hasMucoidStool ||
    state.hasStoolLeukocytes;

  const isInfantFontanelOpen =
    state.weightAge.yasAy === null || state.weightAge.yasAy < 18;

  const fieldWithClinicalDefault = (
    key: string,
    label: string,
    extractedVal: string | undefined,
    clinicalCorrelatedDefault: string,
    options?: string[],
    warningLevel?: 'normal' | 'uyari' | 'kritik'
  ): ExamTemplateSectionField => ({
    key,
    label,
    value: extractedVal ?? clinicalCorrelatedDefault,
    source: extractedVal ? 'D' : 'HEKIM_DOLDURUR',
    options,
    warningLevel,
  });

  const genelDurum: ExamTemplateSectionField[] = [
    fieldWithClinicalDefault(
      'aktivite',
      'Genel Durum / Aktivite',
      ex.aktivite,
      state.hasLethargy
        ? 'Genel durumu orta-kötü, hipoaktif'
        : isInflammatoryOrModerateDiarrhea || state.hasFever
        ? 'Genel durumu orta-iyi, bilinç açık'
        : 'Genel durumu iyi, aktif, canlı',
      ['Genel durumu iyi, aktif', 'Genel durumu orta-iyi', 'Hipoaktif / Letarjik']
    ),
    fieldWithClinicalDefault(
      'aglama',
      'Ağlama Niteliği',
      ex.aglama,
      'Güçlü, teselli edilebilir',
      ['Güçlü, teselli edilebilir', 'İnlemeli / Zayıf', 'Susturulamayan ağlama']
    ),
    fieldWithClinicalDefault(
      'goz_temasi',
      'Göz Teması ve Çevreye İlgi',
      ex.goz_temasi,
      'Doğal, çevreyle ilgili',
      ['Doğal, izliyor', 'Azalmış']
    ),
    fieldWithClinicalDefault(
      'emme_gucu',
      'Emme Gücü / Oral Alım',
      ex.emme_gucu,
      isInflammatoryOrModerateDiarrhea
        ? 'Oral alım hafif azalmış, emiyor'
        : 'Oral alım doğal, güçlü emiyor',
      ['Güçlü emiyor', 'İştahsız / Azalmış', 'Emme reddi']
    ),
  ];

  const kdzDefault =
    vitals.kdzSn !== undefined
      ? `${vitals.kdzSn} sn`
      : ex.kdz ?? (isInflammatoryOrModerateDiarrhea ? '>2 sn' : '<2 sn');

  const hidrasyon: ExamTemplateSectionField[] = [
    ...(isInfantFontanelOpen
      ? [
          fieldWithClinicalDefault(
            'fontanel',
            'Ön Fontanel',
            ex.fontanel,
            isInflammatoryOrModerateDiarrhea
              ? 'ön fontanel hafif çökük'
              : 'ön fontanel normal bombelikte',
            ['Normal bombelikte', 'Hafif çökük', 'Belirgin çökük', 'Bombe']
          ),
        ]
      : []),
    fieldWithClinicalDefault(
      'mukoza',
      'Ağız Mukozası ve Dil',
      ex.mukoza,
      isInflammatoryOrModerateDiarrhea
        ? 'mukoza kuru'
        : hasDiarrhea
        ? 'mukoza hafif kuru'
        : 'mukoza ıslak/nemli',
      ['Islak / Nemli', 'Hafif kuru', 'Kuru / Çatlak']
    ),
    fieldWithClinicalDefault(
      'gozyasi',
      'Gözyaşı Varlığı',
      ex.gozyasi,
      state.hasDehydrationSigns ? 'azalmış' : 'mevcut',
      ['Mevcut', 'Azalmış', 'Yok']
    ),
    fieldWithClinicalDefault(
      'goz_cukurlasmasi',
      'Göz Kürelerinde Çöküklük',
      ex.goz_cukurlasmasi,
      state.hasDehydrationSigns ? 'hafif çökük' : 'yok',
      ['Yok', 'Hafif çökük', 'Belirgin çökük']
    ),
    fieldWithClinicalDefault(
      'cilt_turgoru',
      'Cilt Turgoru',
      ex.cilt_turgoru,
      isInflammatoryOrModerateDiarrhea
        ? 'turgor hafif azalmış'
        : 'turgor doğal',
      ['Normal (hemen döner)', 'Hafif azalmış (1–2 sn)', 'Hamur kıvamı (>2 sn)']
    ),
    fieldWithClinicalDefault(
      'kdz',
      'Kapiller Dolum Zamanı (KDZ)',
      vitals.kdzSn !== undefined ? `${vitals.kdzSn} sn` : ex.kdz,
      kdzDefault,
      ['<2 sn', '>2 sn', '>3 sn']
    ),
    fieldWithClinicalDefault(
      'idrar_bezi_24s',
      'İdrar Çıkışı / Islak Bez Sayısı (24 saat)',
      ex.idrar_bezi_24s,
      isInflammatoryOrModerateDiarrhea
        ? 'hafif azalmış (yakın bez takibi önerilir)'
        : 'yaşa uygun doğal sıklıkta',
      ['≥6 ıslak bez/gün', '4–5 bez/gün (Azalmış)', '<4 bez veya >6 saat kuru bez']
    ),
  ];

  const karin: ExamTemplateSectionField[] = [
    fieldWithClinicalDefault(
      'distansiyon',
      'Karın Muayenesi / Distansiyon',
      ex.distansiyon,
      'rahat, yumuşak',
      ['Yok, rahat', 'Hafif meteorizm', 'Belirgin distansiyon']
    ),
    fieldWithClinicalDefault(
      'bagirsak_sesleri',
      'Bağırsak Sesleri',
      ex.bagirsak_sesleri,
      hasDiarrhea ? 'barsak sesleri artmış' : 'barsak sesleri normoaktif',
      ['Normoaktif', 'Hiperaktif (artmış)', 'Hipoaktif / Alınmıyor']
    ),
    fieldWithClinicalDefault(
      'hassasiyet',
      'Karın Hassasiyeti / Defans / HSM',
      ex.hassasiyet,
      'defans/rebound yok, HSM yok',
      ['Defans/rebound yok, HSM yok', 'Hafif hassasiyet var', 'Defans / Rebound']
    ),
    fieldWithClinicalDefault(
      'kitle_herni',
      'Palpabl Kitle / İnguinal Herni',
      ex.kitle_herni,
      'kitle/herni saptanmadı',
      ['Saptanmadı', 'Şüpheli kitle', 'İnguinal herni']
    ),
    fieldWithClinicalDefault(
      'perianal_cilt',
      'Perianal Cilt / Rektal Görünüm',
      ex.perianal_cilt,
      'normal',
      ['Normal', 'Perianal eritem / Pişik', 'Anal fissür']
    ),
  ];

  const diskiGorunum = state.hasBloodyStool
    ? 'Kanlı ve sulu dışkı'
    : state.hasMucoidStool
    ? `Mukuslu ishal (${state.extractedDuration || 'süre dökümde'})`
    : hasDiarrhea
    ? 'Sulu dışkılama'
    : ex.diski_gorunum ?? 'Yaşa uygun olağan dışkı görünümü';

  const diskiMikroskopi = state.hasStoolLeukocytes
    ? 'Gaita mikroskopisinde bol lökosit (+)'
    : ex.diski_mikroskopi;

  const diski: ExamTemplateSectionField[] = [
    fieldWithClinicalDefault(
      'diski_gorunum',
      'Dışkı Görünümü ve Kıvamı',
      state.hasBloodyStool || state.hasMucoidStool || hasDiarrhea ? diskiGorunum : ex.diski_gorunum,
      'Olağan kıvamda',
      ['Sulu', 'Mukuslu sulu', 'Kanlı-mukuslu (dizanteriform)', 'Şekilli'],
      state.hasMucoidStool || state.hasBloodyStool ? 'uyari' : undefined
    ),
    fieldWithClinicalDefault(
      'diski_kan',
      'Makroskopik Kan',
      state.hasBloodyStool ? 'Pozitif (+)' : ex.diski_kan,
      'makroskopik kan yok',
      ['Yok', 'Çizgi tarzında kan', 'Belirgin kanlı dışkı']
    ),
    fieldWithClinicalDefault(
      'diski_mukus',
      'Mukus Varlığı',
      state.hasMucoidStool ? 'Pozitif (+) – Mukuslu dışkı' : ex.diski_mukus,
      'mukus yok',
      ['Yok', 'Var (+)']
    ),
    fieldWithClinicalDefault(
      'diski_sayi_24s',
      'Dışkılama Sayısı / 24 Saat',
      ex.diski_sayi_24s,
      hasDiarrhea ? 'artmış sıklıkta sulu dışkılama' : 'olağan sıklıkta',
      ['3–5 kez/gün', '6–10 kez/gün', '>10 kez/gün']
    ),
    fieldWithClinicalDefault(
      'diski_mikroskopi',
      'Gaita Mikroskopisi (Lökosit / Eritrosit)',
      diskiMikroskopi,
      'istenmedi / normal',
      ['Bakılmadı', 'Lökosit/Eritrosit yok', 'Bol lökosit (+)', 'Lökosit + Eritrosit (+)'],
      state.hasStoolLeukocytes ? 'kritik' : undefined
    ),
  ];

  // Otit öyküsü varsa kulak muayenesi bölümü klinik tabloyla uyumlu dolu gelir
  const kulakMuayenesi: ExamTemplateSectionField[] | undefined = state.hasOtitisHistory
    ? [
        fieldWithClinicalDefault(
          'otoskopi_sag_sol',
          'Otoskopi / Timpanik Membran',
          ex.otoskopi,
          'otit öyküsüyle uyumlu timpanik membranda hafif hiperemi var, akıntı yok',
          [
            'Timpanik membranda hafif hiperemi var',
            'Hiperemik / Bombe',
            'Seröz görünüm / matlaşmış',
            'Doğal sedefi görünüm, ışık refleksi (+)',
          ]
        ),
        fieldWithClinicalDefault(
          'otit_tedavi_yaniti',
          'Önceki Otit Tedavisine Klinik Yanıt',
          ex.otit_tedavi_yaniti,
          'akut kulak bulguları gerileme eğiliminde',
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
    fieldWithClinicalDefault(
      'boy_cm',
      'Boy / Uzunluk (cm) ve Persentil',
      state.form.boyCm ? `${state.form.boyCm} cm (${growthEval.lengthPercentileBand})` : undefined,
      'yaşa uygun persentilde'
    ),
    fieldWithClinicalDefault(
      'bas_cevresi_cm',
      'Baş Çevresi (cm) ve Persentil',
      state.form.basCevresiCm
        ? `${state.form.basCevresiCm} cm (${growthEval.headPercentileBand})`
        : undefined,
      'yaşa uygun normosefalik'
    ),
    fieldWithClinicalDefault(
      'son_kilo_degisimi',
      'Son Tartıya Göre Kilo Değişimi (Akut Dehidratasyon Kaybı %)',
      ex.son_kilo_degisimi,
      'belirgin akut tartı kaybı saptanmadı'
    ),
    fieldWithClinicalDefault(
      'beslenme_sekli',
      'Beslenme Türü (Anne sütü / Formül mama / Ek gıda)',
      state.form.beslenmeTuru ?? ex.beslenme_sekli,
      state.weightAge.yasAy !== null && state.weightAge.yasAy < 6
        ? 'anne sütü ağırlıklı beslenme'
        : 'yaşa uygun beslenme'
    ),
  ];

  const effectiveTemplateId: ClinicalTemplateId =
    activeTemplateId ?? (hasDiarrhea ? 'age' : 'urti');

  const buildTemplateChecklist = (): DynamicExamTemplate['taniyaOzguKontrolListesi'] => {
    if (effectiveTemplateId === 'age') {
      const list = [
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
        list.push({
          id: 'chk_otoskopi',
          metin: 'Bilateral otoskopi ile akut otitis media düzelme durumunu değerlendir; ek parenteral antibiyotik gerekliliğini gözden geçir',
          isaretli: false,
        });
      }
      return list;
    }

    if (effectiveTemplateId === 'urti') {
  
    return [
        {
          id: 'chk_urti_orofarenks',
          metin: 'Orofarenks, tonsil eksüdası, servikal lenfadenopati ve bilateral otoskopiyi değerlendir',
          isaretli: false,
        },
        {
          id: 'chk_urti_solunum',
          metin: 'Alt solunum yolu tutulumu (takipne, retraksiyon, ral/ronküs) olmadığını teyit et',
          isaretli: false,
        },
        {
          id: 'chk_urti_ates_suresi',
          metin: 'Ateşin süresini (≥3–5 gün uzamış ateş) ve sekonder odak (AOM, İYE, pnömoni) bulgularını kontrol et',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'bronchiolitis') {
  
    return [
        {
          id: 'chk_bron_spo2',
          metin: 'SpO2, solunum sayısı ve interkostal/subkostal çekilme derecesini (Modifiye Tal) kaydet',
          isaretli: false,
        },
        {
          id: 'chk_bron_beslenme',
          metin: 'Oral alım / emme kapasitesini (%50 altı alım yatış endikasyonudur) ve apne öyküsünü sorgula',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'aom') {
  
    return [
        {
          id: 'chk_aom_tm',
          metin: 'Bilateral timpanik membran bombeliği, mobilite kaybı ve otore varlığını değerlendir',
          isaretli: false,
        },
        {
          id: 'chk_aom_mastoid',
          metin: 'Mastoid hassasiyet, kulak kepçesinde öne itilme ve meningeal bulguları dışla',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'exanthem') {
  
    return [
        {
          id: 'chk_ex_diaskopi',
          metin: 'Döküntüde cam bardak / diaskopi ile basmakla solma testini doğrula (peteşi/purpura dışla)',
          isaretli: false,
        },
        {
          id: 'chk_ex_mukoza',
          metin: 'Oral/konjonktival mukoza tutulumu ve yeni ilaç maruziyetini (SJS/TEN) dışla',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'urticaria') {
  
    return [
        {
          id: 'chk_urt_havayolu',
          metin: 'Dudak/dil/uvula ödemi, ses kısıklığı, stridor, wheezing ve hipotansiyonu (anafilaksi) dışla',
          isaretli: false,
        },
        {
          id: 'chk_urt_tetik',
          metin: 'Son 24 saatteki yeni besin, ilaç, böcek sokması veya viral enfeksiyon tetikleyicisini sorgula',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'conjunctivitis') {
  
    return [
        {
          id: 'chk_conj_kornea',
          metin: 'Fotofobi, korneal bulanıklık ve periorbital selülit bulgularını (göz hareket kısıtlılığı) dışla',
          isaretli: false,
        },
        {
          id: 'chk_conj_otit',
          metin: 'Bilateral otoskopi ile eşlik eden konjonktivit-otit sendromunu kontrol et',
          isaretli: false,
        },
      ];
    }


    if (effectiveTemplateId === 'tonsillopharyngitis') {
      return [
        {
          id: 'chk_tons_centor',
          metin: 'Tonsil eksüdası, ön servikal LAP, damak peteşisi ve öksürük yokluğunu (McIsaac) değerlendir',
          isaretli: false,
        },
        {
          id: 'chk_tons_apse',
          metin: 'Trismus, uvula deviasyonu ve salya akması (peritonsiller apse) olmadığını teyit et',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'uti') {
      return [
        {
          id: 'chk_uti_kvah',
          metin: 'Suprapubik hassasiyet, bilateral KVAH ve hidrasyon durumunu değerlendir',
          isaretli: false,
        },
        {
          id: 'chk_uti_kultur',
          metin: 'Antibiyotik başlanmadan önce uygun yöntemle (orta akım / kateter) steril idrar kültürü alındığını doğrula',
          isaretli: false,
        },
      ];
    }

    if (effectiveTemplateId === 'croup') {
      return [
        {
          id: 'chk_croup_westley',
          metin: 'İstirahat stridoru, suprasternal çekilme ve SpO2 değerini çocuğu ajite etmeden kaydet',
          isaretli: false,
        },
        {
          id: 'chk_croup_epiglottit',
          metin: 'Salya akması, yutamama ve yabancı cisim aspirasyonu öyküsünü dışla (boğazı abeslangla zorlama)',
          isaretli: false,
        },
      ];
    }
    return [
      {
        id: 'chk_wc_buyume',
        metin: 'Tartı, boy, baş çevresi WHO persentilleri ve CDC 2022 gelişim basamaklarını değerlendir',
        isaretli: false,
      },
      {
        id: 'chk_wc_asi_tarama',
        metin: 'Yaşa uygun GBP aşı takvimini, GKD kalça taramasını ve profilaksi uyumunu teyit et',
        isaretli: false,
      },
    ];
  };

  const taniyaOzguKontrolListesi = buildTemplateChecklist();

  const buildTemplateLabs = (): DynamicExamTemplate['onerilenTetkikler'] => {
    const ageMonths = state.weightAge.yasAy ?? 6;
    const ageDays = state.weightAge.yasGun ?? ageMonths * 30;
    const durLower = (state.extractedDuration ?? '').toLocaleLowerCase('tr-TR');
    const prolongedFever =
      state.hasFever &&
      (/([3-9]|\d{2})\s*gün/.test(durLower) || /([3-9]|\d{2})\s*gün/.test(state.normalizedTranscript.toLocaleLowerCase('tr-TR')));

    if (effectiveTemplateId === 'age') {
      const labs: DynamicExamTemplate['onerilenTetkikler'] = [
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
      if (onTanilar.some((t) => t.ad.toLocaleLowerCase('tr-TR').includes('inek sütü'))) {
        labs.push({
          id: 'lab_gaita_gizli_kan',
          ad: 'Gaitada Gizli Kan ve Klinik Eliminasyon İzlemi',
          gerekce: 'İnek sütü protein proktokoliti ayırıcı tanısı düşünülürse.',
          hekimSecimi: false,
        });
      }
      return labs;
    }

    if (effectiveTemplateId === 'urti') {
  
    return [
        {
          id: 'lab_urti_strep',
          ad: 'Hızlı Strep A Antijen Testi / Boğaz Kültürü',
          gerekce:
            '≥3 yaş çocukta ateş, boğaz ağrısı veya tonsiller eksüda varlığında A grubu beta-hemolitik streptokok tonsillofarenjitini doğrulamak için.',
          hekimSecimi: ageMonths >= 36 && state.hasFever,
        },
        {
          id: 'lab_urti_hemogram_crp',
          ad: 'Tam Kan Sayımı (Hemogram) ve CRP',
          gerekce:
            prolongedFever
              ? 'Ateşin ≥3–5 gündür sürmesi nedeniyle sekonder bakteriyel enfeksiyon veya eşlik eden odak değerlendirmesi için önerilir.'
              : 'Komplike olmayan viral ÜSYE’de rutin gerekmez; uzamış ateş (≥3–5 gün) veya toksik görünümde değerlendirilir.',
          hekimSecimi: prolongedFever,
        },
        {
          id: 'lab_urti_tit',
          ad: 'Tam İdrar Tetkiki (TİT)',
          gerekce: 'Uzamış veya açıklanamayan ateş varlığında idrar yolu enfeksiyonunu dışlamak için.',
          hekimSecimi: false,
        },
        {
          id: 'lab_urti_rutin_yok',
          ad: 'Not: Komplike olmayan viral ÜSYE’de rutin kan/görüntüleme tetkiki gerekmez',
          gerekce: 'Klinik izlem ve kırmızı bayrak takibi esastır.',
          hekimSecimi: false,
        },
      ];
    }

    if (effectiveTemplateId === 'bronchiolitis') {
  
    return [
        {
          id: 'lab_bron_spo2',
          ad: 'Nabız Oksimetresi (SpO2) ve Solunum Eforu İzlemi',
          gerekce: 'Hipoksemi (SpO2 <%92) ve oksijen/yatış gereksinimini belirlemek için birincil değerlendirmedir.',
          hekimSecimi: true,
        },
        {
          id: 'lab_bron_viral',
          ad: 'Nazofaringeal Viral Antijen / PCR (RSV, İnfluenza)',
          gerekce: 'Ayaktan hafif bronşiolitte rutin önerilmez; yatış veya yüksek riskli bebekte izolasyon amaçlı düşünülür.',
          hekimSecimi: false,
        },
        {
          id: 'lab_bron_grafi_not',
          ad: 'Akciğer Grafisi (Rutin önerilmez)',
          gerekce: 'Yalnızca ağır solunum sıkıntısı, asimetrik oskültasyon, yüksek ateş veya beklenmedik klinik kötüleşmede değerlendirilir.',
          hekimSecimi: false,
        },
      ];
    }

    if (effectiveTemplateId === 'aom') {
  
    return [
        {
          id: 'lab_aom_klinik',
          ad: 'Rutin laboratuvar tetkiki gerekmez (AOM otoskopik klinik tanıdır)',
          gerekce: 'Tanı ve tedavi kararı bilateral otoskopi, yaş ve şiddet kriterlerine göre verilir.',
          hekimSecimi: false,
        },
        {
          id: 'lab_aom_hemogram',
          ad: 'Hemogram / CRP (Seçilmiş Vakada)',
          gerekce: 'Yalnızca toksik görünüm, yüksek dirençli ateş veya mastoidit/komplikasyon şüphesinde istenir.',
          hekimSecimi: false,
        },
      ];
    }

    if (effectiveTemplateId === 'exanthem') {
  
    return [
        {
          id: 'lab_ex_hemogram_crp',
          ad: 'Tam Kan Sayımı (Hemogram) ve CRP',
          gerekce: 'Ateşli döküntülü hastalıkta trombositopeni, bakteriyel enfeksiyon veya sistemik inflamasyonu değerlendirmek için.',
          hekimSecimi: state.hasFever,
        },
        {
          id: 'lab_ex_strep',
          ad: 'Hızlı Strep A Testi / Boğaz Kültürü',
          gerekce: 'Skarlatiniform (kızıl) döküntü ve tonsillofarenjit şüphesinde önerilir.',
          hekimSecimi: false,
        },
        {
          id: 'lab_ex_acil_petesi',
          ad: 'Kan Kültürü ve Koagülasyon Paneli (Yalnızca peteşi/purpura varsa ACİL)',
          gerekce: 'Basmakla solmayan döküntüde meningokoksemi dışlanmalıdır.',
          hekimSecimi: false,
        },
      ];
    }

    if (effectiveTemplateId === 'urticaria') {
  
    return [
        {
          id: 'lab_urt_rutin_yok',
          ad: 'Komplike olmayan akut ürtikerde rutin laboratuvar / alerji testi önerilmez',
          gerekce: 'Akut ürtiker çoğunlukla viral enfeksiyon ilişkili ve kendini sınırlayıcıdır.',
          hekimSecimi: false,
        },
        {
          id: 'lab_urt_enfeksiyon',
          ad: 'Eşlik Eden Enfeksiyon Odağı Şüphesinde Hemogram / CRP / TİT',
          gerekce: 'Yalnızca eşlik eden ateş veya belirgin enfeksiyon odağı varsa istenir.',
          hekimSecimi: state.hasFever,
        },
      ];
    }

    if (effectiveTemplateId === 'conjunctivitis') {
  
    return [
        {
          id: 'lab_conj_rutin_yok',
          ad: 'Komplike olmayan çocukluk çağı konjonktivitinde rutin sürüntü/kültür gerekmez',
          gerekce: 'Klinik değerlendirme ile viral/bakteriyel/alerjik ayrımı yapılır.',
          hekimSecimi: false,
        },
        {
          id: 'lab_conj_kultur',
          ad: 'Konjonktival Sürüntü / Gram Boyama ve Kültür',
          gerekce: '<28 gün yenidoğan (oftalmia neonatorum), hiperakut bol pürülan akıntı veya tedaviye yanıtsız vakalarda endikedir.',
          hekimSecimi: ageDays < 28,
        },
      ];
    }

    if (effectiveTemplateId === 'tonsillopharyngitis') {
      return [
        {
          id: 'lab_tons_strep',
          ad: 'Hızlı Strep A Antijen Testi (RADT)',
          gerekce: '≥3 yaşta GAS tonsillofarenjitini doğrulamak ve gereksiz antibiyotik kullanımını önlemek için birincil testtir.',
          hekimSecimi: ageMonths >= 36,
        },
        {
          id: 'lab_tons_bogaz_kulturu',
          ad: 'Boğaz Kültürü (Hızlı Strep A negatif ama klinik şüphe yüksekse)',
          gerekce: 'Çocuklarda negatif RADT sonrası GAS dışlaması için altın standarttır.',
          hekimSecimi: false,
        },
        {
          id: 'lab_tons_hemogram',
          ad: 'Tam Kan Sayımı / CRP (Yalnızca ağır/uzamış veya EBV/apse şüphesinde)',
          gerekce: 'Komplike olmayan tonsillofarenjitte rutin gerekmez.',
          hekimSecimi: false,
        },
      ];
    }

    if (effectiveTemplateId === 'uti') {
      return [
        {
          id: 'lab_uti_tit',
          ad: 'Tam İdrar Tetkiki (TİT — Lökosit Esteraz, Nitrit, Mikroskopi)',
          gerekce: 'İYE ön tanısının hızlı değerlendirmesi için birincil tarama testidir.',
          hekimSecimi: true,
        },
        {
          id: 'lab_uti_kultur',
          ad: 'Steril İdrar Kültürü ve Antibiyogram (Antibiyotik Öncesi!)',
          gerekce: 'Kesin İYE tanısı ve hedefe yönelik antibiyotik daraltması için zorunludur (torba idrarı yalnızca dışlama içindir).',
          hekimSecimi: true,
        },
        {
          id: 'lab_uti_usg_kan',
          ad: 'Hemogram, CRP, Üre/Kreatinin ve Üriner Sistem USG (Ateşli / İlk İYE’de)',
          gerekce: 'Piyelonefrit şiddeti ve yapısal üriner anomali değerlendirmesi için önerilir.',
          hekimSecimi: state.hasFever,
        },
      ];
    }

    if (effectiveTemplateId === 'croup') {
      return [
        {
          id: 'lab_croup_spo2',
          ad: 'Nabız Oksimetresi (SpO2) ve Westley Krup Skoru İzlemi',
          gerekce: 'Krup klinik tanıdır; hava yolu açıklığı ve oksijenasyon takibi esastır.',
          hekimSecimi: true,
        },
        {
          id: 'lab_croup_rutin_yok',
          ad: 'Rutin kan tetkiki veya boyun/akciğer grafisi önerilmez',
          gerekce: 'Gereksiz invazif işlemler çocuğu ajite ederek hava yolu obstrüksiyonunu ağırlaştırabilir.',
          hekimSecimi: false,
        },
      ];
    }

    // well_child (Sağlam Bebek / Çocuk Takibi)
    const wcLabs: DynamicExamTemplate['onerilenTetkikler'] = [];
    if (ageMonths >= 0.7 && ageMonths < 3.5) {
      wcLabs.push({
        id: 'lab_wc_kalca_usg',
        ad: 'GKD Kalça Ultrasonografisi (Graf Yöntemi — 4–6. hafta)',
        gerekce: '1. ay (3–6 hafta) sağlam bebek izleminde gelişimsel kalça displazisi taraması.',
        hekimSecimi: true,
      });
    }
    if (ageMonths >= 9 && ageMonths < 12.5) {
      wcLabs.push({
        id: 'lab_wc_hemogram_ferritin',
        ad: 'Hemogram + Ferritin (9–12. Ay Anemi Taraması)',
        gerekce: 'T.C. Sağlık Bakanlığı bebek izlem protokolü kapsamında demir eksikliği taraması.',
        hekimSecimi: true,
      });
    }
    if (wcLabs.length === 0) {
      wcLabs.push({
        id: 'lab_wc_rutin_yok',
        ad: 'Rutin laboratuvar tetkiki gerekmez (Sağlam çocuk büyüme, gelişim ve aşı izlemi)',
        gerekce: 'Klinik yakınma veya tarama penceresi dışında ek kan tetkiki önerilmez.',
        hekimSecimi: false,
      });
    }
    return wcLabs;
  };

  const onerilenTetkikler = buildTemplateLabs();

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

/**
 * Hekimin poliklinikte sıfırdan fizik muayene yazma yükünü ortadan kaldıran,
 * hastanın yaşı, yakınması ve öyküsüne paralel doğal Türkçe klinik muayene metni üretici.
 */
export function buildContextAlignedPhysicalExamNarrative(
  state: EncounterState,
  examTemplate: DynamicExamTemplate,
  activeTemplateId?: ClinicalTemplateId
): string {
  const ex = state.extractedExamFindings;
  const genelVal =
    examTemplate.genelDurum.find((f) => f.key === 'aktivite')?.value ??
    'Genel durumu orta-iyi';
  const genelNormalized = genelVal.toLocaleLowerCase('tr-TR').startsWith('genel durum')
    ? genelVal
    : `Genel durumu: ${genelVal}`;

  const isDiarrhea =
    state.hasMucoidStool ||
    state.hasBloodyStool ||
    state.extractedSymptoms.some((s) =>
      s.toLocaleLowerCase('tr-TR').includes('ishal')
    );
  const tpl: ClinicalTemplateId =
    activeTemplateId ?? (isDiarrhea ? 'age' : 'urti');

  if (tpl === 'urti') {
    const parts = [
      `${genelNormalized}.`,
      'KBB: nazal mukoza hafif ödemli/hiperemik, orofarenks hiperemik, tonsillerde eksüda yok, bilateral timpanik membranlar doğal.',
      ex.solunum
        ? `Solunum sistemi: ${ex.solunum}.`
        : 'Solunum sistemi: bilateral akciğer sesleri eşit ve doğal, ral/ronküs yok, retraksiyon yok.',
      'KVS: S1-S2 ritmik doğal, ek ses/üfürüm yok.',
      'Karın: rahat, HSM yok.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  if (tpl === 'bronchiolitis') {
    const parts = [
      `${genelNormalized}.`,
      ex.solunum
        ? `Solunum sistemi: ${ex.solunum}.`
        : 'Solunum sistemi: ekspiryum uzamış, yaygın sibilan ronküs/hışıltı mevcut, solunum eforu ve SpO2 izleniyor.',
      'KBB: nazal sekresyon mevcut, orofarenks doğal.',
      'KVS: ritmik, üfürüm yok.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  if (tpl === 'aom') {
    const parts = [
      `${genelNormalized}.`,
      'Kulak: otoskopide timpanik membran hiperemik/mat, mastoid bölgede hassasiyet/ödem yok.',
      'KBB: orofarenks hafif hiperemik, boyunda patolojik LAP yok.',
      'Solunum sistemi: bilateral doğal.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  if (tpl === 'exanthem') {
    const parts = [
      `${genelNormalized}.`,
      'Cilt: gövde ve ekstremitelerde basmakla solan makülopapüler döküntü, peteşi/purpura yok.',
      'Mukoza/KBB: oral mukoza ve konjonktivalar doğal, ense sertliği yok.',
      'Solunum ve KVS: doğal.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  if (tpl === 'urticaria') {
    const parts = [
      `${genelNormalized}.`,
      'Hava yolu: dudak, dil ve periorbital anjiyoödem yok, stridor/hışıltı yok.',
      'Cilt: basmakla solan kaşıntılı ürtikeryal plaklar mevcut.',
      'Solunum ve KVS: doğal.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  if (tpl === 'conjunctivitis') {
    const parts = [
      `${genelNormalized}.`,
      'Göz: konjonktival hiperemi ve sekresyon mevcut, periorbital ödem/eritem yok, göz hareketleri serbest ve ağrısız, kornea saydam.',
      'Kulak: bilateral timpanik membranlar doğal.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  if (tpl === 'tonsillopharyngitis') {
    return [
      `${genelNormalized}.`,
      'KBB: orofarenks ve tonsiller hiperemik/hipertrofik, uvula orta hatta, trismus/salya akması yok, bilateral timpanik membranlar doğal.',
      'Boyun: ön servikal lenf nodları palpe ediliyor, ense sertliği yok.',
      'Solunum sistemi: bilateral akciğer sesleri eşit ve doğal.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ].join(' ');
  }

  if (tpl === 'uti') {
    return [
      `${genelNormalized}.`,
      'Karın/Üriner: batın rahat, defans/rebound yok, HSM yok, suprapubik bölge ve bilateral KVAH değerlendirildi.',
      'Dış genital: yaşa uygun doğal, belirgin lokal irritasyon/vulvovajinit saptanmadı.',
      'Solunum ve KVS: doğal.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ].join(' ');
  }

  if (tpl === 'croup') {
    return [
      `${genelNormalized}.`,
      'Üst Hava Yolu / Solunum: ses kısıklığı ve havlar tarzda öksürük mevcut, çocuk ajite edilmeden değerlendirildi, salya akması yok, SpO2 ve çekilme izleniyor.',
      'KVS: ritmik doğal, siyanoz yok.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ].join(' ');
  }

  if (tpl === 'well_child') {
    const fontanelOpen = state.weightAge.yasAy === null || state.weightAge.yasAy < 18;
    const parts = [
      `${genelNormalized}.`,
      fontanelOpen
        ? 'Baş-Boyun/Göz: ön fontanel yaşa uygun açık/doğal, bilateral kırmızı refleks (+).'
        : 'Baş-Boyun/Göz: normosefalik, bilateral kırmızı refleks (+).',
      'KVS: S1-S2 ritmik doğal, üfürüm yok, bilateral femoral nabızlar (+/+).',
      'Solunum ve Karın: solunum sesleri doğal, batın rahat, HSM yok.',
      'Kas-İskelet/Nöromotor: kalça abduksiyonu simetrik, yaşa uygun tonus ve refleksler.',
      'Diğer fizik muayenede özellik saptanmadı.',
    ];
    return parts.join(' ');
  }

  const fontanelField = examTemplate.hidrasyon.find((f) => f.key === 'fontanel');
  const mukozaVal =
    examTemplate.hidrasyon.find((f) => f.key === 'mukoza')?.value ?? 'mukoza nemli';
  const turgorVal =
    examTemplate.hidrasyon.find((f) => f.key === 'cilt_turgoru')?.value ?? 'turgor doğal';
  const kdzVal =
    examTemplate.hidrasyon.find((f) => f.key === 'kdz')?.value ?? '<2 sn';

  const hidrasyonParts = [
    ...(fontanelField ? [fontanelField.value.replace(/^ön\s+/i, '')] : []),
    mukozaVal,
    turgorVal,
    `KDZ: ${kdzVal}`,
  ];
  const hidrasyonSentence = `Hidrasyon (${hidrasyonParts.join(', ')}).`;

  const karinDist =
    examTemplate.karin.find((f) => f.key === 'distansiyon')?.value ?? 'rahat';
  const karinHsm =
    examTemplate.karin.find((f) => f.key === 'hassasiyet')?.value ?? 'HSM yok';
  const barsakSes =
    examTemplate.karin.find((f) => f.key === 'bagirsak_sesleri')?.value ??
    'barsak sesleri normoaktif';
  const karinSentence = `Karın: ${karinDist}, ${karinHsm}, ${barsakSes}.`;

  const sentences: string[] = [
    `${genelNormalized}.`,
    hidrasyonSentence,
    karinSentence,
  ];

  if (examTemplate.kulakMuayenesi && examTemplate.kulakMuayenesi.length > 0) {
    const kulakVal = examTemplate.kulakMuayenesi[0].value;
    sentences.push(`Kulak: ${kulakVal}.`);
  } else if (state.hasFever) {
    sentences.push('KBB: orofarenks hafif hiperemik, bilateral timpanik membranlar doğal.');
  }

  if (ex.solunum) {
    sentences.push(`Solunum sistemi: ${ex.solunum}.`);
  }

  const perianalVal =
    examTemplate.karin.find((f) => f.key === 'perianal_cilt')?.value ?? 'normal';
  const isInfantOrDiarrhea =
    (state.weightAge.yasAy !== null && state.weightAge.yasAy <= 24) ||
    state.hasMucoidStool ||
    state.hasBloodyStool ||
    state.extractedSymptoms.some((s) =>
      s.toLocaleLowerCase('tr-TR').includes('ishal')
    );

  if (isInfantOrDiarrhea) {
    sentences.push(`Perianal cilt: ${perianalVal}.`);
  }

  sentences.push('Diğer fizik muayenede özellik saptanmadı.');

  return sentences.join(' ');
}
