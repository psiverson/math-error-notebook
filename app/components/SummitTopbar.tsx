'use client';
import { NAV_ITEMS, type WorkbenchTab } from '../data/summitCopy';

export interface SummitTopbarProps {
  readonly activeTab: WorkbenchTab;
  readonly connectionText: string;
  readonly connectionReady: boolean;
  readonly busy: boolean;
  readonly onRefreshConnection: () => void;
}

export default function SummitTopbar({
  activeTab,
  connectionText,
  connectionReady,
  busy,
  onRefreshConnection,
}: SummitTopbarProps) {
  const current = NAV_ITEMS.find((item) => item.id === activeTab) || NAV_ITEMS[0];

  return (
    <header className="topbar summit-topbar">
      <div className="summit-topbar-left">
        <div className="summit-breadcrumb">
          <span className="summit-breadcrumb-peak" aria-hidden="true">▲</span>
          <strong>{current.label}</strong>
          <span className="summit-breadcrumb-sep">/</span>
          <span className="summit-breadcrumb-sub">{current.subtitle}</span>
        </div>
        <div className="connection summit-connection-pill">
          <i className={connectionReady ? 'online' : ''} />
          <span>{connectionText}</span>
        </div>
      </div>
      <div className="summit-topbar-right">
        <span className="summit-local-badge">本地 SQLite 隐私保存</span>
        <button
          type="button"
          className="text-button summit-refresh-btn"
          disabled={busy}
          onClick={onRefreshConnection}
        >
          刷新连接
        </button>
      </div>
    </header>
  );
}
