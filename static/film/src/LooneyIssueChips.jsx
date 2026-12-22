import React, { useMemo, useRef } from 'react';
import {
  buildLooneyChipTouchPayload,
  prepareLooneyChipEntries,
} from './film/looneyChips';
import './worldCards.css';

/**
 * Looney Canyon 2D clickable issue chips (#7623890350, Option A).
 *
 * Displays compact 1950s theatrical cartoon desert-signpost chips for mid-sprint scope-added Jira issues
 * (`sprintPartition[LOOK.LOONEY]`) while the painted Looney ride video plays and 3D hands stay
 * idle on the rail. Zero backdrop-filter / blur / per-frame React updates for HD 520 perf.
 */
export default function LooneyIssueChips({
  active = false,
  entries = [],
  selectedKey = null,
  isSample = false,
  onChipSelect = null,
  onChipOpen = null,
  onChipHover = null,
}) {
  const overflowIdxRef = useRef(0);
  const { chips } = useMemo(() => prepareLooneyChipEntries(entries), [entries]);

  if (!active || chips.length === 0) return null;

  const handleClick = (chip, e) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const parentRect = e.currentTarget.offsetParent?.getBoundingClientRect?.() || { left: 0, top: 0 };
    const anchorX = rect.right - parentRect.left + 8;
    const anchorY = rect.top - parentRect.top + rect.height * 0.5;

    let chosen = chip.entry;
    let extraEntries = [];
    if (chip.isOverflow && Array.isArray(chip.overflowEntries) && chip.overflowEntries.length > 0) {
      const idx = overflowIdxRef.current % chip.overflowEntries.length;
      overflowIdxRef.current = (idx + 1) % chip.overflowEntries.length;
      chosen = chip.overflowEntries[idx];
      extraEntries = chip.overflowEntries.filter((_, i) => i !== idx);
    } else if (selectedKey && chip.key === selectedKey) {
      onChipOpen?.(chosen.issue);
      return;
    }

    const payload = buildLooneyChipTouchPayload({
      entry: chosen,
      allEntries: entries,
      extraEntries,
      x: anchorX,
      y: anchorY,
      at: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      isSample,
    });
    if (payload) onChipSelect?.(payload);
  };

  return (
    <div
      className="sf-looney-chips"
      role="region"
      aria-label="Scope added during Cartoon Canyon"
    >
      <div className="sf-looney-chips-stamp" aria-hidden="true">
        SCOPE ADDED
      </div>
      <div className="sf-looney-chips-list">
        {chips.map((chip) => {
          const isSelected = Boolean(selectedKey && !chip.isOverflow && chip.key === selectedKey);
          return (
            <button
              key={chip.id}
              type="button"
              className={`sf-looney-chip${isSelected ? ' is-selected' : ''}${chip.isOverflow ? ' is-overflow' : ''}`}
              style={{ '--tilt': `${chip.tiltDeg}deg` }}
              title={chip.isOverflow ? chip.fullSummary : `${chip.key} — ${chip.fullSummary} (${chip.entry?.why || 'scope added'})`}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseEnter={() => { if (!chip.isOverflow) onChipHover?.(chip.entry.issue); }}
              onMouseLeave={() => onChipHover?.(null)}
              onClick={(e) => handleClick(chip, e)}
            >
              <span className="sf-looney-chip-nail" aria-hidden="true" />
              <span className="sf-looney-chip-key">{chip.key}</span>
              <span className="sf-looney-chip-title">{chip.title}</span>
              <span className="sf-looney-chip-badge">{chip.badge}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
