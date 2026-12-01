'use client';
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
  return (
    <section className="summit-hero" aria-label="勇攀知识高峰横幅">
      <div className="summit-hero-body">
        <p className="summit-eyebrow">
          <span className="summit-eyebrow-dot" aria-hidden="true" />
          {SUMMIT_BRAND.badgeEyebrow}
        </p>
        <h1>{SUMMIT_BRAND.heroTitle}</h1>
        <p className="summit-hero-desc">{SUMMIT_BRAND.heroDescription}</p>

        <div className="summit-metrics" role="list" aria-label="学习攀登指标">
          <div className="summit-metric" role="listitem">
            <span>已收录错题</span>
            <strong>
              {recordsCount}
              <small>题</small>
            </strong>
          </div>
          <div className="summit-metric" role="listitem">
            <span>累计精析</span>
            <strong>
              {jobsCount}
              <small>次</small>
            </strong>
          </div>
          <div className="summit-metric summit-metric-accent" role="listitem">
            <span>当前知识海拔</span>
            <strong>
              {altitude.altitudeMeters.toLocaleString()}
              <small>米 · {altitude.campCode}</small>
            </strong>
          </div>
        </div>
      </div>

      <div className="summit-hero-visual" aria-hidden="true">
        <img
          src={SUMMIT_BRAND.heroImage}
          alt={SUMMIT_BRAND.heroImageAlt}
          className="summit-hero-image"
        />
        <div className="summit-hero-feather" />
        <span className="summit-hero-caption">{SUMMIT_BRAND.heroCaption}</span>
      </div>
    </section>
  );
}
