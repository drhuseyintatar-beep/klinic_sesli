import { EncounterTimings } from '../shared/types';

export interface PerformanceSummaryStats {
  sampleCount: number;
  meanFirstOutputMs: number;
  p95FirstOutputMs: number;
  meanFullPackageMs: number;
  p95FullPackageMs: number;
  targetFirstOutputMs: number; // ≤5000 ms
  targetFullPackageMs: number; // ≤20000 ms
  meetsTargets: boolean;
  recentRecords: Array<{
    encounterId: string;
    transcriptMs: number;
    firstOutputMs: number;
    fullPackageMs: number;
    approvalMs: number | null;
    usedFastFallback: boolean;
  }>;
}

const MAX_RECORDS = 50;
const encounterHistory: EncounterTimings[] = [];

function computePercentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return Math.round(sortedValues[idx]);
}

export function recordPerformanceEncounter(timings: EncounterTimings): void {
  encounterHistory.push({ ...timings });
  if (encounterHistory.length > MAX_RECORDS) {
    encounterHistory.shift();
  }
}

export function getPerformanceStats(): PerformanceSummaryStats {
  const recentRecords = encounterHistory.map((t) => ({
    encounterId: t.encounterId,
    transcriptMs: Math.max(0, Math.round(t.transcriptReadyMs - t.startedAtMs)),
    firstOutputMs: Math.max(0, Math.round(t.firstOutputMs - t.startedAtMs)),
    fullPackageMs: Math.max(0, Math.round(t.fullPackageMs - t.startedAtMs)),
    approvalMs:
      t.approvedAtMs !== undefined
        ? Math.max(0, Math.round(t.approvedAtMs - t.startedAtMs))
        : null,
    usedFastFallback: t.usedFastFallbackModel,
  }));

  const firstVals = recentRecords.map((r) => r.firstOutputMs).sort((a, b) => a - b);
  const fullVals = recentRecords.map((r) => r.fullPackageMs).sort((a, b) => a - b);

  const meanFirst =
    firstVals.length > 0
      ? Math.round(firstVals.reduce((s, v) => s + v, 0) / firstVals.length)
      : 0;
  const meanFull =
    fullVals.length > 0
      ? Math.round(fullVals.reduce((s, v) => s + v, 0) / fullVals.length)
      : 0;

  const p95First = computePercentile(firstVals, 95);
  const p95Full = computePercentile(fullVals, 95);

  return {
    sampleCount: recentRecords.length,
    meanFirstOutputMs: meanFirst,
    p95FirstOutputMs: p95First,
    meanFullPackageMs: meanFull,
    p95FullPackageMs: p95Full,
    targetFirstOutputMs: 5000,
    targetFullPackageMs: 20000,
    meetsTargets: p95First <= 5000 && p95Full <= 20000,
    recentRecords,
  };
}
