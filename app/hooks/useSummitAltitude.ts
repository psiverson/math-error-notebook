import { useMemo } from 'react';

export interface SummitAltitudeMetrics {
  readonly altitudeMeters: number;
  readonly nextPeakMeters: number;
  readonly progressPercent: number;
  readonly campLabel: string;
  readonly campCode: string;
}

const BASE_ALTITUDE = 1200;
const METERS_PER_RECORD = 45;

export function useSummitAltitude(recordsCount: number): SummitAltitudeMetrics {
  return useMemo(() => {
    const safeCount = Math.max(0, recordsCount);
    const altitudeMeters = BASE_ALTITUDE + safeCount * METERS_PER_RECORD;

    if (altitudeMeters < 2000) {
      return {
        altitudeMeters,
        nextPeakMeters: 2000,
        progressPercent: Math.min(100, Math.round(((altitudeMeters - 1200) / 800) * 100)),
        campLabel: '山麓大本营 · 夯实基础',
        campCode: 'CAMP-I',
      };
    }
    if (altitudeMeters < 3500) {
      return {
        altitudeMeters,
        nextPeakMeters: 3500,
        progressPercent: Math.min(100, Math.round(((altitudeMeters - 2000) / 1500) * 100)),
        campLabel: '云雾一号营 · 稳步攀升',
        campCode: 'CAMP-II',
      };
    }
    if (altitudeMeters < 5000) {
      return {
        altitudeMeters,
        nextPeakMeters: 5000,
        progressPercent: Math.min(100, Math.round(((altitudeMeters - 3500) / 1500) * 100)),
        campLabel: '雪线二号营 · 突破压轴',
        campCode: 'CAMP-III',
      };
    }
    return {
      altitudeMeters,
      nextPeakMeters: Math.ceil((altitudeMeters + 500) / 1000) * 1000,
      progressPercent: 100,
      campLabel: '主峰冲顶 · 勇攀巅峰',
      campCode: 'SUMMIT',
    };
  }, [recordsCount]);
}
