'use client';
import { useEffect, useState } from 'react';
import { SUMMIT_BRAND } from '../data/summitCopy';
import type { SummitAltitudeMetrics } from '../hooks/useSummitAltitude';

export interface SummitHeroBannerProps {
  readonly recordsCount: number;
  readonly jobsCount: number;
  readonly altitude: SummitAltitudeMetrics;
}

export default function SummitHeroBanner({
  recordsCount,
  jobsCount,
  altitude,
}: SummitHeroBannerProps) {
  const [fillWidth, setFillWidth] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        setFillWidth(altitude.progressPercent);
      }, 100);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [altitude.progressPercent]);

  return (
    <section className="summit-banner" aria-label="知识海拔概览">
      <svg className="contour-bg" viewBox="0 0 1440 160" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
        <path d="M-40 140 Q 260 60, 540 110 T 1120 75 T 1480 120" stroke="#e2e8d6" strokeWidth="1.2" />
        <path d="M-40 112 Q 280 28, 560 82 T 1140 48 T 1480 92" stroke="#d8dfcc" strokeWidth="1" />
        <path d="M-40 80 Q 300 4, 590 54 T 1160 22 T 1480 60" stroke="#e2e8d6" strokeWidth="1" />
        <path d="M120 165 L 480 0" stroke="#e2e8d6" strokeWidth="0.9" strokeDasharray="4 6" />
        <path d="M880 165 L 1220 0" stroke="#d8dfcc" strokeWidth="0.9" strokeDasharray="4 6" />
        <polygon points="980,128 986,116 992,128" fill="#d8dfcc" />
        <polygon points="1032,138 1037,129 1042,138" fill="#e2e8d6" />
        <polygon points="410,136 415,126 420,136" fill="#d8dfcc" />
      </svg>

      <div className="summit-inner">
        <div className="summit-lead">
          <div className="peak-badge" aria-hidden="true">
            <svg width="22" height="24" viewBox="0 0 22 24" fill="none">
              <path d="M11 2L21 22H1L11 2Z" fill="#eab308" />
              <path d="M11 2L14.4 8.8L12 7.4L11 9.6L9.8 7.5L7.6 8.8L11 2Z" fill="#ffffff" />
            </svg>
          </div>

          <div className="summit-title-group">
            <div className="summit-title-row">
              <h1 className="summit-title">{SUMMIT_BRAND.heroTitle}</h1>
              <span className="summit-sub">{SUMMIT_BRAND.heroSubtitle}</span>
            </div>

            <div className="elevation-row">
              <span className="elevation-label">知识海拔</span>
              <div
                className="elevation-track"
                role="progressbar"
                aria-valuenow={altitude.altitudeMeters}
                aria-valuemin={0}
                aria-valuemax={altitude.nextPeakMeters}
                aria-label="知识海拔进度"
              >
                <div className="elevation-fill" style={{ width: `${fillWidth}%` }} />
              </div>
              <span className="elevation-nums">
                <span className="elevation-current">{altitude.altitudeMeters.toLocaleString('en-US')}m</span>
                <span>/</span>
                <span className="elevation-target">{altitude.nextPeakMeters.toLocaleString('en-US')}m</span>
              </span>
            </div>
          </div>
        </div>

        <div className="summit-stats">
          <div className="stat-card">
            <span className="stat-label">已收录</span>
            <span className="stat-value">{recordsCount} 题</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">累计精析</span>
            <span className="stat-value">{jobsCount} 次</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">知识海拔</span>
            <span className="stat-value is-blue">{altitude.altitudeMeters.toLocaleString('en-US')}m</span>
          </div>
        </div>
      </div>
    </section>
  );
}
