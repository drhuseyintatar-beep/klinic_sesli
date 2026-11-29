export type Gender = 'erkek' | 'kiz' | 'belirtilmedi';

export type WeightSourceBadge =
  | 'SESTEN'
  | 'FORMDAN'
  | 'TAHMİNİ (WHO P50)'
  | 'BELİRTİLMEDİ';

export type ModuleAKiloKaynagi = 'bildirilen' | 'tahmini_WHO_P50' | 'belirtilmedi';

export type InformationSourceTag = 'D' | 'F' | 'Ç' | 'GEÇMİŞ';

export interface VitalSigns {
  atesC?: number;
  kta?: number; // Kalp tepe atımı /dk
  ss?: number; // Solunum sayısı /dk
  taSistolik?: number;
  taDiyastolik?: number;
  spo2?: number;
  kdzSn?: number; // Kapiller dolum zamanı (sn)
}

export interface PastVisitRecord {
  id: string;
  tarih: string; // ISO YYYY-MM-DD
  yasAy: number;
  kiloKg?: number;
  boyCm?: number;
  basCevresiCm?: number;
  tanilar: { ad: string; icd10: string }[];
  ilaclar: {
    etkinMadde: string;
    antibiyotikMi: boolean;
    baslangicTarihi: string;
    gun?: number;
    yanEtki?: string;
  }[];
  alerjiler?: string[];
  asilar?: string[];
  tetkikOzeti?: string;
  belgeBaglantisi: string;
}

export interface PatientFormInput {
  hastaId?: string;
  adSoyad?: string;
  tcKimlikNo?: string;
  telefon?: string;
  eposta?: string;
  adres?: string;
  veliAdSoyad?: string;
  protokolNo?: string;
  cinsiyet?: Gender;
  dogumTarihi?: string;
  yasAy?: number;
  yasGun?: number;
  kiloKg?: number;
  boyCm?: number;
  basCevresiCm?: number;
  dogumAgirligiGram?: number;
  prematureMi?: boolean;
  gestasyonHaftasi?: number;
  kalcaUsgDurumu?: HipUsgStatusOption;
  maternalHbsAgStatus?: MaternalHbsAgStatus;
  anaSikayet?: string;
  sikayetSuresi?: string;
  oncekiIlaclar?: string[];
  alerjiler?: string[];
  ozgecmis?: string;
  soygecmis?: string;
  beslenmeTuru?: string;
  asiKayitlari?: string[];
  laboratuvarNotu?: string;
  vitalBulgular?: VitalSigns;
  gecmisMuayeneler?: PastVisitRecord[];
}

export interface TranscriptNormalization {
  original: string;
  normalized: string;
  reason: string;
}

export interface WeightAgeResolution {
  kiloKg: number | null;
  kiloKaynagi: WeightSourceBadge;
  moduleAKiloKaynagi: ModuleAKiloKaynagi;
  yasGun: number | null;
  yasAy: number | null;
  yasEtiketi: string;
  yasKaynagi: 'SESTEN' | 'FORMDAN' | 'BELİRTİLMEDİ';
  duzeltilmisYasAy?: number;
  prematureMi: boolean;
  cinsiyet: Gender;
  whoP50Detay?: string;
  sesKiloKg?: number | null;
  formKiloKg?: number | null;
  celiskiVar: boolean;
  celiskiMesaji?: string;
  hekimSecimiGerekli: boolean;
  kiloAnomalisiVar: boolean;
  kiloAnomaliMesaji?: string;
  tahminiKiloEngellendi: boolean;
  dozHesaplanabilir: boolean;
  engellemeNedeni?: string;
  hekimTeyitZorunlu: boolean;
  hekimTeyidiNoktalari: string[];
  hekimeSorular: string[];
}

export interface PreliminaryDiagnosis {
  id: string;
  ad: string;
  icd10: string;
  olasilik: 'yüksek' | 'orta' | 'düşük';
  destekleyen_bulgular: string[];
  celisen_veya_eksik_bulgular: string[];
  ayirici_tanida_dislanmasi_gerekenler: string[];
  klinik_not?: string;
  antibiyotik_aday_idleri?: string[];
  otc_aday_idleri?: string[];
  durum: 'bekliyor' | 'kabul' | 'ret';
  duzenlenmisAd?: string;
}

export interface RedFlagAlert {
  id: string;
  baslik: string;
  aciliyet: 'kritik' | 'yuksek' | 'orta';
  kategori: string;
  aciklama: string;
  oneri: string;
  kaynakKuralId: string;
}

export interface ModuleAOutput {
  hasta_ozeti: {
    yas: string;
    yas_ay: number | null;
    yas_gun: number | null;
    cinsiyet: string;
    kilo: string;
    kilo_kg: number | null;
    kilo_kaynagi: ModuleAKiloKaynagi;
    ana_sikayet: string;
    sure: string;
    iliskili_oyku: {
      ilaclar: string[];
      ozgecmis: string;
      laboratuvar: string;
    };
  };
  on_tanilar: PreliminaryDiagnosis[];
  kirmizi_bayraklar: RedFlagAlert[];
  hekime_sorulacak_sorular: string[];
  hekim_teyidi_gereken_noktalar: string[];
}

export interface DrugFormOption {
  form_id: string;
  ad: string; // örn. "Süspansiyon 200 mg / 5 mL"
  tip: 'suspansiyon' | 'surup' | 'damla' | 'tablet' | 'sase' | 'krem' | 'sprey' | 'flakon';
  konsantrasyon_mg_ml?: number; // örn. 200/5 = 40 mg/mL
  konsantrasyon_etiketi: string; // "200 mg/5 mL"
  olcek_adimi_ml: number; // 0.1 veya 0.5
  ambalaj_ml?: number;
  sabit_birim?: string;
}

export interface FormularyDrug {
  id: string;
  etkin_madde: string;
  ticari_ornekler: string[];
  endikasyonlar: string[];
  doz_baz: 'mg_kg_doz' | 'mg_kg_gun' | 'sabit_mg_gun';
  mg_kg_doz?: number | [number, number];
  mg_kg_gun?: number | [number, number];
  sabit_mg_gun?: number;
  gunluk_bolunme: number; // örn. 1, 2, 3, 4
  varsayilan_gun: number;
  min_tek_doz_mg?: number;
  maks_tek_doz_mg: number;
  maks_gunluk_doz_mg: number;
  yol: 'PO' | 'IM/IV' | 'Topikal' | 'İntranazal' | 'Oftalmik';
  formlar: DrugFormOption[];
  min_yas_gun: number;
  kontrendikasyonlar: string[];
  etkilesimler: string[];
  ilac_sinifi: string;
  antibiyotik_mi: boolean;
  yuksek_risk: boolean;
  engelli: boolean;
  engelli_gerekcesi?: string;
  kultur_notu_zorunlu?: boolean;
  kaynak_notu: string;
}

export interface OtcFormularyProduct {
  id: string;
  etkin_madde: string;
  kategori: string;
  ticari_urun_ornekleri: string[];
  formlar: DrugFormOption[];
  endikasyonlar: string[];
  min_yas_gun: number;
  min_yas_etiketi: string;
  doz_tipi:
    | 'mg_kg_doz'
    | 'yas_kademeli_mg'
    | 'sabit_ml'
    | 'sase_plani'
    | 'damla'
    | 'topikal'
    | 'bakim_onerisi';
  mg_kg_doz?: number | [number, number];
  yas_kademeli_doz?: {
    alti_ay_alti_mg_gun: number;
    alti_ay_ustu_mg_gun: number;
  };
  sabit_doz_ml?: number;
  sabit_doz_aciklama?: string;
  gunluk_siklik: number;
  maks_tek_doz_mg?: number;
  maks_gunluk_doz_mg?: number;
  sure_siniri_gun: number;
  dehidratasyonda_kontrendike?: boolean;
  kontrendikasyonlar: string[];
  etkilesimler: string[];
  hekime_basvur_esikleri: string[];
  ruhsat_satis_durumu: 'reçetesiz' | 'eczacı önerisi' | 'reçeteli' | 'Doğrulanmadı';
  engelli: boolean;
  engelli_gerekcesi?: string;
  destek_tedavi_kirmizi_bayrakta_not_olabilir?: boolean;
  aile_bilgilendirme: {
    ne_zaman_baslanir: string;
    kac_gun_kullanilir: string;
    doktora_donus_durumlari: string;
    olcu_kabi_uyarisi: string;
  };
  son_dogrulama_tarihi: string;
  kaynak: string;
}

export type DoseStatus =
  | 'UYGUN'
  | 'MAKS_DOZ_SINIRLANDI'
  | 'ARALIK_DISI_KILITLI'
  | 'ENGELLI'
  | 'YAS_ALTI_ENGELLI'
  | 'DOGRULANMADI_ENGELLI'
  | 'GERCEK_KILO_ZORUNLU'
  | 'EKSIK_YAS_KILO'
  | 'FORM_SECIMI_ZORUNLU';

export interface DoseCalculationResult {
  drugId: string;
  etkinMadde: string;
  secilenForm: DrugFormOption | null;
  status: DoseStatus;
  kilitli: boolean;
  mgPerDose: number | null;
  mlPerDose: number | null;
  dailyTotalMg: number | null;
  frequencyPerDay: number;
  durationDays: number;
  estimatedBottlesOrBoxes: number | null;
  recommendedMgKg: number | null;
  rangeMgKg?: [number, number];
  actualMgKgPostRounding?: number | null;
  maxDoseCapped: boolean;
  manualOverrideActive: boolean;
  engineSuggestedMgPerDose?: number | null;
  engineSuggestedMlPerDose?: number | null;
  kiloUsedKg: number | null;
  kiloSource: WeightSourceBadge;
  formulaSummaryLine: string; // örn. "6,4 kg × 10 mg/kg = 64 mg → 1,6 mL (200 mg/5 mL)"
  displayDoseLine: string; // örn. "Doz: 64 mg (1,6 mL) × 1/gün × 3 gün"
  familyPlainDoseLine: string; // Aile kartı için sade mL/ölçek satırı
  calculationSteps: string[];
  warnings: string[];
  redAlerts: string[];
  formularyVersion: string;
}

export interface PrescriptionDraftItem {
  kalemId: string;
  iliskiliOnTaniId?: string;
  drug: FormularyDrug;
  secilenFormId: string;
  dozSonucu: DoseCalculationResult;
  yol: string;
  antibiyotikHekimEvetOnayi: boolean;
  kulturAntibiyogramNotu?: string;
  cakismaUyarilari: string[];
  hekimOnayDurumu: 'bekliyor' | 'onaylandi' | 'reddedildi';
  elleDuzenlendiMi: boolean;
  elleDuzenlenenMg?: number;
}

export interface OtcDraftItem {
  kalemId: string;
  iliskiliOnTaniId?: string;
  product: OtcFormularyProduct;
  secilenFormId: string;
  dozSonucu: DoseCalculationResult;
  ornekUrunNotu: string;
  kaynakSorguRozeti?: string;
  cakismaUyarilari: string[];
  hekimOnayDurumu: 'bekliyor' | 'onaylandi' | 'reddedildi';
  elleDuzenlendiMi: boolean;
  elleDuzenlenenMg?: number;
  elleDuzenlenenDozSatiri?: string;
}

export interface BlockedDrugNotice {
  id: string;
  etkinMadde: string;
  kaynak: 'REÇETE_A' | 'REÇETE_B';
  sebepKodu: 'ENGELLI' | 'YAS_ALTI' | 'DOGRULANMADI' | 'KONTRENDIKE';
  gerekce: string;
}

export type ClinicalDocumentId =
  | 'anamnez'
  | 'fizik_muayene'
  | 'on_tani'
  | 'tetkik_istem'
  | 'recete'
  | 'aile_karti';

export interface SourcedStatement {
  id: string;
  section: string;
  text: string;
  source: InformationSourceTag; // D | F | Ç | GEÇMİŞ
  lockedByDoctor?: boolean;
}

export interface DocumentVersion {
  versionNumber: number;
  kind: 'ai_taslak' | 'hekim_duzenlemesi' | 'onayli_surum';
  content: string;
  markdown: string;
  createdAt: string;
  author: string;
}

export interface ClinicalDocumentCardData {
  id: ClinicalDocumentId;
  order: number;
  title: string;
  status: 'taslak' | 'onaylandi';
  isStreaming?: boolean;
  content: string; // düz metin / HBYS uyumlu
  markdown: string;
  statements: SourcedStatement[];
  lockedSections: Record<string, string>; // hekimin düzenlediği ve yeniden üretimde korunan satır/bölümler
  versions: DocumentVersion[];
  approvedAt?: string;
  approvedBy?: string;
}

export interface QuickGlanceSummary {
  onTanilar: string[];
  anamnezOzeti: string;
  muayeneBulgulari: string;
  ilacOnerileri: string[];
  tedaviOnerileri: string[];
  istenecekTetkikler: string[];
  teyitGerekenNoktalar: string[]; // 3-5 madde
}

export interface ExamTemplateSectionField {
  key: string;
  label: string;
  value: string; // ya dökümden gelen değer ya da "Belirtilmedi – Hekim doldurur"
  source: 'D' | 'F' | 'HEKIM_DOLDURUR';
  options?: string[];
  warningLevel?: 'normal' | 'uyari' | 'kritik';
  normalRangeLabel?: string;
}

export interface DynamicExamTemplate {
  yasGrubuEtiketi: string;
  vitalAraliklar: {
    parametre: string;
    normalAralik: string;
    hastaDegeri: string;
    durum: 'normal' | 'dusuk' | 'yuksek' | 'belirtilmedi';
  }[];
  genelDurum: ExamTemplateSectionField[];
  hidrasyon: ExamTemplateSectionField[];
  dehidratasyonSkoru: {
    olcek: 'WHO / CDS';
    deger: string; // "Hekim girer"
    yorum: string;
  };
  karin: ExamTemplateSectionField[];
  diski: ExamTemplateSectionField[];
  kulakMuayenesi?: ExamTemplateSectionField[]; // otit öyküsü varsa aktif
  beslenmeBuyume: ExamTemplateSectionField[];
  taniyaOzguKontrolListesi: { id: string; metin: string; isaretli: boolean }[];
  onerilenTetkikler: { id: string; ad: string; gerekce: string; hekimSecimi: boolean }[];
}

export interface EncounterTimings {
  encounterId: string;
  startedAtMs: number;
  transcriptReadyMs: number;
  firstOutputMs: number; // Öncelik 1 / Hızlı bakış
  fullPackageMs: number; // 9 belgenin tamamı
  approvedAtMs?: number;
  usedFastFallbackModel: boolean;
}

export interface EncounterState {
  encounterId: string;
  tarihIso: string;
  rawTranscript: string;
  normalizedTranscript: string;
  normalizations: TranscriptNormalization[];
  form: PatientFormInput;
  weightAge: WeightAgeResolution;
  extractedSymptoms: string[];
  extractedDuration: string;
  extractedPriorMeds: string[];
  extractedExamFindings: Record<string, string>;
  extractedLabFindings: string[];
  hasOtitisHistory: boolean;
  hasBloodyStool: boolean;
  hasMucoidStool: boolean;
  hasStoolLeukocytes: boolean;
  hasFever: boolean;
  hasDehydrationSigns: boolean;
  hasLethargy: boolean;
  hasBiliousVomiting: boolean;
  incrementalChunksProcessed: number;
}

export type ClinicalTemplateId =
  | 'urti'
  | 'age'
  | 'bronchiolitis'
  | 'aom'
  | 'exanthem'
  | 'urticaria'
  | 'conjunctivitis'
  | 'well_child'
  | 'tonsillopharyngitis'
  | 'uti'
  | 'croup';

export type TemplateFieldSourceTag = '[D]' | '[Ş]' | '[Ç]';

export interface ClinicalTemplateExamFieldDef {
  key: string;
  label: string;
  critical?: boolean;
  quickFillOptions: string[];
  speechMatchKeywords: string[];
}

export interface ClinicalTemplateRosFieldDef {
  key: string;
  label: string;
  quickFillOptions: string[];
}

export interface ClinicalTemplateDefinition {
  id: ClinicalTemplateId;
  title: string;
  icd10Suggestion: { code: string; name: string };
  triggerKeywords: string[];
  ageConstraintNote?: string;
  requiredROS: ClinicalTemplateRosFieldDef[];
  examFields: ClinicalTemplateExamFieldDef[];
  redFlagRules: Array<{
    id: string;
    condition: string;
    warningTr: string;
  }>;
  prescriptionAProtocol: {
    candidateDrugIds: string[];
    indicationCriteriaTr: string;
    requiresAntibioticGate?: boolean;
  };
  prescriptionBProtocol: {
    candidateOtcIds: string[];
    supportiveNotesTr: string[];
  };
  parentCareNotes: string[];
  followUpPlanTr: string;
}

export interface MergedTemplateField {
  key: string;
  label: string;
  value: string;
  tag: TemplateFieldSourceTag; // [D] dikteden, [Ş] şablon boş alan ("Belirtilmedi – Hekim doldurur"), [Ç] çıkarım/skor
  isUnfilled: boolean;
  critical: boolean;
  quickFillOptions: string[];
}

export interface TemplateClinicalScore {
  name: string;
  valueText: string;
  tag: '[Ç]';
  details: string;
}

export type HipUsgStatusOption =
  | 'girilmedi'
  | 'USG İstendi (4-6. hafta)'
  | 'Graf Tip Ia/Ib (Normal)'
  | 'Graf Tip IIa (Kontrol USG)'
  | 'Patolojik / Ortopedi Sevki';

export type WellChildMilestoneDomain =
  | 'Sosyal/Duygusal'
  | 'Dil/İletişim'
  | 'Bilişsel'
  | 'Hareket/Fiziksel';

export type WellChildMilestoneStatus = 'yapiyor' | 'yapmiyor' | 'sorgulanmadi';

export interface WellChildMilestoneItem {
  id: string;
  domain: WellChildMilestoneDomain;
  text: string;
  targetMonth: number;
  status: WellChildMilestoneStatus;
  badgeText: string; // "[D] YAPIYOR" | "[D] YAPMIYOR" | "[Ş] Sorgulanmadı – Hekim işaretler"
}

export interface WellChildScreeningItem {
  id: string;
  title: string;
  category: 'kalca_gkd' | 'isitme' | 'kirmizi_refle' | 'otizm_mchat' | 'anemi_hemogram' | 'genel';
  statusBadge: string;
  highRiskWarning?: string;
}

export interface WellChildRoutineVaccineItem {
  id: string;
  name: string;
  doseLabel: string;
  targetMonth: number;
  status: 'bu_ay_yapilacak' | 'eksik_kontrol' | 'yapilmis' | 'yaklasan';
  noteTr: string;
}

export interface WellChildSpecialVaccineItem {
  id: string;
  name: string;
  doseLabel: string;
  windowLabel: string;
  status: 'onerilir' | 'yas_siniri_engelli' | 'yapilmis';
  lockWarningTr?: string;
  scheduleNoteTr: string;
  protectionSummaryTr: string;
}

export type MaternalHbsAgStatus = 'pozitif' | 'negatif' | 'bilinmiyor';

export interface WellChildConfirmationPoint {
  severity: 'kirmizi' | 'normal';
  text: string;
}

export interface VaccineScheduleSourceInfo {
  kaynak: string;
  kaynakSurumYili: number;
  sonDogrulama: string;
  surum: string;
}

export interface WellChildProphylaxisPlan {
  vitaminD: {
    active: boolean;
    usable: boolean;
    iuText: string;
    dropEquivalentText: string;
    tag: '[Ç]';
    otcDraftItem: OtcDraftItem | null;
    note: string | null;
    summaryLine: string;
  };
  iron: {
    eligibleNow: boolean;
    isPretermOrLbwProtocol: boolean;
    category: 'term_no_anemia' | 'preterm_or_lbw' | 'anemia_treatment';
    selectedMode: string | null;
    mgKgPerDayTarget: number | null;
    dailyElementalMg: number | null;
    mlPerDose: number | null;
    dropEquivalentText: string;
    tag: '[Ç]';
    rxDraftItem: PrescriptionDraftItem | null;
    warningOrStartNote: string | null;
    hemogramFerritinReminder: string | null;
    summaryLine: string;
  };
}

export interface WellChildProtocolResult {
  chronologicalAgeMonths: number;
  chronologicalAgeDays: number;
  correctedAgeMonths: number | null;
  milestoneAgeMonthsUsed: number;
  vaccineAgeMonthsUsed: number;
  isPremature: boolean;
  gestationalWeeks?: number;
  milestones: WellChildMilestoneItem[];
  milestoneRedFlagWarning: string | null;
  prophylaxis: WellChildProphylaxisPlan;
  prophylaxisDataStatus: {
    verified: boolean;
    usable: boolean;
    testOnly: boolean;
    message: string | null;
    sourceLabel: string;
  };
  maternalHbsAgStatus: MaternalHbsAgStatus;
  teyitGerekenNoktalar: WellChildConfirmationPoint[];
  vaccineSourceInfo: VaccineScheduleSourceInfo;
  routineWindowMonth: number;
  routineWindowNoteTr: string;
  dueRoutineVaccines: WellChildRoutineVaccineItem[];
  catchUpCheckVaccines: WellChildRoutineVaccineItem[];
  specialVaccinesCEHAD: WellChildSpecialVaccineItem[];
  vaccineReactionFamilyNote: string;
  requiredScreenings: WellChildScreeningItem[];
  highRiskGKD: boolean;
  gkdHighRiskWarning: string | null;
  hipUsgStatus: HipUsgStatusOption;
  carryOverReminders: string[];
  familyHipHealthPdfNote: string | null;
  familySpecialVaccinesPdfNotes: string[];
}

export interface TemplateMergeResult {
  primaryTemplateId: ClinicalTemplateId;
  primaryTemplate: ClinicalTemplateDefinition;
  secondaryTemplateId: ClinicalTemplateId | null;
  secondaryTemplate: ClinicalTemplateDefinition | null;
  manualOverrideActive: boolean;
  scores: Record<ClinicalTemplateId, number>;
  mergedRosFields: MergedTemplateField[];
  mergedExamFields: MergedTemplateField[];
  clinicalScore: TemplateClinicalScore;
  templateRedFlags: string[];
  wellChildExtras?: {
    dVitaminiPlan: string;
    demirProfilaksiPlan: string;
    asiOzeti: string;
    gelisimBasamaklari: string[];
    whoPersentilOzeti: string;
  };
  wellChildProtocol?: WellChildProtocolResult;
}

export interface ClinicalPackageResult {
  state: EncounterState;
  quickGlance: QuickGlanceSummary;
  moduleA: ModuleAOutput;
  examTemplate: DynamicExamTemplate;
  templateMerge?: TemplateMergeResult;
  receteA: PrescriptionDraftItem[];
  receteB: OtcDraftItem[];
  destekTedaviler: string[];
  engelliIlaclar: BlockedDrugNotice[];
  otcKirmiziBayrakUyarisi: string | null;
  documents: Record<ClinicalDocumentId, ClinicalDocumentCardData>;
  consistencyWarnings: string[];
  kiloTeyitEdildi: boolean;
  receteKilitliMi: boolean;
  receteKilitNedenleri: string[];
  timings: EncounterTimings;
}
