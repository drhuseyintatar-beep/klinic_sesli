import { ClinicalTemplateId } from '../shared/types';

export interface PediatricNutritionPlan {
  title: string;
  ageBandLabel: string;
  diagnosisContext: string;
  mealSuggestions: string[];
  avoidList: string[];
  practicalNotes: string[];
  formattedPlainText: string;
}

function buildHealthyAgeNutrition(ageMonths: number): {
  ageBandLabel: string;
  mealSuggestions: string[];
  avoidList: string[];
  practicalNotes: string[];
} {
  if (ageMonths < 6) {
    return {
      ageBandLabel: '0–5 Ay (İlk 6 Ay)',
      mealSuggestions: [
        'Yalnızca anne sütü: Bebeğiniz her istediğinde (günde yaklaşık 8–12 kez, gece dahil) emziriniz.',
        'Anne sütü yetersiz veya alınamıyorsa yalnızca hekiminizin önerdiği 1 numara bebek formülü ile besleyiniz.',
      ],
      avoidList: [
        'İlk 6 ay su, bitki çayı, meyve suyu, inek sütü, yoğurt ve ek gıda VERMEYİNİZ.',
        '1 yaş altında bal (bebek botulizmi riski nedeniyle) KESİNLİKLE YASAKTIR.',
      ],
      practicalNotes: [
        'Bebeğin günde en az 6 ıslak bez çıkarması ve düzenli tartı alması yeterli beslenmenin en iyi göstergesidir.',
      ],
    };
  }

  if (ageMonths < 8) {
    return {
      ageBandLabel: '6–7 Ay (Tamamlayıcı Ek Gıdaya Başlangıç)',
      mealSuggestions: [
        'Temel besin anne sütüdür (veya uygun formül); istek üzerine sık sık emzirmeye devam ediniz.',
        'Öğle (Sebze Tadımı): Mevsim sebzeleri (kabak, havuç, patates, brokoli) buharda pişirilip çatalla ezilmiş püre + 1 çay kaşığı soğuk sıkım zeytinyağı (başlangıçta 1–2 tatlı kaşığı, giderek 2–3 yemek kaşığı).',
        'İkindi (Yoğurt / Meyve): 2–3 yemek kaşığı ev yapımı taze yoğurt veya cam rendede elma/armut/muz/avokado püresi.',
        'Günde 1–2 küçük tamamlayıcı öğün yeterlidir; her öğün sonrasında kaynatılıp ılıtılmış temiz içme suyu teklif ediniz.',
      ],
      avoidList: [
        '1 yaş altında bal (botulizm riski), içme sütü olarak inek sütü, tuz, şeker, salça ve paketli gıdalar VERİLMEZ.',
        'Boğulma riski nedeniyle sert, yuvarlak ve iri taneli gıdalar (kuruyemiş, bütün üzüm, çiğ havuç) verilmez.',
      ],
      practicalNotes: [
        '3 Gün Kuralı: Her yeni besini tek tek ve sabah/öğle saatlerinde deneyip 2–3 gün alerji/döküntü yönünden gözlemleyiniz.',
        'Blender yerine çatalla ezerek pütürlü kıvama alışmasını destekleyiniz.',
      ],
    };
  }

  if (ageMonths < 12) {
    return {
      ageBandLabel: '8–11 Ay (Pütürlü ve Parmak Gıdalar Dönemi)',
      mealSuggestions: [
        'Anne sütü / devam formülü istek üzerine sürdürülür; günde 2–3 ana + 1 ara tamamlayıcı öğün verilir.',
        'Kahvaltı: İyi pişmiş yumurta sarısı (9. aydan sonra kademeli tam yumurta), tuzsuz lor/labne peyniri, avokado veya tam tahıllı ekmek içi.',
        'Öğle: Çift çekilmiş kuzu/dana kıymalı veya kırmızı mercimekli mevsim sebze yemeği (çatalla ezilmiş) + 1 çay kaşığı zeytinyağı.',
        'İkindi: Ev yapımı yoğurt + mevsim meyvesi püresi veya buharda yumuşatılmış parmak sebze/meyveler.',
        'Akşam (9–11 ay): Hafif sebze/tarhana/yoğurt çorbası veya muhallebi (şekersiz, anne sütü/su ile).',
      ],
      avoidList: [
        '1 yaş altında bal, inek sütü (içme sütü olarak), tuz, şeker, işlenmiş et (sosis/salam) ve boğulma riskli sert gıdalar VERİLMEZ.',
      ],
      practicalNotes: [
        'Bebeği mama sandalyesinde dik oturarak aile sofrasına dahil ediniz; ekran karşısında beslemeyiniz.',
      ],
    };
  }

  if (ageMonths < 24) {
    return {
      ageBandLabel: '1–2 Yaş (Aile Sofrasına Geçiş)',
      mealSuggestions: [
        'Günde 3 ana + 2 sağlıklı ara öğün düzenine geçiniz (anne sütüne 2 yaşa kadar devam edilebilir).',
        'Kahvaltı: Tam haşlanmış/omlet yumurta, az tuzlu peynir, avokado veya çekirdeksiz zeytin, tam tahıllı ekmek, domates/salatalık.',
        'Öğle & Akşam: Az tuzlu ev yemekleri — sebze yemeği + et/tavuk/balık (haftada 2 gün) veya baklagil + ev yoğurdu/ayran.',
        'Ara Öğünler (Kuşluk / İkindi): Taze mevsim meyvesi, kefir veya yoğurt + yulaf.',
      ],
      avoidList: [
        'İnek sütü/yoğurt/kefir toplamı günde 400–500 mL’yi aşmamalıdır (fazla süt demir eksikliğine yol açabilir).',
        'Şekerli içecekler, hazır meyve suları, abur cubur ve boğulma riskli bütün kuruyemiş/patlamış mısır/bütün üzüm VERİLMEZ.',
      ],
      practicalNotes: [
        'Çay ve kahve demir emilimini engellediği için çocuklara verilmemelidir; susadıkça temiz su içiriniz.',
      ],
    };
  }

  return {
    ageBandLabel: ageMonths < 72 ? '2–5 Yaş (Okul Öncesi Dönem)' : '≥6 Yaş (Okul Çağı)',
    mealSuggestions: [
      'Günde 3 ana + 2 dengeli ara öğün (her ana öğünde sebze/meyve, kaliteli protein ve tam tahıl dengesi).',
      'Kahvaltı (Günün en önemli öğünü): Yumurta, peynir, tam tahıllı ekmek, mevsim yeşillikleri/domates ve süt veya su.',
      'Öğle & Akşam: Mevsim sebzeleri, haftada 2 gün balık, 2–3 gün kırmızı/beyaz et veya kurubaklagil + yoğurt/ayran/kefir.',
      'Ara Öğünler: Taze mevsim meyvesi, ev yapımı yoğurt/kefir veya yaşa uygun çekilmiş/küçük porsiyon çiğ kuruyemiş.',
    ],
    avoidList: [
      'Gazlı ve şekerli içecekler, paketli şekerleme/cips, işlenmiş et ürünleri ve aşırı tuzlu hazır gıdalar sınırlandırılmalıdır.',
    ],
    practicalNotes: [
      'Gün boyu düzenli su tüketimini teşvik ediniz; öğün saatlerini düzenli tutunuz ve ekran başında yemek yedirmeyiniz.',
    ],
  };
}

/**
 * Çocuğun yaşı (ay) ve aktif klinik tanısına/şablonuna göre Aile Kartı için
 * deterministik pediatrik beslenme ve diyet planı üretir.
 */
export function buildPediatricNutritionPlan(params: {
  ageMonths: number | null;
  templateId: ClinicalTemplateId;
  hasFever?: boolean;
  hasDiarrhea?: boolean;
}): PediatricNutritionPlan {
  const age = params.ageMonths ?? 12;
  const isDiarrhea = params.templateId === 'age' || Boolean(params.hasDiarrhea);

  // 1) İSHAL / AKUT GASTROENTERİT DİYETİ
  if (isDiarrhea) {
    if (age < 6) {
      const mealSuggestions = [
        'Anne sütüne KESİNLİKLE ara vermeyiniz; sıvı kaybını karşılamak için normalden daha sık emziriniz.',
        'Formül mama alıyorsa mamayı sulandırmadan, her zamanki ölçüsünde ve daha sık küçük öğünlerle veriniz.',
        'Her sulu dışkılamadan sonra hekiminizin önerdiği miktarda hipoosmolar ORS (ağızdan sıvı tedavisi) solüsyonunu kaşıkla/küçük yudumlarla içiriniz.',
      ];
      const avoidList = [
        '6 aydan küçük bebeğe ishal nedeniyle ek gıda, pirinç suyu, meyve suyu, bitki çayı veya inek sütü VERMEYİNİZ.',
        'Doktor önerisi olmadan ishal durdurucu ilaç kesinlikle kullanmayınız.',
      ];
      const practicalNotes = [
        'İshal düzeldikten sonra kilo kaybını telafi etmek için 1–2 hafta boyunca sık emzirmeye devam ediniz.',
      ];
      return {
        title: 'İshal (Akut Gastroenterit) Beslenme Planı — <6 Ay Bebek',
        ageBandLabel: '<6 Ay Süt Çocuğu',
        diagnosisContext: 'Akut Gastroenterit / İshal',
        mealSuggestions,
        avoidList,
        practicalNotes,
        formattedPlainText: formatPlanText(
          'İshal Beslenme Planı (<6 Ay)',
          mealSuggestions,
          avoidList,
          practicalNotes
        ),
      };
    }

    const mealSuggestions = [
      'Çocuğu aç bırakmayınız; anne sütüne (alıyorsa) ve yaşa uygun beslenmeye sık, küçük porsiyonlarla devam ediniz.',
      'Önerilen İshal Diyeti Besinleri: Pirinç lapası, yayla/pirinç çorbası, haşlanmış patates, muz, kabuğu soyulmuş elma veya şeftali, ev yapımı yoğurt/ayran, yağsız haşlama/ızgara tavuk veya köfte, tost/tam buğday ekmeği.',
      'Sıvı Desteği: Her sulu dışkı sonrası hekiminizin önerdiği miktarda ORS çözeltisi ve gün boyu sık sık temiz su/ayran veriniz.',
    ];
    const avoidList = [
      'Hazır/taze sıkılmış meyve suları, gazlı ve şekerli içecekler, çikolata, pasta ve şekerli gıdalar (ozmotik ishali artırır).',
      'Yağlı kızartmalar, acılı/baharatlı yiyecekler, çiğ lifli sebzeler ve salatalar.',
      ...(age < 12
        ? ['1 yaş altında bal (botulizm riski) ve içme sütü olarak inek sütü VERİLMEZ.']
        : []),
    ];
    const practicalNotes = [
      'İştahsızlık varsa tek seferde büyük porsiyon yerine 2–3 saatte bir az az besleyiniz; kusma varsa 15–20 dk bekleyip kaşık kaşık sıvı veriniz.',
    ];
    return {
      title: 'İshal (Akut Gastroenterit) Diyet Listesi',
      ageBandLabel: age < 12 ? '6–11 Ay' : '≥12 Ay',
      diagnosisContext: 'Akut Gastroenterit / İshal',
      mealSuggestions,
      avoidList,
      practicalNotes,
      formattedPlainText: formatPlanText(
        `İshal Diyet Listesi (${age < 12 ? '6–11 Ay' : '≥12 Ay'})`,
        mealSuggestions,
        avoidList,
        practicalNotes
      ),
    };
  }

  // 2) SAĞLIKLI BEBEK / ÇOCUK TAKİBİ (well_child) veya KONJONKTİVİT
  if (params.templateId === 'well_child' || params.templateId === 'conjunctivitis') {
    const healthy = buildHealthyAgeNutrition(age);
    const title = `Yaşa Uygun Sağlıklı Beslenme ve Öğün Önerileri (${healthy.ageBandLabel})`;
    return {
      title,
      ageBandLabel: healthy.ageBandLabel,
      diagnosisContext:
        params.templateId === 'well_child'
          ? 'Sağlam Bebek / Çocuk İzlemi'
          : 'Akut Konjonktivit (Olağan Sağlıklı Beslenme)',
      mealSuggestions: healthy.mealSuggestions,
      avoidList: healthy.avoidList,
      practicalNotes: healthy.practicalNotes,
      formattedPlainText: formatPlanText(
        title,
        healthy.mealSuggestions,
        healthy.avoidList,
        healthy.practicalNotes
      ),
    };
  }

  // 3) ÜSYE / BRONŞİOLİT / OTİT / TONSİLLOFARENJİT / KRUP (Solunum yolu ve boğaz enfeksiyonu beslenmesi)
  if (
    params.templateId === 'urti' ||
    params.templateId === 'bronchiolitis' ||
    params.templateId === 'aom' ||
    params.templateId === 'tonsillopharyngitis' ||
    params.templateId === 'croup'
  ) {
    const mealSuggestions =
      age < 6
        ? [
            'Yalnızca anne sütüne (veya uygun bebek formülüne) devam ediniz; burun tıkanıklığı nedeniyle yorulabileceği için daha sık ve kısa aralıklarla emziriniz.',
            'Her beslenme öncesi burun deliklerini izotonik serum fizyolojik ile temizleyiniz.',
          ]
        : [
            'Artırılmış Sıvı Desteği: Sık sık su, ayran, ılık ev çorbaları (tavuk suyu, mercimek, tarhana) ve anne sütü (alıyorsa) veriniz.',
            'Yumuşak ve Kolay Yutulur Öğünler: Boğaz/kulak ağrısında ılık çorba, yoğurt, meyve püresi, yumuşak sebze/köfte gibi besinleri az az ve sık öğünlerle sununuz.',
            ...(age >= 12
              ? ['Gece öksürüğü varsa yatmadan önce hekim onaylı yarım–1 tatlı kaşığı pastörize bal boğazı yatıştırmaya yardımcı olabilir.']
              : []),
          ];
    const avoidList = [
      'Çok sıcak, aşırı baharatlı, asitli veya sert/kıtır gıdalar boğazı tahriş edebilir.',
      'Şekerli/gazlı içeceklerden ve zorla yemek yedirmekten kaçınınız.',
      ...(age < 12 ? ['1 yaş altında bal KESİNLİKLE YASAKTIR (botulizm riski).'] : []),
    ];
    const practicalNotes = [
      'Hastalık süresince geçici iştahsızlık normaldir; katı gıdadan çok yeterli sıvı alımı ve düzenli idrar çıkışı önceliklidir.',
    ];
    return {
      title: 'Solunum Yolu Enfeksiyonu / Ateşli Dönem Beslenme Önerileri',
      ageBandLabel: age < 6 ? '<6 Ay' : age < 12 ? '6–11 Ay' : '≥12 Ay',
      diagnosisContext: 'ÜSYE / Bronşiolit / AOM',
      mealSuggestions,
      avoidList,
      practicalNotes,
      formattedPlainText: formatPlanText(
        'Solunum Yolu Enfeksiyonu / Ateşli Dönem Beslenme Önerileri',
        mealSuggestions,
        avoidList,
        practicalNotes
      ),
    };
  }

  // 4) İDRAR YOLU ENFEKSİYONU (İYE)
  if (params.templateId === 'uti') {
    const mealSuggestions =
      age < 6
        ? [
            'Yalnızca anne sütü (veya hekim önerili bebek formülü) ile sık besleyerek yeterli idrar çıkışını destekleyiniz.',
          ]
        : [
            'Bol Su ve Sıvı Desteği: Gün boyu düzenli su, ayran ve sulu ev çorbaları ile idrar akışını artırınız.',
            'Lifli ve Dengeli Beslenme: Kabızlık İYE tekrarını artırdığı için sebze, meyve (armut, erik, kayısı), tam tahıllar ve ev yoğurdu/kefir ağırlıklı besleyiniz.',
          ];
    const avoidList = [
      'Gazlı içecekler, kafeinli/çaylı içecekler, aşırı şekerli ve paketli gıdalar (mesane irritasyonunu ve kabızlığı artırır).',
      ...(age < 12 ? ['1 yaş altında bal ve içme sütü olarak inek sütü VERİLMEZ.'] : []),
    ];
    const practicalNotes = [
      'Çocuğun idrarını bekletmeden 2–3 saatte bir tuvalete gitmesini ve kabızlık varsa düzenli lif/su alımını sağlayınız.',
    ];
    return {
      title: 'İdrar Yolu Enfeksiyonu (İYE) Sıvı ve Beslenme Önerileri',
      ageBandLabel: age < 6 ? '<6 Ay' : age < 12 ? '6–11 Ay' : '≥12 Ay',
      diagnosisContext: 'İdrar Yolu Enfeksiyonu (İYE)',
      mealSuggestions,
      avoidList,
      practicalNotes,
      formattedPlainText: formatPlanText(
        'İdrar Yolu Enfeksiyonu (İYE) Sıvı ve Beslenme Önerileri',
        mealSuggestions,
        avoidList,
        practicalNotes
      ),
    };
  }

  // 5) ÜRTİKER / DÖKÜNTÜLÜ HASTALIK
  const mealSuggestions =
    age < 6
      ? [
          'Yalnızca anne sütü (veya hekim önerili mevcut formül) ile beslenmeye devam ediniz; yeni bir ek gıda/ürün denemeyiniz.',
        ]
      : [
          'Ev yapımı, taze, katkısız ve sade besinlerle (çorba, yoğurt, sebze, pirinç, haşlama et/tavuk, meyve) besleyiniz.',
          'Bol su tüketimini destekleyiniz; ağız içi hassasiyet/yara varsa ılık ve yumuşak gıdalar tercih ediniz.',
        ];
  const avoidList = [
    'Son 24–48 saatte ilk kez denenen şüpheli bir besin varsa hekim kontrolüne kadar geçici olarak vermeyiniz.',
    'Boyalı, koruyuculu, paketli abur cuburlar, hazır soslar ve aşırı baharatlı gıdalardan uzak durunuz.',
    ...(age < 12 ? ['1 yaş altında bal ve içme sütü olarak inek sütü VERİLMEZ.'] : []),
  ];
  const practicalNotes = [
    'Döküntü/ürtiker ataklarının zamanını ve öncesinde tüketilen yeni gıdaları kısa bir besin günlüğüne not ediniz.',
  ];
  return {
    title: 'Ürtiker / Döküntülü Hastalık Dönemi Beslenme Önerileri',
    ageBandLabel: age < 6 ? '<6 Ay' : age < 12 ? '6–11 Ay' : '≥12 Ay',
    diagnosisContext: 'Akut Ürtiker / Döküntülü Hastalık',
    mealSuggestions,
    avoidList,
    practicalNotes,
    formattedPlainText: formatPlanText(
      'Ürtiker / Döküntülü Hastalık Beslenme Önerileri',
      mealSuggestions,
      avoidList,
      practicalNotes
    ),
  };
}

function formatPlanText(
  header: string,
  meals: string[],
  avoid: string[],
  notes: string[]
): string {
  return [
    header,
    'Önerilen Öğün / Beslenme:',
    ...meals.map((m) => `• ${m}`),
    'Kaçınılması Gerekenler:',
    ...avoid.map((a) => `• ${a}`),
    ...(notes.length > 0 ? ['Pratik Notlar:', ...notes.map((n) => `• ${n}`)] : []),
  ].join('\n');
}
