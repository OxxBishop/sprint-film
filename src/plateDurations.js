// Lengths of the pre-rendered world plates (seconds), shared by the film timeline (static/film/src/film/timeline.js)
// and the Rovo story (story.js) so ?at=N links land on the same moment the plated film shows. Each must equal its
// track: frames / 24, or the Finale's cues.end_t (test/video-plate, test/finale-plate, test/rovo-journey pin this).
export const LUSH_PLATE_DURATION = 52.0; // owner #7930175045: end Lush before tree approach at ~48 s; fog wall rolls in 49.2..51.5 s into Storm/mirage (52 + 27.5 + 27.5 = 107 s)
export const STORM_PLATE_DURATION = 27.5; // plates/mirage_storm.track.json (660 / 24, fog-wall storm mirage)
export const MIRAGE_VO_T = 16.0; // mirage_storm.track.json cues.mirages[0].vo_t ("What's that?")
export const FINALE_PLATE_DURATION = 27.5; // plates/finale_cut.track.json cues.end_t (and its duration)
export const FINALE_LOOK_T = 17.6; // finale_cut.track.json cues.look_t (arrival close-up on cathedral)
export const FINALE_WOW_VO_T = 18.1; // finale_cut.track.json cues.wow_vo_t ("Wow.")
