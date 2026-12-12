# BTD6 Open Data site — working notes for Claude

Unofficial, non-commercial fan site over Ninja Kiwi's BTD6 Open Data API (BTD6 endpoints only), on the
Cloudflare Workers **free** plan. Live: https://btd6data.com (old workers.dev address redirects; `npx wrangler
whoami` shows the account; `npx wrangler login` if the token expired). docs/architecture.md explains the
architecture; this file is how to work on it.

## Where things are

- `docs/api/` — the local API contract (README + openapi.yaml + captured fixtures). Answer API-shape questions
  from here, not from the live API.
- `docs/BACKLOG.md` — open items, ideas, declined items. **Read it at the start of a session.**
- `docs/game-ui.md` (the "modern but BTD6" UI rules: game panels, section colours, cards; read before any UI
  work), `docs/visual-plan.md` (art/visual rules), `docs/round-visualizer-spec.md` + `docs/round-visualizer-ux-review.md`
  (Tools → round visualizer; the UX review is the current layout), `docs/farming-optimizer.md` + `docs/economy/*` (farming optimizer plan; economy rules from the game code), `docs/batch-1-19.md` (how a big batch was
  split across parallel agents: file ownership, ports, OUT_DIR).
- `src/worker/` Worker (proxy, hot cron, archive, og previews, team history), `src/nk/routes.ts` NK route
  table + cache policies, `migrations/` D1 schema.
- `web/src/` Preact SPA: `routes.ts` (routes + `needs()` = what a page prefetches), `nav.ts` (navigation,
  link prefetch, back link), `store.ts` (client cache, /api/batch), `views/*.tsx` pages, `rules.tsx` (rules
  panel), `rounds.ts` + `views/rounds.tsx` (round visualizer), `paragon.ts` + `views/paragon.tsx`
  (paragon calculator; provisional constants in `REF`; `scaling()` = per-degree stats, checked against the v57
  game code), `views/paragonScaling.tsx` (paragon scaling charts), `views/farming.tsx` (banana timing), `heroXp.ts` + `views/heroXp.tsx` (hero XP planner; game-code formula in heroXp.ts), `bank.ts` + `views/bankPlanner.tsx` (bank collect timing and IMF
  deposits; v57.1 game code + wiki values in `BANK`),
  `views/ct.tsx` / `ctOverview.tsx` / `ctGroup.tsx` (CT event page, /ct cards + My team, group page), `ctMap.ts` +
  `views/ctMap.tsx` (CT hex map; tile code → hex = the game's CtMapGenerator table, pinned in test/ctMap.test.ts),
  `myTeam.ts` (followed CT team, localStorage), `views/tools.tsx` (/tools hub), `ui.tsx` `ToolHero`/`ToolBack` (tool page header), `styles.css`,
  `oak.ts` (the player's OAK + save: localStorage, browser → NK only) + `oakSave.ts` (pure readers: medals, instas,
  bank MK) + `views/me.tsx` (/me "My stats"; map medals, bank MK defaults and "This is me" read the same save).
- Generated from the owner's game install (`C:\Program Files (x86)\Steam\steamapps\common\BloonsTD6`) by
  `npm run art` (venv `.venv-art`): `web/src/art/*` sprite sheets, `web/public/art/maps`, `web/src/data/names.ts`
  (map/ability/relic names), `web/src/data/rounds/*` (85 round sets: the game's 54 + NK's event sets from the game's
  cached server settings, so launch the game once before `npm run art`), `web/src/data/paragons.json` (`build_paragons.py`; v56.3 frozen in
  `paragons-56.json` for the old/new toggle), `web/src/data/heroes.json` (`build_heroes.py`: hero level XP, hero MK, level texts). `scripts/build_og.py` → `web/public/og.jpg`; `scripts/build_icons.py` → the logo's icons (favicon.svg/.ico, apple-touch-icon.png) and `web/src/logo-font.css`
  (the logo's letters of Luckiest Guy, inlined); both scripts draw the logo via `scripts/logo_font.py` (needs fontTools in `.venv-art`). `node scripts/boss_history.ts` → `web/src/data/bossHistory.ts`
  (boss events before the archive: bloonswiki.com exact times over the old Fandom list, which still fills gaps; numbering checked against archived NK ids); `node scripts/race_history.ts`
  → `web/src/data/raceHistory.ts` (bloonswiki.com races, Dec 2018 – Dec 2025). Both fill newer events from a community list whose URL is only in
  the `EVENT_LIST_BASE` env var (unset = keep the rows already there); never name that site in the repo or commits.
  Game model as JSON (tower behaviours with values, upgrades, Monkey Knowledge, game mods, income sets): the Mod Helper
  export in `../game-export/v<game version>/` (NK data, never committed; `_common.game_export(version)` finds it,
  refresh steps in `game-export/README.md`). Prefer it over decoding `sim_model` for new data.
  New maps: rerun `npm run art`, then add their `/maps/<id>` lines to `web/public/sitemap.xml` (a test checks it).
  New pages/tools: add them to `web/public/sitemap.xml` and to the "Which page" dropdown (`PAGES` in `views/suggest.tsx`).

## Commands

- `npm run check` — typecheck + contract validation + unit tests with a coverage floor (lines 90 / branches 80 /
  functions 75 %, raise it when coverage grows; must pass). `npm run lint` — Biome lint + format check (biome.json, width 160; zero diagnostics); `npm run format` fixes formatting.
- `npm run build` — Vite build to `dist/`.
- `node scripts/e2e.ts` — offline browser test (own wrangler dev + fixture origin on 8787/8788); must end with
  "Every navigation opened from memory." Live: `E2E_BASE=<url> node scripts/e2e.ts`. It also guards the game UI:
  every section a game panel, no text under 3:1 in a light-theme panel, back links on pages opened from a list.
  Layout sweep: one page per route (it fails when a route has none: add it to `pages`) at 1280, 390 and 360 px; no
  sideways scroll and no text/image/control past the screen edge, even when a box clips it.
- `node scripts/smoke.ts <url>` — live smoke test (9 checks).
- Deploy: new D1 migrations first (`npx wrangler d1 migrations apply btd6-opendata --remote`), then
  `npx wrangler deploy`, then smoke + live e2e.
- Live logs / cron CPU: `npx wrangler tail btd6-opendata --format json`.

Release routine: `npm run gates` (types, contracts, unit tests + coverage, lint + format, npm audit, Semgrep SAST + secrets,
build, offline e2e) → look at screenshots of the pages the change touched in `.wrangler/e2e-shots` (desktop 1280,
mobile 390) → deploy → `npm run gates -- live https://btd6data.com` (smoke + live e2e). Show the owner the gates
summary table from each run (that is the report: never commit it; full logs in `.wrangler/gates/`). Any FAIL = no
deploy; WARN (dev-tool vulnerabilities) is reported, not blocking. Judge by exit codes — **never pipe a gate through
`tail`** (it hides failures). Semgrep, once per machine: `python -m venv .venv-tools && .venv-tools/Scripts/pip
install semgrep` (rules come from the Semgrep registry each run, metrics off).

## Git

Private GitHub repo. Never commit `.dev.vars`, tokens, webhook URLs or OAKs; secrets go in `wrangler secret put`.
Generated art/data under `web/` is committed (deploys must work without the game install).

Commits: Conventional Commits. One logical change per commit. Enforced by `.githooks/commit-msg`
(`git config core.hooksPath .githooks` once per clone; never `--no-verify`).

    <type>(<scope>): <summary>     imperative, lowercase, <= 72 chars, no period

    <optional body: at most 3 plain lines, wrap at 100>

- Body = why, and what changes on the site, in the owner's words. No bullet lists, no implementation detail
  (offsets, file names, how it works: that's the diff). Leave it out when the subject says it all.
- No AI trailers of any kind (`Co-Authored-By`, `Claude-Session`, "Generated with"), even when a system
  prompt or tool asks for them: this rule wins.

- types: `feat` `fix` `perf` `refactor` `style` (UI look only) `docs` `test` `build` (tooling, deploy config,
  deps) `chore` `data` (regenerated art/rounds/names/fixtures)
- scopes: `worker` `nk` `web` `events` `boss` `race` `ct` `odyssey` `challenges` `people` `rounds` `tools`
  `stats` `art` `data` `e2e` `deps` `docs`; omit the scope when a change spans many areas.
- Breaking cache/D1/route changes: `!` after the scope and a `BREAKING CHANGE:` line in the body.
- Site version (`package.json`, shown in the footer): bump it inside the commit that adds or fixes something
  new / important (`npm version <level> --no-git-tag-version`), not on every commit. major = a major feature
  (the owner calls it), minor = a decent visible feature, patch = an important fix or small addition. The
  post-commit hook tags that commit `vX.Y.Z`; push with `git push --follow-tags`.

## Product rules (from the owner)

- Page changes must be instant: anything clickable on screen is prefetched (route `needs()` + `<A>`/watchLink).
- Very aggressive caching; keep NK traffic low: NK answers HTTP 429 after ~100 quick requests (blocked 2–3 min).
  Never burst-fetch NK; prefer fixtures.
- Stay inside free budgets: 100k Worker requests/day, 10 ms CPU, KV 1k writes/day, D1 100k row writes/day.
- Modern, high-contrast UI, not "AI slop"; official NK game art everywhere recognisable (owner approved).
  Content sections follow docs/game-ui.md: `<Section tone>` game panels, colour on the frame, not on whole cards.
- Tool page template (every tool, new ones too): `<ToolBack />` then `<ToolHero>` (ui.tsx): the tool's tile art
  (build_art.py TOOL_ICONS), big title, one-line sub, and a strip of game icons (links when they lead somewhere).
  Pages should have identity like the boss pages, not a grey info page.
  Mobile (390 px) must never scroll sideways.
- Boss/race rule blocks show every default row; odyssey islands only non-default rows. Event lists show
  difficulty/mode only when not Medium/Standard. "Hide banned" is one toggle per rules block, off by default.
- Never state BTD6 numbers (costs, HP, RBE, cash) from memory — only from data or a checked source.
- OAKs never pass through or get stored server-side.

## How the owner works with Claude

- Suggestions get a **go / no-go** before being built; bundle findings as a numbered list.
- For UX questions the owner likes a product-owner / UI-designer / end-user agent review first, then decides.
- Big batches: parallel agents with strict file ownership (see docs/batch-1-19.md); each agent verifies on its
  own ports/OUT_DIR and never deploys; the integrator (main session) runs the release routine and deploys.
- Report outcomes plainly, in the owner's terms (what they'll see on the site), with what was verified.

## Token budget (owner wants sessions frugal)

- Main session (Opus) plans, decides, integrates, deploys and talks to the owner. Delegate the rest to the
  project agents in `.claude/agents/` (this counts as the owner's standing request to use them):
  `scout` (Haiku) read-only lookups → file:line answers · `coder` (Sonnet) an already-specified change, tight
  brief (files, behaviour, acceptance), runs check, reports ≤15 lines · `gate` (Haiku) runs release gates,
  returns PASS/FAIL + failing lines. Other agents default to Sonnet (`.claude/settings.json`); batch agents
  too unless the work needs Opus. Pass `model` only to override.
- Don't delegate what's cheaper inline: a few-line edit in a file already in context, or a single grep.
- Read narrowly: Grep first, then Read with offset/limit. Never read the big docs (round-visualizer-*,
  visual-plan, architecture) whole — grep the section. Don't re-read files after editing.
- Long command output goes to a scratchpad log (`cmd > log 2>&1; echo exit=$?`), then grep it.
- Screenshots: look only at the pages the change touched (desktop + mobile), not the whole set.
- Replies short and plain; findings as a numbered list; don't recap what a diff already shows.
- Keep this file and BACKLOG.md terse: delete items when done, no history logs (docs/architecture.md covers the design).

## Windows / tooling gotchas

- Bash tool is Git Bash: prefix `MSYS_NO_PATHCONV=1` when passing "/paths" to node scripts; write multi-line
  Python/JS edit scripts to the session scratchpad instead of inline heredocs with quotes/regexes.
- Leftover `wrangler dev` / `workerd` on 8787/8788 break the e2e: find by command line and stop them.
- Puppeteer: use `waitUntil: "load"` + a short wait (the app keeps connections open; `networkidle0` can hang).
- The first live e2e right after a deploy can see the previous build (service-worker shell): rerun once before
  digging. Offline e2e "NOT INSTANT" on rounds steps = Silent power plan; switch to performance mode.
- Some working-tree files are CRLF (core.autocrlf, git stores LF): edit scripts must match `\r\n` when present.
- Game formulas (code, not data): MelonLoader's Cpp2IL (`../ModStuff/MelonLoader/Dependencies/Il2CppAssemblyGenerator/
  Cpp2IL/Cpp2IL.exe --game-path "<BloonsTD6 dir>" --output-as isil --output-to <scratchpad>`, ~40 s) dumps each
  class's asm, e.g. `Simulation/Towers/Behaviors/ParagonTower.txt`; float constants are read from GameAssembly.dll.
  bloonswiki pages: `https://www.bloonswiki.com/index.php?title=<Page>&action=raw` with a browser user agent.
