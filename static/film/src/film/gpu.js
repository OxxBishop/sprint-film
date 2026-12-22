import { getGPUTier } from 'detect-gpu';
import { DPR_OVERRIDE } from './flags';

// Quality tiers. Benchmarks are self-hosted (public/benchmarks) because Forge's CSP blocks the CDN.
// Tier 1 (Intel HD/UHD integrated) uses dpr 0.75 (~44% fewer pixels at 1080p, #7195093472); ?dpr=1 overrides for A/B.
const PRESETS = {
  0: { dpr: 0.75, outlines: false, label: 'low' },
  1: { dpr: 0.75, outlines: true, label: 'medium' },
  2: { dpr: 1.25, outlines: true, label: 'high' },
  3: { dpr: 1.5, outlines: true, label: 'ultra' },
};

function withDprOverride(preset) {
  return DPR_OVERRIDE > 0 ? { ...preset, dpr: Math.min(2, Math.max(0.5, DPR_OVERRIDE)) } : preset;
}

export async function detectQuality() {
  const forced = new URLSearchParams(location.search).get('tier');
  if (forced !== null && PRESETS[+forced]) return { ...withDprOverride(PRESETS[+forced]), tier: +forced, gpu: 'forced by ?tier' };
  try {
    const r = await getGPUTier({ benchmarksURL: './benchmarks' });
    let tier = Math.max(1, r.tier);
    // detect-gpu overrates Intel HD/UHD integrated graphics (an HD 520 came back 'ultra' and ran the
    // arrival at 34 fps; medium gives 49). Cap them at medium: no god rays or depth of field.
    if (/intel.*\b(u?hd|iris)\b.*graphics/i.test(r.gpu || '') && tier > 1) tier = 1;
    return { ...withDprOverride(PRESETS[tier]), tier, gpu: `${r.gpu || 'unknown'} (detected ${r.tier})`, fps: r.fps };
  } catch (e) {
    return { ...withDprOverride(PRESETS[1]), tier: -1, gpu: `detect failed: ${e.message || e}` };
  }
}
