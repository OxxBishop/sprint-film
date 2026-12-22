# Sprint Film

An Atlassian Forge Custom UI interactive 3D sprint retrospective film and Rovo Narrator app for Jira Software (Codegeist 2026). Every real Jira sprint drives a `107.0 s` journey across three worlds: **Flow** (Lush), **Blocked** (Storm Mirage), and **Finale** (Ship), using pre-rendered Cycles world plates with live interactive Three.js Jira overlays and zero external egress (**Runs on Atlassian** eligible).

## Repo Layout

- `manifest.yml`: Forge modules (`global:fullPage`, `jira:projectPage`, `rovo:agent`, `action`, `function`, `resources: main`).
- `src/`: Forge backend resolvers (`index.js`, `jira.js`, `story.js`, `retro.js`, `plateDurations.js`).
- `static/film/`: React 18 + `@react-three/fiber` + Three.js (`0.170.0`) Custom UI frontend (`vite.config.js` with `base: './'`).
- `static/film/public/`: Self-hosted GLB models, camera/overlay tracks, audio, rain atlases, and SIL OFL fonts (zero external CDN requests). Note: large pre-rendered `.mp4` plates (`lush.mp4`, `mirage_storm.mp4`, `finale_cut.mp4`, `opening-melt.mp4`) are bundled into the deployed Forge app (`v2.4.0`, `91.85 MiB` total).
- `docs/DEVPOST.md`: Submission overview, judge setup, honest data-driven vs fixed breakdown, and AI-use/asset disclosures.
- `CREDITS.md`, `assets/CREDITS.md`, `assets/AI-USE.md`: Full third-party asset attributions and AI-assisted art log.
- `LICENSE`: MIT License.

## Judge / Testing Notes

- Open **Sprint Film** from a Jira Scrum project sidebar (**Sprint Film** or **More -> Sprint Film**) or from the installed full-page route (`/apps/full-page/<installId>/sprint-film`).
- On a brand-new site with no started sprints yet, Sprint Film automatically plays the built-in sample sprint (`DEMO Sprint 14`).
- On a brand-new Atlassian site, Rovo chat can take a while to appear after provisioning. Sprint Film works fully without Rovo.

## Development & Verification

```bash
# Install root dependencies and run Forge manifest lint
npm install
forge lint

# Install frontend dependencies and build Custom UI bundle
cd static/film && npm install && npm run build
```

## Security & Permissions

- Every Jira and Confluence read/write executes as the signed-in viewer (`asUser()`), with no `asApp()` fallback.
- Writes (comments, flags, action-item issues, Confluence retro pages) only run on explicit user confirmation clicks.
- Per-user `@forge/kvs` caching keeps sprint data isolated per viewer account.
- Zero external egress (`permissions.external` is absent from `manifest.yml`).
