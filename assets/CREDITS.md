# Asset & Third-Party Credits

Concept art in `concept/` and restyled reference views in `assets/style-src/` are AI-generated (Gemini); see `concept/README.md` and `assets/AI-USE.md`.
The giant tortoise, cathedral, and Storm ruin kitbash hero meshes include Tripo-generated meshes (logged in `assets/AI-USE.md`).

---

## First-Person Hands & Motion Capture Sources

| Asset | Author | Licence | Source | Status / Modifications |
|---|---|---|---|---|
| **FREE GameReady [FPS Female Arms]** (`assets/hands-src/fps-female-arms/`) | BAMEN | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | https://sketchfab.com/3d-models/free-gameready-fps-female-arms-007f5dd998ad4376943ed6fb3dfa2e15 | Prototype rig/lookdev base (v5–v10); modified. Being evaluated/superseded by scanned hand meshes below (`TODO`: note final status once final hands GLB locks). |
| **hand** (`assets/hands-src/candidate-c/`) | kevinruiz | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | https://sketchfab.com/3d-models/hand-a43c9c9059b24e2aa4af08d1a76f0916 | Used as skin-detail transfer source for first-person hands; modified. |
| **Right Hand 3D Scan** (`assets/hands-src/scan-laserdesign/`) | Laser Design | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | https://sketchfab.com/3d-models/right-hand-3d-scan-b5539ef0a3214c62bc38e18707e64a4b | Downloaded unmodified via Sketchfab API (`b5539ef0a3214c62bc38e18707e64a4b`); source scan for scanned hands WIP (`TODO`: note modifications once rigged). |
| **Man's Arm (No Texture)** (`assets/hands-src/scan-arkify/`) | Arkify 3D | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | https://sketchfab.com/3d-models/mans-arm-no-texture-fa5ed53f69344d4da664d6e613f89f9f | Downloaded unmodified via Sketchfab API (`fa5ed53f69344d4da664d6e613f89f9f`); forearm scan source for scanned hands WIP (`TODO`: note modifications once rigged). |
| **DFKI Hand-Embodiment Motion Capture** (`tools/blender/hands_fps/dfki_*.py`) | DFKI | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | Used for real human finger pose angles (`dfki_frames.json`, `dfki_angles.json`) | Extracted finger marker frames in hand-local coordinates; modified. |
| **MakeHuman / MPFB2 Base Mesh** (`static/film/public/models/hands.glb`) | MakeHuman Team | CC0 1.0 Universal (https://github.com/makehumancommunity/mpfb2/blob/master/LICENSE.md) | https://github.com/makehumancommunity/mpfb2/blob/master/src/mpfb/data/3dobjs/base.obj | Extracted pure-quad left hand & wrist, mirrored to L+R pair, added coat sleeves (`#39465c`), cuffs (`#ddd2be`), upper arms/elbows, Cycles AO, 50-bone armature, and 24 clips (`KHR_mesh_quantization` only). |

---

## Storm World Sketchfab Ruins Scans (CC BY 4.0)

Source attribution file: `assets/atelier-storm/CREDITS-sketchfab.txt` (used in `tools/atelier/storm_build4.py` for Storm plate environment kitbashing; all modified).

- **"Dirty stones pile"** by **matousekfoto**: https://sketchfab.com/3d-models/dirty-stones-pile-893e64e62f414b439672a8770dd2869d: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Quarry House Debris Scan"** by **CommonSpence**: https://sketchfab.com/3d-models/quarry-house-debris-scan-9593c93b0b7f4c3595f267aad5f1098c: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Rubble Pile - Photoscan (Optimized)"** by **Coozy**: https://sketchfab.com/3d-models/rubble-pile-photoscan-optimized-5986d1487d9443b883d67b121c2c903c: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Dirt brick pile"** by **axonite**: https://sketchfab.com/3d-models/dirt-brick-pile-5a35d7918bb04a1bb21043b1915c0413: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Broken ancient greek column - debris"** by **Samuel F. Angrick-Johanns (Oneironauticus)**: https://sketchfab.com/3d-models/broken-ancient-greek-column-debris-1ad492ad20164a108d6d37c83adba223: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Collapsed Gothic Chapel Ruin"** by **Pigcraft**: https://sketchfab.com/3d-models/collapsed-gothic-chapel-ruin-993a5bada2bd4f34846051f497eb38b3: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Ruined Stone Bridge, Broken Arch"** by **Pigcraft**: https://sketchfab.com/3d-models/ruined-stone-bridge-broken-arch-57fa861b90ff4793bccf7930a43c8bd0: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.
- **"Ruined Aqueduct Arches Segment"** by **Pigcraft**: https://sketchfab.com/3d-models/ruined-aqueduct-arches-segment-4944acabd2c44767a03ba2620891393b: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), via Sketchfab, modified.

---

## Animated Creature Models (Baked to Float16 VAT)

Also surfaced in-app via the Credits modal (`static/film/src/CreditsModal.jsx`) and root `CREDITS.md`.

### CC BY 4.0 Attributions
- **Flying Eagle** by **Google Data Arts Team** ("3 Dreams of Black" / ROME): https://poly.pizza/m/Ug45M2A4Vv: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Baked to float16 VAT (`models/creatures/eagle-fly.*`), modified.
- **Gerenuk** by **Aziz.Sisi.Akafomo** (https://sketchfab.com/Aziz.Sisi.Akafomo): https://sketchfab.com/3d-models/gerenuk-c2332e68ddb647a1a693a98c5d7b57ec: CC BY 4.0. Baked to float16 VAT (`models/creatures/gerenuk.*`), modified.
- **Frill-necked hopper** by **stellvrprod** (https://sketchfab.com/stellvrprod): https://sketchfab.com/3d-models/frill-necked-hopper-cd67be4be46940a1850d45ccc06c3d24: CC BY 4.0. Baked to float16 VAT (`models/creatures/frill-hopper.*`), modified.
- **Cigüeña blanca, animada, low poly** by **@x_y_es** (https://sketchfab.com/estadisticas): https://sketchfab.com/3d-models/ciguena-blanca-animada-low-poly-5d23f5626f324b8bb8cd634c90a8de8d: CC BY 4.0. Baked to float16 VAT (`models/creatures/stork.*`), modified.
- **Manta Ray** by **megan.favaro** (https://sketchfab.com/megan.favaro): https://sketchfab.com/3d-models/manta-ray-3c017fe13dee4af1bc70e29d686dbef8: CC BY 4.0. Baked to float16 VAT (`models/creatures/manta-swim.*`), modified.
- **Simple Jellyfish** by **RickStikkelorum** (https://sketchfab.com/ricksticky): https://sketchfab.com/3d-models/simple-jellyfish-f77876d8297846eeb23c4ad82dbebb97: CC BY 4.0. Baked to float16 VAT (`models/creatures/jellyfish.*`), modified.
- **Lowpoly Firefly** by **Caledhril** (https://sketchfab.com/caledhril_01): https://sketchfab.com/3d-models/lowpoly-firefly-5effa6605b5545f2915da8b8fff8fa48: CC BY 4.0. Baked to float16 VAT (`models/creatures/firefly-idle.*`, `models/creatures/firefly-fly.*`), modified.
- **Snail Monster** by **CR!STALLL** (https://sketchfab.com/CR1STALLL): https://sketchfab.com/3d-models/snail-monster-9b2f3909004a4d81ba1806578e7d1ce3: CC BY 4.0. Baked to float16 VAT (`models/creatures/snail-idle.*`, `models/creatures/snail-run.*`), modified.

### CC0 1.0 Models
- **Deer** by **Quaternius**: https://poly.pizza/m/T6Cs7tmMHJ: CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). Baked to float16 VAT (`models/creatures/deer-eating.*`, `models/creatures/deer-gallop.*`).

---

## Poly Haven & ambientCG Environments, HDRIs, Ground & Foliage (CC0 1.0)

Poly Haven licence: https://polyhaven.com/license ; ambientCG licence: https://docs.ambientcg.com/license/ (both CC0 1.0 Public Domain; credited for transparency).

### Poly Haven HDRIs & 3D Foliage
| Asset | Author | Licence | Source | Usage |
|---|---|---|---|---|
| `quarry_cloudy` (HDRI) | Poly Haven | CC0 1.0 | https://polyhaven.com/a/quarry_cloudy | Storm plate Cycles environment lighting |
| `cedar_bridge` (HDRI) | Poly Haven | CC0 1.0 | https://polyhaven.com/a/cedar_bridge | Lush plate Cycles environment lighting |
| `fern_02` (glTF 1k + diff/nor_gl/arm textures) | Poly Haven | CC0 1.0 | https://polyhaven.com/a/fern_02 | Lush vegetation |

### Ground & Stone PBR Textures
| Usage / Folder | Material | Author | Licence | Source |
|---|---|---|---|---|
| `static/film/public/textures/ground/meadow/` | Leafy Grass (`leafy_grass`) | Charlotte Baglioni (Poly Haven) | CC0 1.0 | https://polyhaven.com/a/leafy_grass |
| `static/film/public/textures/ground/pencil/` | Grass Ground (`grass_ground`) | Charlotte Baglioni (Poly Haven) | CC0 1.0 | https://polyhaven.com/a/grass_ground |
| `static/film/public/textures/ground/blocker/` | Snow 02 (`snow_02`) | Rob Tuytel (Poly Haven) | CC0 1.0 | https://polyhaven.com/a/snow_02 |
| `static/film/public/textures/ground/looney/` | Aerial Sand (`aerial_sand`) | Rob Tuytel (Poly Haven) | CC0 1.0 | https://polyhaven.com/a/aerial_sand |
| `static/film/public/textures/ground/dawn/` | Damp Beach Sand (`damp_beach_sand`) | Dimitrios Savva (Poly Haven) | CC0 1.0 | https://polyhaven.com/a/damp_beach_sand |
| `static/film/public/textures/ground/crunch/` | `Grass004` | ambientCG | CC0 1.0 | https://ambientcg.com/a/Grass004 |
| Storm Blender scene (`tools/atelier/storm_build4.py`) | `PavingStones138`, `Ground109`, `Rocks011`, `Bricks108A`, `Bricks113A`, `Bricks100`, `Rock064` | ambientCG | CC0 1.0 | https://ambientcg.com/ |

Modifications (runtime ground textures): 2K JPG downloads were re-encoded as JPEG quality 88 (roughness as greyscale) to cut bundle size from ~68 MB to ~22 MB; no other edits.

### Quaternius Vegetation (CC0 1.0)
| Asset | Author | Licence | Source |
|---|---|---|---|
| Stylized Nature MegaKit (Standard): `TwistedTree_1-5`, `CommonTree_1-5`, `Bush_Common`, `Bush_Common_Flowers`, `Grass_*`, `Fern_1`, `Clover_*`, `Plant_1_Big`, `Plant_7_Big`, `Flower_3/4_Group` and textures | Quaternius | CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/) | https://opengameart.org/content/stylized-nature-megakit / https://quaternius.itch.io/stylized-nature-megakit |

Modifications: `Leaves_TwistedTree_C_DARKGREEN.png` is a red-to-dark-green recolour (same alpha) of Quaternius' `Leaves_TwistedTree_C.png`.

---

## Public Domain & Reference Media (Storm Lightning)

| Asset | Author / Source | Licence | Status |
|---|---|---|---|
| **Lightning in Dallas (2015)** (`Lightning_in_Dallas_2015.jpg`) | NOAA / National Weather Service | Public Domain (US Federal Government work) | Reference / Storm lightning bolt study |
| Wikimedia Commons lightning video clips | Wikimedia Commons contributors | `TODO` (verify exact file URL, author, and licence if any clip is composited into the final Storm plate) | `TODO`: not bundled in current repo build |

---

## Shaders & Open-Source Code Notices

- **David Hoskins: Sin-free Hash ("Hash without Sine")**
  - Used in `static/film/src/film/style.js` for deterministic per-cell randomness without sine artifacts.
  - Licence: **MIT License** (Copyright (c) 2014 David Hoskins, https://www.shadertoy.com/view/4djSRW).
- **`glsl-studies` (Shader Reference & Study Utilities)**
  - Licence: **MIT License**: retained notice for GLSL noise/lighting study patterns referenced during shader development.
- **Runtime Libraries:** Three.js (`0.170.0`, MIT), React (`18`, MIT), `@react-three/fiber` (`8.18.0`, MIT), `@react-three/postprocessing` / `postprocessing` (MIT), `three-mesh-bvh` (MIT), Atlassian Forge SDK (`@forge/api`, `@forge/bridge`, `@forge/kvs`, `@forge/resolver`).

---

## World Sound (Freesound, CC0 1.0)

Storm and sea ambience in `static/film/public/sfx/world/`, edited from the recordings below. The Lush forest bed (`lush-forest.mp3`) and its soft footstep (`lush-pad-1.mp3`) were generated for this film with ElevenLabs sound effects (owner pick, 2026-12-22). So were the Storm and Finale sets (owner approved, 2026-12-22): `storm-rain`, `storm-wind`, `storm-thunder`, `storm-disperse`, `finale-sea`, `finale-splash`, `finale-lights`, `finale-trail`, `finale-bell` and `finale-lap`.

| Freesound ID | Author | Licence |
|---|---|---|
| [570492](https://freesound.org/s/570492/) | Nox_Sound | CC0 1.0 |
| [751473](https://freesound.org/s/751473/) | Borgory | CC0 1.0 |
| [636844](https://freesound.org/s/636844/) | Alex_hears_things | CC0 1.0 |
| [419311](https://freesound.org/s/419311/) | James.Keeble | CC0 1.0 |
| [552006](https://freesound.org/s/552006/) | ZoshP | CC0 1.0 |
| [624737](https://freesound.org/s/624737/) | Garuda1982 | CC0 1.0 |
| [648475](https://freesound.org/s/648475/) | rifualk | CC0 1.0 |
| [459981](https://freesound.org/s/459981/) | florianreichelt | CC0 1.0 |
| [417797](https://freesound.org/s/417797/) | esh9419 | CC0 1.0 |
| [452570](https://freesound.org/s/452570/) | kyles | CC0 1.0 |
| [721601](https://freesound.org/s/721601/) | DasWaff | CC0 1.0 |
| [854010](https://freesound.org/s/854010/) | LukaCafuka | CC0 1.0 |

---

## Self-Hosted Typography (SIL Open Font License 1.1)

All fonts are bundled locally under `static/film/public/fonts/` (zero external `fonts.googleapis.com` / `fonts.gstatic.com` requests) to preserve Forge zero-egress compliance:

| File | Font Family | Licence |
|---|---|---|
| `caveat-600.woff2` | Caveat (600) | SIL Open Font License 1.1 |
| `cinzel-500.woff2` | Cinzel (500) | SIL Open Font License 1.1 |
| `cormorant-garamond-500-italic.woff2` | Cormorant Garamond (500 Italic) | SIL Open Font License 1.1 |
| `cormorant-sc-600.woff2` | Cormorant SC (600) | SIL Open Font License 1.1 |
| `im-fell-english-400.woff2` | IM Fell English (400) | SIL Open Font License 1.1 |
| `im-fell-english-sc-400.woff2` | IM Fell English SC (400) | SIL Open Font License 1.1 |
| `marcellus-400.woff2` | Marcellus (400) | SIL Open Font License 1.1 |
| `spectral-500.woff2` | Spectral (500) | SIL Open Font License 1.1 |
