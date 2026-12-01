'use client';
import { NAV_ITEMS, SUMMIT_BRAND, type WorkbenchTab } from '../data/summitCopy';
import type { SummitAltitudeMetrics } from '../hooks/useSummitAltitude';

export interface SummitSidebarProps {
  readonly activeTab: WorkbenchTab;
  readonly recordsCount: number;
  readonly altitude: SummitAltitudeMetrics;
  readonly onSelectTab: (tab: WorkbenchTab) => void;
}

export default function SummitSidebar({
  activeTab,
  recordsCount,
  altitude,
  onSelectTab,
}: SummitSidebarProps) {
  return (
    <aside className="summit-sidebar" aria-label="主导航">
      <div className="summit-sidebar-brand">
        <span className="summit-brand-emblem" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 19L10.5 6L15 13.5L17.5 10L21 19H3Z" strokeLinejoin="round" />
          </svg>
        </span>
        <div className="summit-brand-copy">
          <strong>{SUMMIT_BRAND.title}</strong>
          <span>{SUMMIT_BRAND.subtitle}</span>
        </div>
      </div>

      <nav className="tabs summit-nav" aria-label="主要页面">
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={isActive ? 'active' : ''}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelectTab(item.id)}
            >
              <span className="summit-nav-icon" aria-hidden="true">{item.icon}</span>
              <span className="summit-nav-label">{item.label}</span>
              {item.id === 'library' && recordsCount > 0 ? <small>{recordsCount}</small> : null}
            </button>
          );
        })}
      </nav>

      <div className="summit-altitude-card" aria-label="知识海拔进度">
        <div className="summit-altitude-head">
          <span>知识海拔 · {altitude.campCode}</span>
          <strong>{altitude.altitudeMeters.toLocaleString()}m</strong>
        </div>
        <div className="summit-altitude-track" role="progressbar" aria-valuenow={altitude.progressPercent} aria-valuemin={0} aria-valuemax={100}>
          <div className="summit-altitude-fill" style={{ width: `${Math.max(8, altitude.progressPercent)}%` }} />
        </div>
        <div className="summit-altitude-foot">
          <span>{altitude.campLabel}</span>
          <span>目标 {altitude.nextPeakMeters.toLocaleString()}m</span>
        </div>
      </div>
    </aside>
  );
}
