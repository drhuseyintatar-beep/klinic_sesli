import headForAgeJson from '../data/who_growth/head_circumference_for_age.json';
import lengthForAgeJson from '../data/who_growth/length_for_age.json';
import weightForAgeJson from '../data/who_growth/weight_for_age.json';
import weightForLengthJson from '../data/who_growth/weight_for_length.json';
import { Gender, PastVisitRecord } from '../shared/types';
import { formatTrNumber } from '../utils/doseEngine';

interface PercentileRow {
  p3: number;
  p15: number;
  p50: number;
  p85: number;
  p97: number;
}

export interface GrowthPoint {
  yasAy: number;
  deger: number;
  kanalIndeksi: number; // 0: <P3, 1: P3-15, 2: P15-50, 3: P50-85, 4: P85-97, 5: >P97
  persentilEtiketi: string;
  mevcutMu: boolean;
}

export interface GrowthEvaluationResult {
  effectiveAgeMonths: number;
  usedCorrectedAge: boolean;
  standartKaynagi: string;
  weightPercentileBand: string;
  lengthPercentileBand: string;
  headPercentileBand: string;
  weightForLengthBand: string;
  weightPoints: GrowthPoint[];
  warnings: string[]; // "hekim değerlendirmesi" dilinde, kesin tanı koymaz
  svgChart: string;
}

function interpolateAgeRow(
  table: Array<{ ay: number; erkek: PercentileRow; kiz: PercentileRow }>,
  ageMonths: number,
  gender: Gender
): PercentileRow {
  const clamped = Math.max(0, Math.min(60, ageMonths));
  const pickSex = (r: { erkek: PercentileRow; kiz: PercentileRow }): PercentileRow => {
    if (gender === 'erkek') return r.erkek;
    if (gender === 'kiz') return r.kiz;
    return {
      p3: (r.erkek.p3 + r.kiz.p3) / 2,
      p15: (r.erkek.p15 + r.kiz.p15) / 2,
      p50: (r.erkek.p50 + r.kiz.p50) / 2,
      p85: (r.erkek.p85 + r.kiz.p85) / 2,
      p97: (r.erkek.p97 + r.kiz.p97) / 2,
    };
  };

  let lower = table[0];
  let upper = table[table.length - 1];
  for (let i = 0; i < table.length; i++) {
    if (table[i].ay <= clamped) lower = table[i];
    if (table[i].ay >= clamped) {
      upper = table[i];
      break;
    }
  }

  if (lower.ay === upper.ay) return pickSex(lower);
  const ratio = (clamped - lower.ay) / (upper.ay - lower.ay);
  const l = pickSex(lower);
  const u = pickSex(upper);
  return {
    p3: l.p3 + (u.p3 - l.p3) * ratio,
    p15: l.p15 + (u.p15 - l.p15) * ratio,
    p50: l.p50 + (u.p50 - l.p50) * ratio,
    p85: l.p85 + (u.p85 - l.p85) * ratio,
    p97: l.p97 + (u.p97 - l.p97) * ratio,
  };
}

function classifyBand(value: number, row: PercentileRow): {
  index: number;
  label: string;
} {
  if (value < row.p3) return { index: 0, label: '<P3' };
  if (value < row.p15) return { index: 1, label: 'P3–P15' };
  if (value < row.p50) return { index: 2, label: 'P15–P50' };
  if (value < row.p85) return { index: 3, label: 'P50–P85' };
  if (value <= row.p97) return { index: 4, label: 'P85–P97' };
  return { index: 5, label: '>P97' };
}

/**
 * ÖZELLİK 5 – WHO BÜYÜME EĞRİSİ GRAFİĞİ VE PERSENTİL KANAL KAYBI ANALİZİ
 */
export function computeGrowthEvaluation(params: {
  gender: Gender;
  ageMonths: number;
  correctedAgeMonths?: number;
  useCorrectedAge?: boolean;
  currentWeightKg?: number;
  currentLengthCm?: number;
  currentHeadCm?: number;
  historyVisits?: PastVisitRecord[];
}): GrowthEvaluationResult {
  const usedCorrectedAge = Boolean(
    params.useCorrectedAge &&
      params.correctedAgeMonths !== undefined &&
      params.ageMonths <= 24
  );
  const effectiveAge = usedCorrectedAge
    ? params.correctedAgeMonths!
    : params.ageMonths;

  const warnings: string[] = [];

  // Kilo persentil noktaları (geçmiş + mevcut)
  const weightPoints: GrowthPoint[] = [];
  const sortedHistory = [...(params.historyVisits ?? [])].sort(
    (a, b) => a.yasAy - b.yasAy
  );

  for (const h of sortedHistory) {
    if (h.kiloKg !== undefined) {
      const refRow = interpolateAgeRow(
        weightForAgeJson.tablo,
        h.yasAy,
        params.gender
      );
      const band = classifyBand(h.kiloKg, refRow);
      weightPoints.push({
        yasAy: h.yasAy,
        deger: h.kiloKg,
        kanalIndeksi: band.index,
        persentilEtiketi: band.label,
        mevcutMu: false,
      });
    }
  }

  let weightPercentileBand = 'Belirtilmedi';
  if (params.currentWeightKg !== undefined) {
    const wRow = interpolateAgeRow(
      weightForAgeJson.tablo,
      effectiveAge,
      params.gender
    );
    const band = classifyBand(params.currentWeightKg, wRow);
    weightPercentileBand = band.label;
    weightPoints.push({
      yasAy: effectiveAge,
      deger: params.currentWeightKg,
      kanalIndeksi: band.index,
      persentilEtiketi: band.label,
      mevcutMu: true,
    });

    if (band.index === 0) {
      warnings.push(
        `Tartı (${formatTrNumber(
          params.currentWeightKg
        )} kg) WHO <P3 sınırının altında — beslenme ve büyüme açısından hekim değerlendirmesi önerilir.`
      );
    } else if (band.index === 5) {
      warnings.push(
        `Tartı (${formatTrNumber(
          params.currentWeightKg
        )} kg) WHO >P97 sınırının üzerinde — büyüme hızı açısından hekim değerlendirmesi önerilir.`
      );
    }
  }

  // Persentil kanalı kaybı (≥2 büyük persentil çizgisi düşüşü) kontrolü
  if (weightPoints.length >= 2) {
    const maxPriorChannel = Math.max(
      ...weightPoints.slice(0, -1).map((p) => p.kanalIndeksi)
    );
    const currentChannel = weightPoints[weightPoints.length - 1].kanalIndeksi;
    if (maxPriorChannel - currentChannel >= 2) {
      warnings.push(
        `Persentil kanalı kaybı saptandı (≥2 ana persentil çizgisi düşüşü: kanal ${maxPriorChannel} → ${currentChannel}) — büyüme duraksaması / dehidratasyon açısından hekim değerlendirmesi önerilir.`
      );
    }
  }

  let lengthPercentileBand = 'Belirtilmedi';
  if (params.currentLengthCm !== undefined) {
    const lRow = interpolateAgeRow(
      lengthForAgeJson.tablo,
      effectiveAge,
      params.gender
    );
    lengthPercentileBand = classifyBand(params.currentLengthCm, lRow).label;
  }

  let headPercentileBand = 'Belirtilmedi';
  if (params.currentHeadCm !== undefined) {
    const hRow = interpolateAgeRow(
      headForAgeJson.tablo,
      effectiveAge,
      params.gender
    );
    const hBand = classifyBand(params.currentHeadCm, hRow);
    headPercentileBand = hBand.label;
    if (hBand.index === 0 || hBand.index === 5) {
      warnings.push(
        `Baş çevresi (${formatTrNumber(
          params.currentHeadCm
        )} cm) WHO ${hBand.label} aralığında — nörogelişimsel izlem ve ailevi baş çevresi açısından hekim değerlendirmesi önerilir.`
      );
    }
  }

  let weightForLengthBand = 'Belirtilmedi';
  if (
    params.currentWeightKg !== undefined &&
    params.currentLengthCm !== undefined
  ) {
    const nearestLen = weightForLengthJson.tablo.reduce((prev, curr) =>
      Math.abs(curr.boy_cm - params.currentLengthCm!) <
      Math.abs(prev.boy_cm - params.currentLengthCm!)
        ? curr
        : prev
    );
    const wflRow =
      params.gender === 'kiz'
        ? nearestLen.kiz
        : params.gender === 'erkek'
        ? nearestLen.erkek
        : {
            p3: (nearestLen.erkek.p3 + nearestLen.kiz.p3) / 2,
            p15: (nearestLen.erkek.p15 + nearestLen.kiz.p15) / 2,
            p50: (nearestLen.erkek.p50 + nearestLen.kiz.p50) / 2,
            p85: (nearestLen.erkek.p85 + nearestLen.kiz.p85) / 2,
            p97: (nearestLen.erkek.p97 + nearestLen.kiz.p97) / 2,
          };
    weightForLengthBand = classifyBand(params.currentWeightKg, wflRow).label;
  }

  // PNG/PDF ve ekrana gömülebilir WHO Büyüme Eğrisi SVG Çizimi (0–24 ay veya 0–60 ay)
  const maxChartMonth = effectiveAge <= 24 ? 24 : 60;
  const width = 520;
  const height = 260;
  const padL = 44;
  const padR = 24;
  const padT = 22;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxKg = maxChartMonth === 24 ? 16 : 26;

  const xOf = (m: number) => padL + (Math.min(maxChartMonth, m) / maxChartMonth) * plotW;
  const yOf = (kg: number) => padT + plotH - (Math.min(maxKg, kg) / maxKg) * plotH;

  const chartRows = weightForAgeJson.tablo.filter((r) => r.ay <= maxChartMonth);
  const buildPolyline = (key: keyof PercentileRow, color: string, dash = '') => {
    const pts = chartRows
      .map((r) => {
        const row = interpolateAgeRow(weightForAgeJson.tablo, r.ay, params.gender);
        return `${xOf(r.ay).toFixed(1)},${yOf(row[key]).toFixed(1)}`;
      })
      .join(' ');
    return `<polyline fill="none" stroke="${color}" stroke-width="1.5" ${
      dash ? `stroke-dasharray="${dash}"` : ''
    } points="${pts}" />`;
  };

  const patientDots = weightPoints
    .map((pt) => {
      const cx = xOf(pt.yasAy).toFixed(1);
      const cy = yOf(pt.deger).toFixed(1);
      return pt.mevcutMu
        ? `<circle cx="${cx}" cy="${cy}" r="5.5" fill="#dc2626" stroke="#ffffff" stroke-width="1.5" /><text x="${
            Number(cx) + 7
          }" y="${Number(cy) - 5}" font-size="10" font-weight="bold" fill="#991b1b">${formatTrNumber(
            pt.deger
          )} kg (${pt.persentilEtiketi})</text>`
        : `<circle cx="${cx}" cy="${cy}" r="4" fill="#2563eb" />`;
    })
    .join('');

  const patientLine =
    weightPoints.length >= 2
      ? `<polyline fill="none" stroke="#1d4ed8" stroke-width="2" points="${weightPoints
          .map((p) => `${xOf(p.yasAy).toFixed(1)},${yOf(p.deger).toFixed(1)}`)
          .join(' ')}" />`
      : '';

  const svgChart = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="WHO Yaşa Göre Ağırlık Persentil Grafiği">
  <rect width="${width}" height="${height}" fill="#ffffff" rx="8" stroke="#e2e8f0" />
  <text x="${padL}" y="15" font-size="11" font-weight="bold" fill="#0f172a">WHO Yaşa Göre Ağırlık Eğrisi (0–${maxChartMonth} Ay${
    usedCorrectedAge ? ' – Düzeltilmiş Yaş' : ''
  })</text>
  <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#94a3b8" />
  <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#94a3b8" />
  ${buildPolyline('p97', '#ef4444', '4,3')}
  ${buildPolyline('p85', '#f59e0b', '3,3')}
  ${buildPolyline('p50', '#16a34a')}
  ${buildPolyline('p15', '#f59e0b', '3,3')}
  ${buildPolyline('p3', '#ef4444', '4,3')}
  ${patientLine}
  ${patientDots}
  <text x="${padL + plotW - 22}" y="${yOf(
    interpolateAgeRow(weightForAgeJson.tablo, maxChartMonth, params.gender).p97
  ).toFixed(1)}" font-size="9" fill="#b91c1c">P97</text>
  <text x="${padL + plotW - 22}" y="${yOf(
    interpolateAgeRow(weightForAgeJson.tablo, maxChartMonth, params.gender).p50
  ).toFixed(1)}" font-size="9" fill="#15803d">P50</text>
  <text x="${padL + plotW - 22}" y="${yOf(
    interpolateAgeRow(weightForAgeJson.tablo, maxChartMonth, params.gender).p3
  ).toFixed(1)}" font-size="9" fill="#b91c1c">P3</text>
  <text x="${width / 2 - 20}" y="${height - 8}" font-size="10" fill="#475569">Yaş (Ay)</text>
</svg>`;

  return {
    effectiveAgeMonths: effectiveAge,
    usedCorrectedAge,
    standartKaynagi:
      effectiveAge <= 24
        ? 'WHO Child Growth Standards (0–24 ay)'
        : 'WHO / CDC Büyüme Referansı (>24 ay)',
    weightPercentileBand,
    lengthPercentileBand,
    headPercentileBand,
    weightForLengthBand,
    weightPoints,
    warnings,
    svgChart,
  };
}
