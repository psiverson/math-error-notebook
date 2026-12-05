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
        progressPercent: Math.min(100, Number(((altitudeMeters / 2000) * 100).toFixed(1))),
        campLabel: '山麓大本营',
        campCode: 'CAMP-I',
      };
    }
    if (altitudeMeters < 3500) {
      return {
        altitudeMeters,
        nextPeakMeters: 3500,
        progressPercent: Math.min(100, Number(((altitudeMeters / 3500) * 100).toFixed(1))),
        campLabel: '云雾一号营',
        campCode: 'CAMP-II',
      };
    }
    if (altitudeMeters < 5000) {
      return {
        altitudeMeters,
        nextPeakMeters: 5000,
        progressPercent: Math.min(100, Number(((altitudeMeters / 5000) * 100).toFixed(1))),
        campLabel: '雪线二号营',
        campCode: 'CAMP-III',
      };
    }
    const nextPeakMeters = Math.ceil((altitudeMeters + 500) / 1000) * 1000;
    return {
      altitudeMeters,
      nextPeakMeters,
      progressPercent: Math.min(100, Number(((altitudeMeters / nextPeakMeters) * 100).toFixed(1))),
      campLabel: '主峰冲顶',
      campCode: 'SUMMIT',
    };
  }, [recordsCount]);
}
