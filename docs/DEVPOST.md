# Sprint Film: Devpost Submission (DRAFT, not submitted)

- **Categories:** **Software Teams** + **Best Rovo Agent**
- **Tagline:** A zero-prep sprint retrospective inside Jira. Your real sprint plays as a `107.0 s` interactive film across three worlds: Flow, Blocked, and Finale. Click any glowing pod to open, comment on, flag, or pin its Jira issue. At the end, send the retro's action items straight into Jira and the retro page into Confluence, or ask the **Rovo** Narrator for retro notes that link to the exact second in the film.
- **Install link:** `TODO`: paste the shared production Forge install link once **Distribution -> Sharing** is enabled in Developer Console (`v2.4.0` is live on `production`).
- **Demo video:** `TODO`: the public YouTube link (under 5 minutes).

---

## Configuration & Judge Setup

1. **Install on your Jira Cloud site:** `TODO: <production install link>`. The app installs in **Jira** and, for publishing retro pages, in **Confluence** on the same site.
2. **Permissions requested:**
   - **Read:** Jira sprint data (`read:jira-work`, `read:board-scope:jira-software`, `read:sprint:jira-software`, `read:issue-details:jira`, `read:jql:jira`, `read:project:jira`, `read:issue.changelog:jira`) and Confluence space names (`read:space:confluence`).
   - **Write, used only when you explicitly confirm a button click (`asUser()`):** Jira issue comments and flag/unflag toggles from Lush issue cards (`write:jira-work`), new Jira issues for retro action items (`write:jira-work`), moving them into your next sprint (`write:sprint:jira-software`), and publishing the retro page in Confluence (`write:page:confluence`).
   - `storage:app` for per-user caching.
   - Zero external egress (`v2.4.0` on `production`, verified **Runs on Atlassian** eligible).
3. **Open Sprint Film:** from a **Jira Scrum project sidebar -> Sprint Film** (or **More -> Sprint Film**), or directly via the installed full-page route (`/apps/full-page/<installId>/sprint-film`). Pick any Scrum board and sprint on your site.
4. **Open the Rovo Narrator:** **Rovo Chat -> Sprint Film Narrator** (installing on both Jira and Confluence registers two `Sprint Film Narrator` entries in the picker, one per product; either works on the same site, and the Confluence install enables retro publishing). Ask *"How did our last sprint go?"* or *"Write our sprint retro notes with film timestamp links"*. On a brand-new Atlassian site, Rovo chat can take a while to appear after provisioning; Sprint Film itself works fully without Rovo.
5. **Fresh or empty site:** if the site has no Scrum sprints, or the selected sprint has `0` issues, Sprint Film offers the built-in **Sample Sprint (`DEMO Sprint 14`)**. Any real sprint with at least one issue plays your own issues.

---

## Inspiration

Sprint retrospectives usually begin with someone scrolling a Jira board, trying to reconstruct what slowed the team down. The flow runs, flagged blockers, and unfinished carry-over are already recorded in Jira's issues and changelogs, yet teams rarely have time to turn them into a story. We wanted a **zero-prep retro** that runs natively inside Jira on Atlassian Forge. You open your real sprint, feel its highs and rough patches in a short interactive film, and click straight into the real tickets. Then the retro's outcome lands back where the team works: action items in the next sprint, and notes in Confluence.

---

## What it does

**Sprint Film** turns real Jira sprint data (issues, statuses, created and resolved dates, and changelog block intervals) into an interactive `107.0 s` film. It is paired with a retro panel that writes back to Jira and Confluence, and with the **Sprint Film Narrator** Rovo agent.

1. **Opening melt & waking bookends:** the film opens in a gallery facing a framed painting. Clicking the canvas triggers a wet-paint melt (`opening-melt.mp4`), a waking eyelid shader pass (`wakePass.jsx`), and a palm-face-up wake-up before the rider grabs the balcony rail, with synced voice lines.
2. **Three worlds, ridden from a giant tortoise's back.** Each world is a pre-rendered Cycles video plate with live Three.js geometry, physics, and Jira UI layered on top.
   - **Flow (Lush, `0.0-52.0 s`):** an alien forest with 9 interactive Jira pods and freeze-holds. Live passing-touch hand reach and per-vertex collision physics (`interactCollision.js`) are enabled by default. Use the filter bar (`All`, `Bugs`, `Assignee`, `Issues` drawer, `Next issue ->`) to jump to specific work. Click a pod to bloom it and open its Jira card: **Comment**, **Flag / Unflag**, **Pin to retro**, or **Open** `/browse/<KEY>` via Forge `router.open()`. Soft padded footfalls sync to the 18 actual camera-height dips in `lush.track.json`, and a live fog wall (`49.2-51.5 s`) carries the ride into Storm.
   - **Blocked (Storm Mirage, `52.0-79.5 s`):** rider-calibrated stormy ruin ride with live rain and wet sheen scaled by the sprint's real blocker count and blocked time. A blocker-free sprint passes calmly with an honest caption. Touching the storm mirage (`69.5-71.5 s`) opens the **"What went wrong"** card listing the sprint's real blocked or flagged Jira issues (click any item to inspect); rain fades before the smoke disperses onto the painted finale cathedral sea (`72.0-79.5 s`).
   - **Finale (Ship, `79.5-107.0 s`):** an outside splash arrival cuts to the calibrated rider POV (`87.5 s`) facing the drowned cathedral. Light streams carry shipped issues from the lantern to the cathedral as the **"N shipped"** counter ticks up (`89.9-91.5 s`), followed by arrival shipped keys (`97.55 s`), **"M left behind"** (`100.5 s`), and the tortoise's head-drop/drink (`101.5-104.9 s`) with tongue-lap, splash, and cathedral bell audio.
3. **The retro panel (write-back).** After the Finale captures its last frame (`25.9 s`, with `textures/finale-end.jpg` fallback), the GPU canvas pauses underneath and Sprint Film displays proposed action items merged with any issues pinned during Lush:
   - **create in Jira:** creates ticked items as issues, as you, in the board's project, and moves them into the next future sprint (or backlog if none exists);
   - **publish to Confluence:** pick a space and publish the retro as a page, with a real task list and `?at=N` timestamp links.
4. **Rovo Sprint Film Narrator (`rovo:agent`):** calls the `get-sprint-story` Forge action (`asUser()`) and answers strictly from real Jira sprint data, never inventing issues, counts, or timestamps. Every link jumps directly to `?sprintId=<ID>&at=<N>` on the locked `107.0 s` timeline (Flow `?at=0`, Blocker `?at=54`, Ship `?at=80`).

---

## Honest Breakdown: Data-Driven vs Fixed Pre-Rendered Video

This separates what changes with the judge's real Jira sprint from what is fixed in the pre-rendered videos.

| Layer / feature | Driven by the judge's real Jira sprint? | Behaviour |
|---|---|---|
| **Which pods carry Jira issues** | **Yes** | `issuePools()` binds your sprint's real issues onto 9 interactive pods in Flow (overflow packed round-robin, `0` on an empty sprint). |
| **Issue keys, titles, statuses, filters, and card writes** | **Yes** | Hover labels, `LushDrawer`, `/browse/<KEY>` targets, Comment, Flag/Unflag, and Pin to retro all run against your live sprint via `asUser()`. |
| **Storm rain, wetness, and mirage blocker card** | **Yes** | `computeSprintMetrics().storm.rainIntensity` scales foreground rain and wet sheen, and the mirage `"What went wrong"` card renders your real blocked/flagged issues (or *"Nothing blocked this sprint"*). |
| **Finale shipped counter, keys, and left-behind count** | **Yes** | The lantern-to-cathedral counter ticks up to your real shipped count, arrival lists real shipped keys, and `"M left behind"` reflects real carry-over. |
| **Retro action items, Jira issues, and Confluence page** | **Yes** | Proposed from your sprint plus Lush-pinned issues, edited by you, and written to your site as you (`asUser()`). |
| **Rovo answers, retro Markdown, and `?at=N` deep links** | **Yes** | `get-sprint-story` reads your live sprint and changelog (or last 14 days on Kanban-only sites) with timestamps aligned to the `107.0 s` timeline (`src/plateDurations.js`). |
| **World lengths** | **Fixed** | Each world runs for the exact length of its pre-rendered plate (`52.0 s` + `27.5 s` + `27.5 s` = `107.0 s`). |
| **The pre-rendered world videos** | **Fixed** | Cycles footage, lighting, lightning, and camera tracks (`*.track.json`) are pre-rendered so integrated GPUs (Intel HD 520) keep smooth frame pacing inside Forge's 100 MB resource limit. |

---

## How we built it

- **Atlassian Forge Custom UI** (`nodejs24.x`, `arm64`, React 18, Vite, Three.js `0.170.0`, `@react-three/fiber` `8.18.0`), registered as `global:fullPage` (`/sprint-film`) and `jira:projectPage`, serving `static/film/build` (`91.85 MiB`, under Forge's `95 MiB` cap).
- **Viewer permission isolation (`asUser()`):** every Jira and Confluence call in `src/index.js`, `src/jira.js`, and `src/retro.js` runs as the signed-in viewer, with no `asApp()` fallback. All writes (comments, flags, action items, Confluence pages) require explicit confirm clicks.
- **Per-user `@forge/kvs` caching:** cache keys are `sprint:<id>:<accountId>`, so sprint data never crosses permission boundaries.
- **Zero external egress (Runs on Atlassian eligible):** no `permissions.external` entries in `manifest.yml`. All videos, GLBs, audio, and 8 SIL OFL `.woff2` fonts are bundled locally.
- **Pre-rendered video with live overlays & physics** (`videoPlate.js`, `worldPlates.js`, `budBloom.js`, `interactCollision.js`, `finaleOverlay.js`): each world is a fullscreen video quad synced to `requestVideoFrameCallback` and its camera track, with per-vertex collision detection between hands, balcony rail, pods, and the storm mirage.
- **Integrated GPU (Intel HD 520) fluidity:** hides the outdoor world inside the gallery room (walk-in freeze `8.7 s -> 0.3 s`), skips establishing raycasts on plated worlds (Lush->Storm cut `0.9 s -> 0.1 s`), skins hand-collision checks with the skeleton's own bone matrices, and sets `<Canvas frameloop="never">` while the Retro panel shows the captured Finale last frame.
- **Rovo agent and action** (`manifest.yml`, `src/story.js`, `src/plateDurations.js`): `sprint-film-narrator` invokes `get-sprint-story` and returns timeline-matched `?at=N` deep links plus Confluence-ready retro Markdown.

---

## Challenges we ran into

- **Cinematic worlds on integrated laptop GPUs inside Forge's 100 MB limit:** real-time dense foliage crushed integrated GPUs. Moving each world to pre-rendered Cycles video, while keeping Jira pods, cards, rain, hands, and collision physics live, delivered both the look and smooth pacing at `91.85 MiB`.
- **Hands that touch moving pods and respect real geometry:** baked reach animations drifted when ride timing changed. Live per-frame reach and per-vertex collision against the real balcony rail, pods, and storm mirage eliminated clipping.
- **Writing back safely:** every Jira and Confluence write runs only on an explicit confirm click, as the viewer, with clear 401/403/404 errors.
- **Honest AI retro notes:** grounding the Narrator strictly in `get-sprint-story` output prevents invented issues, counts, or timestamps, including on Kanban-only or empty sites.

---

## Accomplishments we're proud of

- End-to-end real-sprint responsiveness covered by **371 automated tests** (`166/166` targeted core + utility/Forge/Rovo/docs suites passing, `367/371` full suite): real Jira issues map to pods, cards, filters, mirage blockers, and Finale shipped counts; empty sprints play an honest film.
- A retro that closes the loop inside Jira: watch the sprint, comment/flag/pin tickets directly in Lush, send action items to the next sprint, and publish the retro to Confluence.
- Permission-isolated (`asUser()` plus per-user `@forge/kvs`), zero-egress, **Runs on Atlassian** eligible Forge Custom UI + Rovo Narrator.

---

## What's next (`TODO` before final submission)

- Production deploy (`v2.4.0`, `Runs on Atlassian: true`) is live. Remaining before final submission: paste the Developer Console **Sharing** install link and the public YouTube demo URL above.
- `TODO`: delete all 5 private prereleases (`lush-scene-1`, `lush-kit-b`, `lush-chunks-b`, `storm-src-1`, `final-plates-1`) before ever making the repo public.
---

## Full AI-Use & Asset Attribution Disclosure

*Kept in sync with `assets/AI-USE.md` and `assets/CREDITS.md`.*

### assets/AI-USE.md

```text
# AI-generated art log

One line per set: date | tool / model | input | output.

- 2026-11-20 | Gemini (owner) | assets/style-src/giant/view-1..6 | giant/{pencil,looney,vangogh,anime}
- 2026-11-20 | Antigravity image-generator / gemini-3.1-flash-image (agy) | assets/style-src/cathedral/view-1.png | assets/style-src/cathedral/test-anime-view-1.png
- 2026-11-20 | Antigravity image-generator / gemini-3.1-flash-image (agy) | assets/style-src/cathedral/view-1..6 | cathedral/{pencil,looney,vangogh,anime}
- 2026-11-21 | Antigravity image-generator / gemini-3.1-flash-image (agy) | assets/style-src/cathedral/view-1..6 | cathedral/pencil (redo, bold graphite + watercolour)
- 2026-11-21 | Antigravity image-generator + Tripo CLI v3.1 (public, 25 cr) | concept/giant-34.jpg -> assets/concepts/house/concept-{1,2}.png | assets/tripo/balcony-v1.glb -> static/film/public/models/balcony.glb
- 2026-11-21 | Antigravity image-generator + Tripo CLI v3.1 (public, 25 cr) | assets/concepts/trees/concept-{1,2,3}.png | assets/tripo/hero-tree-1-v1.glb -> static/film/public/models/hero-tree-1.glb
- 2026-11-21 | Tripo CLI v3.1 (public, 25 cr) | assets/concepts/trees/concept-3.png | static/film/public/models/hero-tree-2.glb
- 2026-11-21 | Antigravity image-generator / gemini-3.1-flash-image (agy) | concept/giant-34.jpg | assets/concepts/hands/concept-{1-neutral,2-reach}.png
- 2026-11-21 | Tripo CLI v3.1 (public, 25 cr, final 100/100) | assets/concepts/hands/concept-1-neutral.png | assets/concepts/hands/hands-unrigged.glb (14,499 tris, for rigger Blender rig)
- 2026-11-21 | Antigravity image-generator / gemini-3.1-flash-image (agy) | opening painting concepts (ink-a/b/c, sumi, blot-1/2/3, painted-1/2/3) | assets/opening-concepts/painted-3.jpg -> static/film/public/textures/opening-painting.jpg (1920x1080, owner pick)
- 2026-11-21 | Antigravity image-generator / gemini-3.1-flash-image (agy) | alien flora concept sheets | assets/flora-concepts/alien-flora-{sheet,scale}.jpg + ref-{spiral-arch-stalk,gill-canopy-spire}.png
```

### assets/CREDITS.md (Summary Synced)

- **First-Person Hands & Motion Capture:**
  - **"FREE GameReady [FPS Female Arms]"** by **BAMEN** (https://sketchfab.com/3d-models/free-gameready-fps-female-arms-007f5dd998ad4376943ed6fb3dfa2e15), CC BY 4.0, modified.
  - **"hand"** by **kevinruiz** (https://sketchfab.com/3d-models/hand-a43c9c9059b24e2aa4af08d1a76f0916), CC BY 4.0, modified (skin-detail transfer source).
  - **"Right Hand 3D Scan"** by **Laser Design** (https://sketchfab.com/3d-models/right-hand-3d-scan-b5539ef0a3214c62bc38e18707e64a4b), CC BY 4.0.
  - **"Man's Arm (No Texture)"** by **Arkify 3D** (https://sketchfab.com/3d-models/mans-arm-no-texture-fa5ed53f69344d4da664d6e613f89f9f), CC BY 4.0.
  - **DFKI Hand-Embodiment Motion Capture** by **DFKI**, CC BY 4.0, modified (finger pose markers).
  - **MakeHuman / MPFB2 Base Mesh** (`base.obj`) by **MakeHuman Team**, CC0 1.0 (runtime `hands.glb`).
- **World Sound (ElevenLabs & Freesound CC0 1.0):**
  - Generated for this film with **ElevenLabs sound effects** (owner picks, 2026-12-22): `lush-forest.mp3`, `lush-pad-1.mp3`, `storm-rain.mp3`, `storm-wind.mp3`, `storm-thunder.mp3`, `storm-disperse.mp3`, `finale-sea.mp3`, `finale-splash.mp3`, `finale-lights.mp3`, `finale-trail.mp3`, `finale-bell.mp3`, `finale-lap.mp3`.
  - Supporting Freesound CC0 1.0 ambience recordings (Nox_Sound, Borgory, Alex_hears_things, James.Keeble, ZoshP, Garuda1982, rifualk, florianreichelt, esh9419, kyles, DasWaff, LukaCafuka).
- **Storm World Sketchfab Ruins Scans (CC BY 4.0, all modified, `assets/atelier-storm/CREDITS-sketchfab.txt`):**
  - *"Dirty stones pile"* by **matousekfoto** (https://sketchfab.com/3d-models/dirty-stones-pile-893e64e62f414b439672a8770dd2869d)
  - *"Quarry House Debris Scan"* by **CommonSpence** (https://sketchfab.com/3d-models/quarry-house-debris-scan-9593c93b0b7f4c3595f267aad5f1098c)
  - *"Rubble Pile - Photoscan (Optimized)"* by **Coozy** (https://sketchfab.com/3d-models/rubble-pile-photoscan-optimized-5986d1487d9443b883d67b121c2c903c)
  - *"Dirt brick pile"* by **axonite** (https://sketchfab.com/3d-models/dirt-brick-pile-5a35d7918bb04a1bb21043b1915c0413)
  - *"Broken ancient greek column - debris"* by **Samuel F. Angrick-Johanns (Oneironauticus)** (https://sketchfab.com/3d-models/broken-ancient-greek-column-debris-1ad492ad20164a108d6d37c83adba223)
  - *"Collapsed Gothic Chapel Ruin"* by **Pigcraft** (https://sketchfab.com/3d-models/collapsed-gothic-chapel-ruin-993a5bada2bd4f34846051f497eb38b3)
  - *"Ruined Stone Bridge, Broken Arch"* by **Pigcraft** (https://sketchfab.com/3d-models/ruined-stone-bridge-broken-arch-57fa861b90ff4793bccf7930a43c8bd0)
  - *"Ruined Aqueduct Arches Segment"* by **Pigcraft** (https://sketchfab.com/3d-models/ruined-aqueduct-arches-segment-4944acabd2c44767a03ba2620891393b)
- **Animated VAT Creatures (`CREDITS.md` & `CreditsModal.jsx`):** Flying Eagle by Google Data Arts Team (CC BY 4.0); Gerenuk by Aziz.Sisi.Akafomo (CC BY 4.0); Frill-necked hopper by stellvrprod (CC BY 4.0); Cigüeña blanca by @x_y_es (CC BY 4.0); Manta Ray by megan.favaro (CC BY 4.0); Simple Jellyfish by RickStikkelorum (CC BY 4.0); Lowpoly Firefly by Caledhril (CC BY 4.0); Snail Monster by CR!STALLL (CC BY 4.0); Deer by Quaternius (CC0 1.0).
- **Poly Haven & ambientCG (CC0 1.0):** HDRIs (`quarry_cloudy`, `cedar_bridge`), `fern_02`, ground sets (`leafy_grass`, `grass_ground`, `snow_02`, `aerial_sand`, `damp_beach_sand`, `Grass004`), Storm stone/ground scans (`PavingStones138`, `Ground109`, `Rocks011`, `Bricks108A`, `Bricks113A`, `Bricks100`, `Rock064`), and Quaternius Stylized Nature MegaKit (CC0 1.0).
- **Public Domain / Reference Media:** NOAA / NWS *Lightning in Dallas (2015)* (`Lightning_in_Dallas_2015.jpg`, Public Domain).
- **Shader & Code Notices (MIT):** David Hoskins sin-free hash (`static/film/src/film/style.js`, MIT License) and `glsl-studies` (MIT License notice).
- **Self-Hosted Fonts (SIL OFL 1.1, `static/film/public/fonts/`):** Caveat, Cinzel, Cormorant Garamond, Cormorant SC, IM Fell English, IM Fell English SC, Marcellus, Spectral.
