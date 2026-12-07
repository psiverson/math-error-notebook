'use client';
import { SUMMIT_BRAND } from '../data/summitCopy';

export interface SummitEmptyStateProps {
  readonly title?: string;
  readonly description?: string;
}

export default function SummitEmptyState({
  title = SUMMIT_BRAND.emptyTitle,
  description = SUMMIT_BRAND.emptyDescription,
}: SummitEmptyStateProps) {
  return (
    <div className="empty summit-empty">
      <div className="summit-empty-emblem" aria-hidden="true">
        <svg viewBox="0 0 64 48" width="56" height="42" fill="none" stroke="currentColor" strokeWidth="1.75">
          <path d="M6 42L24 12L35 28L43 18L58 42H6Z" strokeLinejoin="round" />
          <path d="M19.5 19.5L24 23L28.5 19.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="48" cy="10" r="3" />
        </svg>
      </div>
      <h3>{title}</h3>
      <p>{description}</p>
      <div className="steps summit-steps">
        {SUMMIT_BRAND.emptySteps.map((item) => (
          <span key={item.step}>
            <b>{item.step}</b> {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}
