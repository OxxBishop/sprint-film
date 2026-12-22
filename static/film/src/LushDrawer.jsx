import React, { useMemo } from 'react';
import { matchesLushFilter } from './film/lushLens';

/**
 * Collapsible right-side Lush issue drawer (Option C Phase 1).
 * Synced to the active filter lens and the currently open Lush issue card.
 */
export default function LushDrawer({
  open = false,
  onClose,
  entries = [],
  filter = null,
  onClearFilter,
  activeKey = null,
  pinnedKeys = [],
  onSelectIssue,
  isPhone = false,
  topOffset = 58,
}) {
  const pinnedSet = useMemo(() => new Set((pinnedKeys || []).map((k) => String(k || '').toUpperCase())), [pinnedKeys]);
  const filtered = useMemo(() => {
    const list = Array.isArray(entries) ? entries.filter((e) => e?.issue) : [];
    return list.filter((e) => matchesLushFilter(e.issue, filter));
  }, [entries, filter]);

  if (!open) return null;

  const filterLabel = filter?.kind === 'bugs'
    ? 'Bugs'
    : filter?.kind === 'assignee' && filter.assignee
      ? filter.assignee
      : null;

  return (
    <aside
      aria-label="Lush issues drawer"
      style={{
        position: 'absolute',
        right: isPhone ? 8 : 14,
        top: topOffset,
        width: isPhone ? 'calc(100% - 16px)' : 316,
        maxHeight: isPhone ? '48vh' : '62vh',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 10,
        borderRadius: 10,
        background: 'rgba(10, 16, 12, 0.88)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        backdropFilter: 'blur(10px)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
        color: '#f3efe6',
        font: "11px/1.35 ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '8px 10px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
        }}
      >
        <span style={{ fontWeight: 700, color: '#38f06c', letterSpacing: '0.03em' }}>
          Lush issues ({filtered.length}/{entries.length})
        </span>
        {filterLabel && (
          <span style={{ fontSize: 10, color: 'rgba(232, 244, 224, 0.78)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            · {filterLabel}
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Lush issues drawer"
          style={{
            marginLeft: 'auto',
            background: 'rgba(255, 255, 255, 0.08)',
            color: '#f3efe6',
            border: '1px solid rgba(255, 255, 255, 0.2)',
            borderRadius: 6,
            padding: '2px 7px',
            font: 'inherit',
            cursor: 'pointer',
          }}
        >
          ×
        </button>
      </div>

      <div style={{ overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {filtered.length === 0 ? (
          <div style={{ padding: '12px 8px', textAlign: 'center', color: 'rgba(232, 244, 224, 0.75)' }}>
            <div style={{ marginBottom: 8 }}>No issues match this filter.</div>
            {onClearFilter && (
              <button
                type="button"
                onClick={onClearFilter}
                style={{
                  background: 'rgba(56, 240, 108, 0.18)',
                  color: '#38f06c',
                  border: '1px solid rgba(56, 240, 108, 0.5)',
                  borderRadius: 999,
                  padding: '3px 10px',
                  font: 'inherit',
                  cursor: 'pointer',
                }}
              >
                Show all
              </button>
            )}
          </div>
        ) : (
          filtered.map((entry) => {
            const iss = entry.issue;
            const keyUpper = String(iss.key || '').toUpperCase();
            const isActive = Boolean(activeKey && String(activeKey).toUpperCase() === keyUpper);
            const isPinned = pinnedSet.has(keyUpper);
            const isBug = /bug|defect|incident/i.test(String(iss.type || ''));
            return (
              <button
                key={iss.key}
                type="button"
                onClick={() => onSelectIssue?.(iss.key)}
                style={{
                  textAlign: 'left',
                  width: '100%',
                  background: isActive ? 'rgba(56, 240, 108, 0.16)' : 'rgba(255, 255, 255, 0.04)',
                  border: isActive ? '1px solid rgba(56, 240, 108, 0.65)' : '1px solid rgba(255, 255, 255, 0.1)',
                  borderRadius: 7,
                  padding: '6px 8px',
                  color: '#f3efe6',
                  font: 'inherit',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: '#38f06c', fontWeight: 700 }}>{iss.key}</span>
                  {iss.type && (
                    <span
                      style={{
                        fontSize: 9,
                        padding: '1px 5px',
                        borderRadius: 999,
                        border: isBug ? '1px solid rgba(255, 160, 80, 0.65)' : '1px solid rgba(255, 255, 255, 0.2)',
                        color: isBug ? '#ffb870' : 'rgba(232, 244, 224, 0.78)',
                      }}
                    >
                      {iss.type}
                    </span>
                  )}
                  {isPinned && (
                    <span style={{ fontSize: 9, color: '#38f06c', marginLeft: 'auto' }}>pinned</span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: '#f3efe6', lineHeight: 1.3 }}>
                  {iss.summary || '(no summary)'}
                </div>
                <div style={{ display: 'flex', gap: 8, fontSize: 10, color: 'rgba(220, 236, 212, 0.72)' }}>
                  <span>{iss.assignee || 'Unassigned'}</span>
                  {entry.why && <span style={{ marginLeft: 'auto' }}>{entry.why}</span>}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
