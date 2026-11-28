import { PatientFormInput } from '../shared/types';

export interface SampleCasePreset {
  id: string;
  label: string;
  transcript: string;
  form: PatientFormInput;
}

export const SAMPLE_CASES: SampleCasePreset[] = [
  {
    id: 'case_5m_ishal_seftriakson',
    label: 'Örnek Vaka 1: 5 aylık, 6,4 kg, mukuslu ishal, otit için seftriakson, gaitada bol lökosit',
    transcript:
      '5 aylık erkek bebek, tartısı 6 kg 400 g. 3 gündür mukuslu ishal şikayetiyle getirildi. Akut otit nedeniyle dış merkezde 3 gündür seftreakson iğne kullanıyor. Bakılan gaita mikroskopisinde bol lökosit görülmüş.',
    form: {
      hastaId: 'HST-2026-005',
      adSoyad: 'Bebek Demir',
      tcKimlikNo: '12345678901',
      telefon: '0532 111 22 33',
      cinsiyet: 'erkek',
      asiKayitlari: [
        'hepb_1',
        'hepb_2',
        'bcg_1',
        'dabt_ipa_hib_1',
        'kpa_1',
      ],
      gecmisMuayeneler: [
        {
          id: 'VIS-1',
          tarih: '2026-09-15',
          yasAy: 3,
          kiloKg: 6.4,
          boyCm: 61.5,
          tanilar: [{ ad: 'Sağlam Çocuk İzlemi', icd10: 'Z00.1' }],
          ilaclar: [],
          belgeBaglantisi: '#belge-vis-1',
        },
        {
          id: 'VIS-2',
          tarih: '2026-10-20',
          yasAy: 4,
          kiloKg: 6.7,
          boyCm: 63.8,
          tanilar: [{ ad: 'Akut Otitis Media', icd10: 'H66.9' }],
          ilaclar: [
            {
              etkinMadde: 'Amoksisilin-Klavulanat',
              antibiyotikMi: true,
              baslangicTarihi: '2026-10-20',
              gun: 7,
            },
          ],
          belgeBaglantisi: '#belge-vis-2',
        },
        {
          id: 'VIS-3',
          tarih: '2026-11-25',
          yasAy: 5,
          kiloKg: 6.5,
          tanilar: [{ ad: 'Akut Otitis Media', icd10: 'H66.9' }],
          ilaclar: [
            {
              etkinMadde: 'Seftriakson',
              antibiyotikMi: true,
              baslangicTarihi: '2026-11-25',
              gun: 3,
            },
          ],
          belgeBaglantisi: '#belge-vis-3',
        },
      ],
    },
  },
  {
    id: 'case_kilosuz_who_p50',
    label: 'Örnek Vaka 2: Kilo belirtilmemiş 5 aylık bebek (WHO P50 tahmini kilo testi)',
    transcript:
      '5 aylık kız bebek, 2 gündür sulu ishal yakınması var. Ateşi yok, genel durumu iyi.',
    form: {
      hastaId: 'HST-2026-009',
      cinsiyet: 'kiz',
    },
  },
];
