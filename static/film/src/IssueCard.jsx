import React, { useEffect, useState } from 'react';
import { LOOK } from './film/style';

// The issue you just touched, drawn in the world you touched it in. It flies from your fingertip into
// your hand (bottom centre) and stays there for a few seconds; clicking it opens the issue in Jira.
const SKIN = {
  [LOOK.PENCIL]: { background: '#f3ecdd', color: '#3b342c', border: '1px solid #8a7d6b', borderRadius: 2, fontFamily: 'Georgia, serif', rotate: -2 },
  [LOOK.LUSH]: { background: '#e6f4d2', color: '#1f3a14', border: '1px solid #6f9a45', borderRadius: '3px 20px 3px 20px', rotate: 0 },
  [LOOK.STORM]: { background: '#14163a', color: '#c7f1ff', border: '1px solid #7fe3ff', borderRadius: 3, boxShadow: '0 0 18px #4fc8ff88', rotate: 0 },
  [LOOK.LOONEY]: { background: '#ffe14d', color: '#111', border: '3px solid #111', borderRadius: 14, boxShadow: '5px 5px 0 #111', fontWeight: 700, rotate: 1.5 },
  [LOOK.NIGHT]: { background: '#10205a', color: '#ffd860', border: '2px solid #ffd860', borderRadius: 6, rotate: -1 },
  [LOOK.DAWN]: { background: '#fff1e4', color: '#5a2e2a', border: '1px solid #e9a98c', borderRadius: 10, boxShadow: '0 6px 24px #ff9a6a55', rotate: 0 },
};

export default function IssueCard({ touched, onOpen, onDone }) {
  const [settled, setSettled] = useState(false);
  const [hold, setHold] = useState(false);
  useEffect(() => {
    setSettled(false);
    setHold(false);
    if (!touched) return undefined;
    let b = 0;
    const a = requestAnimationFrame(() => { b = requestAnimationFrame(() => setSettled(true)); });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, [touched]);
  useEffect(() => {
    if (!touched || hold) return undefined;
    const id = setTimeout(onDone, 8000);
    return () => clearTimeout(id);
  }, [touched, hold]);
  if (!touched) return null;
  const { issue, why, look, x, y } = touched;
  const { rotate, ...skin } = SKIN[look] || SKIN[LOOK.DAWN];
  return (
    <button
      key={touched.at}
      onClick={(e) => { e.stopPropagation(); onOpen(issue); }}
      onPointerEnter={() => setHold(true)} onPointerLeave={() => setHold(false)}
      style={{
        position: 'absolute', zIndex: 5, cursor: 'pointer', textAlign: 'left', padding: '10px 14px', maxWidth: 300,
        font: '13px/1.35 system-ui, sans-serif', ...skin,
        left: settled ? '50%' : x, top: settled ? 'calc(100% - 24px)' : y,
        transform: settled ? `translate(-50%, -100%) rotate(${rotate}deg) scale(1)` : 'translate(-50%, -50%) scale(0.4)',
        opacity: settled ? 1 : 0,
        transition: 'left 0.5s cubic-bezier(.2,.8,.2,1), top 0.5s cubic-bezier(.2,.8,.2,1), transform 0.5s cubic-bezier(.2,.8,.2,1), opacity 0.25s',
      }}>
      <div style={{ fontWeight: 700, letterSpacing: '0.03em' }}>{issue.key}</div>
      <div style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{issue.summary}</div>
      <div style={{ opacity: 0.75, marginTop: 4, fontSize: 12 }}>{why} · open in Jira ↗</div>
    </button>
  );
}
