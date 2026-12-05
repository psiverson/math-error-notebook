'use client';
import { SUMMIT_BRAND } from '../data/summitCopy';

function StepIcon({ kind }: { kind: 'upload' | 'diagnose' | 'collect' }) {
  if (kind === 'upload') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" y1="3" x2="12" y2="15" />
      </svg>
    );
  }
  if (kind === 'diagnose') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}

export default function SummitEmptyState() {
  return (
    <div className="steps-guide" aria-label="录入步骤">
      {SUMMIT_BRAND.emptySteps.map((item, idx) => (
        <span key={item.step} className="steps-guide-fragment">
          {idx > 0 && (
            <span className="step-arrow" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            </span>
          )}
          <div className="step-node">
            <span className="step-num">{item.step}</span>
            <span className="step-icon" aria-hidden="true">
              <StepIcon kind={item.kind} />
            </span>
            <span className="step-label">{item.label}</span>
          </div>
        </span>
      ))}
    </div>
  );
}
