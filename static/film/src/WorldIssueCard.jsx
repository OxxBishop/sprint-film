import React, { useMemo } from 'react';
import './worldCards.css';
import {
  MAX_CARD_ISSUES,
  WORLD_CARD_STYLES,
  buildCardIssues,
  computeWorldCardPlacement,
  formatCardStatus,
} from './worldCardLayout';

export { MAX_CARD_ISSUES, WORLD_CARD_STYLES, buildCardIssues, computeWorldCardPlacement, formatCardStatus };

const TAG_ROTATIONS = [-1.5, 1.4, -2.6];

/**
 * Three world-matched issue card directions behind ?card=spirit|tag|inscription (#7230940250).
 * Pure DOM + inline SVG overlay (zero WebGL post, zero plate tinting).
 */
export default function WorldIssueCard({
  cardStyle = 'spirit',
  touched,
  anchor = null,
  width = 1280,
  height = 720,
  onOpen,
  onHoldChange,
}) {
  const { items, overflowCount } = useMemo(() => buildCardIssues(touched, MAX_CARD_ISSUES), [touched]);
  if (!touched || touched.empty || items.length === 0) return null;

  const glow = touched.glow || '#ffc46b';
  const ax = Number.isFinite(anchor?.x) ? anchor.x : (touched.x ?? width * 0.5);
  const ay = Number.isFinite(anchor?.y) ? anchor.y : (touched.y ?? height * 0.45);
  const lay = computeWorldCardPlacement(ax, ay, width, height, cardStyle);

  const handleOpen = (e) => {
    e.stopPropagation();
    if (touched.issue) onOpen?.(touched.issue);
  };

  return (
    <div
      data-card-style={cardStyle}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        '--glow': glow,
      }}
    >
      {/* Inline SVG connector thread / twine / hairline + static rough-edge filter for Field Tag */}
      <svg
        width="100%"
        height="100%"
        style={{ position: 'absolute', inset: 0, display: 'block', pointerEvents: 'none', overflow: 'visible' }}
      >
        {cardStyle === 'tag' && (
          <defs>
            <filter id="sf-tag-rough" x="-4%" y="-4%" width="108%" height="108%">
              <feTurbulence type="fractalNoise" baseFrequency="0.045" numOctaves="3" seed="7" result="noise" />
              <feDisplacementMap in="SourceGraphic" in2="noise" scale="3" xChannelSelector="R" yChannelSelector="G" />
            </filter>
          </defs>
        )}

        {cardStyle === 'spirit' && (
          <g>
            <path
              className="sf-card-spirit-thread"
              d={lay.pathD}
              pathLength="1"
              fill="none"
              stroke={glow}
              strokeWidth="1.4"
              strokeOpacity="0.72"
              strokeLinecap="round"
            />
            <circle cx={ax.toFixed(1)} cy={ay.toFixed(1)} r="3.2" fill={glow} opacity="0.88" />
            <circle cx={lay.attachX.toFixed(1)} cy={lay.attachY.toFixed(1)} r="2.6" fill="#fff3dc" opacity="0.92" />
          </g>
        )}

        {cardStyle === 'tag' && (
          <g>
            <path d={lay.pathD} fill="none" stroke="#6d522a" strokeWidth="2.4" strokeLinecap="round" opacity="0.85" />
            <path d={lay.pathD} fill="none" stroke="#a6844e" strokeWidth="1.1" strokeDasharray="5 4" strokeLinecap="round" opacity="0.9" />
            <circle cx={ax.toFixed(1)} cy={ay.toFixed(1)} r="2.8" fill="#8a6a3a" opacity="0.9" />
          </g>
        )}

        {cardStyle === 'inscription' && (
          <g>
            <path
              className="sf-card-insc-hairline"
              d={lay.pathD}
              pathLength="1"
              fill="none"
              stroke={glow}
              strokeWidth="1"
              strokeOpacity="0.78"
            />
            <rect
              x={(lay.attachX - 3.5).toFixed(1)}
              y={(lay.attachY - 3.5).toFixed(1)}
              width="7"
              height="7"
              fill={glow}
              transform={`rotate(45 ${lay.attachX.toFixed(1)} ${lay.attachY.toFixed(1)})`}
            />
          </g>
        )}
      </svg>

      {/* Positioned card body */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          transform: `translate3d(${lay.cardX.toFixed(1)}px, ${lay.cardY.toFixed(1)}px, 0)`,
          pointerEvents: 'auto',
        }}
      >
        {cardStyle === 'spirit' && (
          <button
            type="button"
            className="sf-card-spirit"
            onClick={handleOpen}
            onPointerEnter={() => onHoldChange?.(true)}
            onPointerLeave={() => onHoldChange?.(false)}
          >
            {items.map((item, idx) => (
              <div
                key={item.key}
                className="sf-card-spirit-lobe"
                style={idx > 0 ? { marginLeft: idx * 14, padding: '13px 22px' } : undefined}
              >
                <div className="sf-card-spirit-key">{item.key}</div>
                <div className="sf-card-spirit-title" style={idx > 0 ? { fontSize: 23 } : undefined}>
                  {item.title}
                </div>
                <div className="sf-card-spirit-status" style={idx > 0 ? { fontSize: 15 } : undefined}>
                  {item.status}
                </div>
              </div>
            ))}
            {overflowCount > 0 && (
              <div className="sf-card-spirit-more">+{overflowCount} more</div>
            )}
          </button>
        )}

        {cardStyle === 'tag' && (
          <button
            type="button"
            className="sf-card-tag-wrap"
            onClick={handleOpen}
            onPointerEnter={() => onHoldChange?.(true)}
            onPointerLeave={() => onHoldChange?.(false)}
          >
            {items.map((item, idx) => (
              <div
                key={item.key}
                className="sf-card-tag"
                style={{
                  transform: `rotate(${TAG_ROTATIONS[idx % TAG_ROTATIONS.length]}deg)`,
                  marginLeft: idx * 10,
                  marginTop: idx > 0 ? -4 : 0,
                }}
              >
                <div className="sf-card-tag-paper" />
                <div className="sf-card-tag-hole" />
                <div className="sf-card-tag-body">
                  <div className="sf-card-tag-key">{item.key}</div>
                  <div className="sf-card-tag-title" style={idx > 0 ? { fontSize: 21 } : undefined}>
                    {item.title}
                  </div>
                  <div className="sf-card-tag-status" style={idx > 0 ? { fontSize: 20 } : undefined}>
                    {item.status}
                  </div>
                </div>
              </div>
            ))}
            {overflowCount > 0 && (
              <div className="sf-card-tag-more">+{overflowCount} more</div>
            )}
          </button>
        )}

        {cardStyle === 'inscription' && (
          <button
            type="button"
            className="sf-card-insc"
            onClick={handleOpen}
            onPointerEnter={() => onHoldChange?.(true)}
            onPointerLeave={() => onHoldChange?.(false)}
          >
            <div className="sf-card-insc-scrim" />
            <div className="sf-card-insc-content">
              {items.map((item, idx) => (
                <div key={item.key}>
                  {idx > 0 && <div className="sf-card-insc-item-sep" />}
                  <div className="sf-card-insc-row">
                    {items.length > 1 && <span className="sf-card-insc-diamond" />}
                    <div>
                      <div className="sf-card-insc-key">{item.key}</div>
                      {idx === 0 && <div className="sf-card-insc-rule" />}
                      <div className="sf-card-insc-title" style={idx > 0 ? { fontSize: 23 } : undefined}>
                        {item.title}
                      </div>
                      <div className="sf-card-insc-status" style={idx > 0 ? { fontSize: 18 } : undefined}>
                        {item.status}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              {overflowCount > 0 && (
                <div className="sf-card-insc-status" style={{ marginTop: 8, opacity: 0.9 }}>
                  +{overflowCount} more
                </div>
              )}
            </div>
          </button>
        )}
      </div>
    </div>
  );
}
