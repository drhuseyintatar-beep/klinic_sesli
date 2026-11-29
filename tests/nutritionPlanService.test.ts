import { describe, expect, it } from 'vitest';
import { generateClinicalPackageParallel } from '../services/clinicalPackageOrchestrator';
import { buildPediatricNutritionPlan } from '../services/nutritionPlanService';
import { exportOtcFamilyCardPdfHtml } from '../shared/exportService';

describe('Yaşa ve Tanıya Uygun Pediatrik Beslenme / Diyet Planı (nutritionPlanService.ts)', () => {
  it('6 aylık sağlam bebekte ek gıdaya başlangıç öğün önerileri, 3 gün kuralı ve <1 yaş bal/tuz/inek sütü yasağını üretir', async () => {
    const plan = buildPediatricNutritionPlan({
      ageMonths: 6,
      templateId: 'well_child',
    });

    expect(plan.ageBandLabel).toContain('6–7 Ay');
    expect(plan.formattedPlainText).toContain('Öğle (Sebze Tadımı)');
    expect(plan.formattedPlainText).toContain('İkindi (Yoğurt / Meyve)');
    expect(plan.formattedPlainText).toContain('3 Gün Kuralı');
    expect(plan.formattedPlainText).toContain('bal (botulizm riski)');

    const pkg = await generateClinicalPackageParallel({
      transcript: '6 aylık sağlam bebek kontrolü, 7,8 kg, anne sütü alıyor.',
    });
    expect(pkg.documents.aile_karti.content).toContain(
      'Yaşa ve Tanıya Uygun Beslenme / Diyet Listesi'
    );
    expect(pkg.documents.aile_karti.content).toContain('Öğle (Sebze Tadımı)');

    const approved = {
      ...pkg,
      documents: {
        ...pkg.documents,
        aile_karti: { ...pkg.documents.aile_karti, status: 'onaylandi' as const },
      },
      receteB: pkg.receteB.map((o) => ({ ...o, hekimOnayDurumu: 'onaylandi' as const })),
    };
    const pdf = exportOtcFamilyCardPdfHtml(approved);
    expect(pdf.ok).toBe(true);
    expect(pdf.html).toContain('6–7 Ay');
    expect(pdf.html).toContain('Öğle (Sebze Tadımı)');
  });

  it('<6 ay sağlam bebekte yalnızca anne sütü önerir ve su/ek gıda yasağını belirtir', () => {
    const plan = buildPediatricNutritionPlan({
      ageMonths: 3,
      templateId: 'well_child',
    });
    expect(plan.formattedPlainText).toContain('Yalnızca anne sütü');
    expect(plan.formattedPlainText).toContain('İlk 6 ay su, bitki çayı');
  });

  it('ishal (AGE) tanısında ≥6 ay çocukta pirinç lapası/yoğurt/patates/muz/ORS diyet listesi ve şekerli içecek yasağı üretir', async () => {
    const plan = buildPediatricNutritionPlan({
      ageMonths: 24,
      templateId: 'age',
      hasDiarrhea: true,
    });
    expect(plan.title).toContain('İshal');
    expect(plan.formattedPlainText).toContain('Pirinç lapası');
    expect(plan.formattedPlainText).toContain('haşlanmış patates');
    expect(plan.formattedPlainText).toContain('yoğurt');
    expect(plan.formattedPlainText).toContain('ORS');
    expect(plan.formattedPlainText).toContain('şekerli içecekler');

    const pkg = await generateClinicalPackageParallel({
      transcript: '2 yaşında, 12 kg, 2 gündür sulu ishal, kan yok, ateşi yok.',
    });
    expect(pkg.documents.aile_karti.content).toContain('İshal Diyet Listesi');
    expect(pkg.documents.aile_karti.content).toContain('Pirinç lapası');
  });

  it('<6 ay bebekte ishal (AGE) tanısında katı ishal diyeti önermez; sık anne sütü ve ORS önerir', () => {
    const plan = buildPediatricNutritionPlan({
      ageMonths: 4,
      templateId: 'age',
      hasDiarrhea: true,
    });
    expect(plan.formattedPlainText).toContain('Anne sütüne KESİNLİKLE ara vermeyiniz');
    expect(plan.formattedPlainText).toContain('6 aydan küçük bebeğe ishal nedeniyle ek gıda');
  });
});
