'use client';
import { useState } from 'react';
import { NAV_ITEMS, SUMMIT_BRAND, type WorkbenchTab } from '../data/summitCopy';
import HandoffControls from '../HandoffControls';
import type { QueueState } from '../../lib/types';

export interface SummitTopbarProps {
  readonly activeTab: WorkbenchTab;
  readonly recordsCount: number;
  readonly connectionText: string;
  readonly connectionReady: boolean;
  readonly queue: QueueState;
  readonly busy: boolean;
  readonly handoffBlocked: boolean;
  readonly onSelectTab: (tab: WorkbenchTab) => void;
  readonly onRefreshConnection: () => void;
}

export default function SummitTopbar({
  activeTab,
  recordsCount,
  connectionText,
  connectionReady,
  queue,
  busy,
  handoffBlocked,
  onSelectTab,
  onRefreshConnection,
}: SummitTopbarProps) {
  const [spinning, setSpinning] = useState(false);

  function handleRefresh() {
    setSpinning(false);
    requestAnimationFrame(() => setSpinning(true));
    setTimeout(() => setSpinning(false), 620);
    onRefreshConnection();
  }

  const queueSummaryTitle = `处理中 ${queue.running} · 等待 ${queue.queued} · 已完成 ${queue.completed} · 失败 ${queue.failed}`;

  return (
    <header className="topbar summit-topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="brand"
          aria-label="数学错题本 首页"
          onClick={() => onSelectTab('analyze')}
        >
          <svg className="brand-mark" viewBox="0 0 14 16" fill="none" aria-hidden="true">
            <path d="M7 1L13.5 14.5H0.5L7 1Z" fill="#333333" />
            <path d="M7 1L9.2 5.6L7.6 4.7L7 6.2L6.2 4.8L4.8 5.6L7 1Z" fill="#ffffff" />
          </svg>
          <span className="brand-name">{SUMMIT_BRAND.title}</span>
          <span className="brand-sub">{SUMMIT_BRAND.subtitle}</span>
        </button>

        <nav aria-label="主导航">
          <ul className="nav-list">
            {NAV_ITEMS.map((item) => (
              <li className="nav-item" key={item.id}>
                <button
                  type="button"
                  className={activeTab === item.id ? 'nav-link is-active' : 'nav-link'}
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={() => onSelectTab(item.id)}
                >
                  <span>{item.label}</span>
                  {item.id === 'library' && <span className="nav-badge">{recordsCount}</span>}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <div className="topbar-right">
        <div className="util-chip util-connection" title={connectionText}>
          <span className={connectionReady ? 'status-dot' : 'status-dot is-pending'} aria-hidden="true" />
          <span className="util-connection-text">{connectionText}</span>
          <button
            type="button"
            className={`icon-btn${spinning ? ' is-spinning' : ''}`}
            disabled={busy}
            aria-label="刷新连接状态"
            title="刷新连接"
            onClick={handleRefresh}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
          </button>
        </div>

        <div className="util-chip" title={queueSummaryTitle} aria-label={`分析队列：${queue.running}/${queue.concurrency} 运行中`}>
          <span>队列</span>
          <span className="queue-count">{queue.running}/{queue.concurrency}</span>
          <span>{queue.queued > 0 ? `· ${queue.queued}等待` : '运行中'}</span>
        </div>

        <HandoffControls blocked={handoffBlocked} />
      </div>
    </header>
  );
}
