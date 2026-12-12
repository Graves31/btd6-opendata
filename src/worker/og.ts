// Link previews (Discord, Slack, X, …): page navigations to event / player / team / challenge URLs run the
// Worker first (wrangler.jsonc `run_worker_first`), which serves the SPA shell (index.html from ASSETS)
// with a route-specific <title>, description and Open Graph / Twitter tags.
//
// Budget rules:
//  - Only data we already hold is used: isolate memory, the hot bundle if this isolate has it parsed, one
//    D1 row. Never the origin: a preview must not cost NK a request. Unknown → generic tags.
//  - CPU: one small JSON parse at most, string edits on a ~1 KB shell (HTMLRewriter would stream the same
//    edits, but isn't available in the Node tests; the shell is tiny, so the string path costs the same).
//  - Wall time: lookups are capped at LOOKUP_TIMEOUT_MS; slower → generic tags, the page is never held up.
// Static files (/assets/*, /art/*, sw.js, fonts, images) never reach the Worker.

import { MAP_LIST, MAP_NAMES } from "../../web/src/data/names.ts";
import paragonData from "../../web/src/data/paragons.json" with { type: "json" };
import bossSummary from "../../web/src/data/bossSummary.json" with { type: "json" };
import defaultRounds from "../../web/src/data/rounds/default.json" with { type: "json" };
import { fmtInt } from "../../web/src/format.ts";
import { NO_MODS, parse } from "../../web/src/routes.ts";
import { bloonLabel, distinctBloons, roundCash, roundRbe } from "../../web/src/roundCalc.ts";
import type { Round } from "../../web/src/data/rounds/data.ts";
import type { Deps } from "./deps.ts";
import { hotPayload, mem, peekHot } from "./store.ts";

export interface AssetsLike {
  fetch(request: Request): Promise<Response>;
}

/** The site's one public address: canonical links, link previews, Discord posts, redirects from other hosts. */
export const SITE = "https://btd6data.com";
export const SITE_NAME = "BTD6 Open Data";
const GENERIC_DESCRIPTION =
  "Live Bloons TD 6 boss, race, CT and odyssey leaderboards, player profiles and dailies, plus the round visualizer, paragon calculator and planners. Unofficial.";
/** Site-wide preview image (absolute path on this site), or null for none. */
export const SITE_IMAGE: string | null = "/og.jpg";
const LOOKUP_TIMEOUT_MS = 300;
/** Inline scripts (theme, ld+json, navigation guard) and React-style inline styles need 'unsafe-inline'. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://static-api.nkstatic.com",
  "font-src 'self' data:",
  "connect-src 'self' blob: https://cloudflareinsights.com https://data.ninjakiwi.com",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");
/** Same as the "/*" block of web/public/_headers (static files get them from there). */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": CSP,
  "Strict-Transport-Security": "max-age=31536000",
};

export interface PageMeta {
  title: string;
  description: string;
  /** Absolute image URL (NK's content-addressed assets), or null. */
  image: string | null;
  /** Wide images (map previews) get the large Twitter card. */
  wide?: boolean;
  /** Extra links for the prerendered text (a round page's neighbours). */
  links?: [href: string, label: string][];
  /** Extra prerendered text (escaped HTML built here) after the description: a boss stats page's health table. */
  pre?: string;
}

const EVENT_ID = /^[A-Za-z0-9_-]{4,64}$/;
const HEX48 = /^[0-9a-f]{48}$/;
const CHALLENGE_ID = /^[A-Za-z0-9]{4,20}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export async function handlePage(deps: Deps, assets: AssetsLike, request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return assets.fetch(request);
  const url = new URL(request.url);
  let shell: Response;
  try {
    shell = await assets.fetch(new Request(new URL("/", url), { method: "GET" }));
  } catch {
    return assets.fetch(request);
  }
  if (!shell.ok || !(shell.headers.get("content-type") ?? "").includes("text/html")) {
    await shell.body?.cancel();
    return assets.fetch(request);
  }

  let meta = GENERIC;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS)));
    meta = (await Promise.race([describe(deps, url.pathname), timeout])) ?? GENERIC;
  } catch (err) {
    console.warn("og: lookup failed", String(err));
  } finally {
    clearTimeout(timer);
  }

  const html = injectMeta(await shell.text(), meta, url);
  const headers = new Headers(shell.headers);
  for (const h of ["etag", "content-length", "content-encoding", "last-modified"]) headers.delete(h);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-cache");
  // Hidden pages: the app also adds a robots meta, but crawlers that skip scripts only see this.
  if (/^\/(stats|suggest)\/?$/.test(url.pathname)) headers.set("X-Robots-Tag", "noindex, nofollow");
  // CT group pages vanish 2–3 days after the CT (NK drops the groups): keep them out of search results.
  else if (/^\/ct\/[^/]+\/group\//.test(url.pathname)) headers.set("X-Robots-Tag", "noindex");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  // Paths the app has no page for are real 404s (the app still shows its not-found page), not "soft 404s".
  return new Response(request.method === "HEAD" ? null : html, { status: routeName(url) === "notfound" ? 404 : 200, headers });
}

/** The app's own route table (web/src/routes.ts); a malformed %-escape is a page that doesn't exist. */
function routeName(url: URL): string {
  try {
    return parse(url).name;
  } catch {
    return "notfound";
  }
}

/** One address per page for search engines: no query string (tool settings, board pages, tiers) and no
 *  trailing slash. Old shared /tools?set=… links are the round visualizer. */
export function canonicalPath(url: URL): string {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return path === "/tools" && routeName(url) === "rounds" ? "/tools/rounds" : path;
}

const GENERIC: PageMeta = { title: SITE_NAME, description: GENERIC_DESCRIPTION, image: null };

const page = (title: string, description: string, image: string | null = null, wide = false): PageMeta => ({
  title: `${title} · ${SITE_NAME}`,
  description,
  image,
  wide,
});

const LISTS: Record<string, [string, string]> = {
  bosses: [
    "BTD6 Boss Event Leaderboards",
    "Bloons TD 6 boss events: live Normal and Elite leaderboards, the boss rotation, every past event, and each boss's health per tier and skulls.",
  ],
  races: [
    "BTD6 Race Leaderboards",
    "Bloons TD 6 race events: the live leaderboard of fastest times, each race's rules and map, and the full history of past races.",
  ],
  ct: [
    "BTD6 Contested Territory (CT): Map, Relics & Leaderboards",
    "Bloons TD 6 Contested Territory (CT): the live hex map with relics, team and player leaderboards, medal cut-offs and your team's history.",
  ],
  odyssey: ["BTD6 Odysseys", "Every Bloons TD 6 odyssey, current and past: each island's map, rules, modifiers and the rewards for Easy, Medium and Hard."],
  events: ["Events", "Bloons TD 6 events: this week's bosses, races, Contested Territory and odysseys, with their leaderboards and every past event."],
};

const TOOLS: [string, string] = [
  "BTD6 Round Visualizer (RBE & bloons per round)",
  "Bloons TD 6 round sets from the game's own data: the bloons, RBE and spawn timeline of every round.",
];

const TOOLS_HUB: [string, string] = [
  "Tools",
  "Bloons TD 6 tools from the game's own data: round visualizer, paragon calculator, and bank, hero XP and farming planners.",
];
const FARMING: [string, string] = [
  "BTD6 Farming Resources",
  "Bloons TD 6 farming resources: when a 0-0-0, 1-0-0 and 2-0-0 Banana Farm drops its bananas during a round.",
];
const BANK: [string, string] = [
  "BTD6 Bank & IMF Loan Planner",
  "Bloons TD 6 Monkey Bank and IMF Loan planner: the best round to collect a bank, and how much to deposit in an IMF Loan, with Monkey Knowledge.",
];
const HERO_XP: [string, string] = [
  "BTD6 Hero XP Planner",
  "When to place a Bloons TD 6 hero so it reaches a level by a round (boss tier), with map difficulty, Monkey Knowledge and Energizer.",
];
const PARAGON: [string, string] = [
  "BTD6 Paragon Calculator: Degree & Power",
  "Bloons TD 6 paragon degree calculator: the degree your sacrificed cash, pops, towers and totems give, what the next degree takes, and the quickest way to the next boss breakpoint.",
];
const PARAGON_SCALING: [string, string] = [
  "BTD6 Paragon Scaling",
  "How a Bloons TD 6 paragon grows per degree: power needed, damage, pierce, attack speed and boss damage, charted from the game's data.",
];

const CHALLENGE_LISTS: Record<string, [string, string]> = {
  daily: [
    "BTD6 Daily Challenges",
    "Bloons TD 6 daily challenges: today's standard, advanced and co-op dailies, and past ones by number with each one's rules and win rate.",
  ],
  newest: [
    "BTD6 Newest Challenges",
    "The newest Bloons TD 6 player-made challenges: search by name or challenge code, with each one's map, rules and towers allowed.",
  ],
  trending: [
    "BTD6 Trending Challenges",
    "Trending Bloons TD 6 player-made challenges: the most played right now, with each one's map, rules and towers allowed.",
  ],
};

const DEFAULT_ROUND_LIST = (defaultRounds as unknown as { rounds: Round[] }).rounds;

/** /tools/rounds/<n>: the Default round set's round n, described from the game data only (ROUND_SETS default first..last). */
function roundPage(n: number): PageMeta | undefined {
  const first = DEFAULT_ROUND_LIST[0]!.n;
  const last = DEFAULT_ROUND_LIST.at(-1)!.n;
  const round = DEFAULT_ROUND_LIST.find((r) => r.n === n);
  if (!round) return undefined;
  const kinds = distinctBloons(round, NO_MODS).map(
    (b) => `${fmtInt(b.count)} ${bloonLabel(b.key, b.flags).replace(/\b[a-z]/g, (c) => c.toUpperCase())}${b.count === 1 ? "" : "s"}`,
  );
  const rbe = roundRbe(round, NO_MODS);
  const cash = roundCash(round);
  const tail = [rbe === undefined ? "" : `${fmtInt(rbe)} RBE`, cash ? `${fmtInt(Math.round(cash.pops + cash.bonus))} cash` : ""].filter(Boolean).join(", ");
  // at most 3 kinds, fewer when the text would pass ~160 characters
  let desc = "";
  for (let k = Math.min(3, kinds.length); k >= 1; k--) {
    desc = `Bloons TD 6 round ${n} (default rounds): ${kinds.slice(0, k).join(", ")}${kinds.length > k ? " and more" : ""}.${tail ? ` ${tail}.` : ""} When each bloon spawns, on the round's timeline.`;
    if (desc.length <= 160) break;
  }
  const meta = page(`BTD6 Round ${n}: Bloons, RBE & Cash`, desc);
  meta.links = [
    ...(n > first ? [[`/tools/rounds/${n - 1}`, `Round ${n - 1}`] as [string, string]] : []),
    ...(n < last ? [[`/tools/rounds/${n + 1}`, `Round ${n + 1}`] as [string, string]] : []),
  ];
  return meta;
}

/** Boss stats pages (/bosses/<type>), as in web/public/sitemap.xml. */
const BOSS_TYPES = new Set(["bloonarius", "lych", "vortex", "dreadbloon", "phayze", "blastapopoulos", "diamondback"]);

/** The skull health marks as the page shows them: "25/50/75". */
const skullMarks = (skulls: number[]) =>
  skulls
    .map((x) => +(x * 100).toFixed(1))
    .sort((a, b) => a - b)
    .join("/");

/** Boss stats page: health per tier and skulls from the small derived bossSummary.json (never hard-coded numbers). */
function bossStatsPage(type: string): PageMeta {
  const { coop, bosses } = bossSummary as {
    coop: Record<string, number>;
    bosses: Record<string, { name: string; normal: number[]; elite: number[]; skulls: number[] }>;
  };
  const bo = bosses[type];
  const { name, normal, elite } = bo;
  const players = Object.keys(coop).filter((k) => +k > 1);
  const marks = skullMarks(bo.skulls);
  const parts = [`${bo.skulls.length} skulls at ${marks}%`, `co-op ×${coop[players[0]]}–×${coop[players[players.length - 1]]}`, "kill time and past events"];
  const core = `${name} HP in Bloons TD 6: ${fmtInt(normal[0])} (T1) to ${fmtInt(normal[4])} (T5), Elite T5 ${fmtInt(elite[4])}.`;
  let desc = core;
  for (let n = parts.length; n > 0; n--) {
    desc = `${core} ${parts.slice(0, n).join(", ")}.`;
    if (desc.length <= 160) break;
    desc = core;
  }
  const row = (label: string, hp: number[]) => `<li>${label}: ${hp.map((h, i) => `T${i + 1} ${fmtInt(h)}`).join(", ")}</li>`;
  const pre =
    `<h2>${esc(name)} health per tier</h2><ul>${row("Normal", normal)}${row("Elite", elite)}</ul>` +
    `<p>${bo.skulls.length} skulls, at ${marks}% of health.</p>` +
    `<p>Co-op: boss health and shields ${players.map((k) => `×${coop[k]}`).join(" / ")} for ${players.join(" / ")} players (NK's server settings).</p>`;
  return { ...page(`BTD6 ${name} Health & Skulls: HP per Tier, Normal & Elite`, desc), pre };
}

// ─────────────────────────────── prerendered text for the core pages (crawlers that skip scripts; copy from each page's own UI text)

const withPre = (m: PageMeta, pre: string): PageMeta => ({ ...m, pre });
const li = (xs: string[]) => `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
const paragonNames = Object.values((paragonData as { paragons: Record<string, { name: string }> }).paragons).map((p) => p.name);

const HOME_PRE = `<h2>What this site is</h2><p>BTD6 Open Data is an unofficial fan site built on Ninja Kiwi's Open Data API for Bloons TD 6. It shows live boss, race, Contested Territory and odyssey leaderboards, player and team profiles, daily and player-made challenges and every official map. It also has tools made from the game's own data: a round visualizer, paragon tools and bank, hero XP and farming planners. It is not affiliated with Ninja Kiwi.</p>`;

const TOOL_PRE: Record<string, string> = {
  hub:
    `<h2>Tools</h2><p>Calculators and visualizers for Bloons TD 6, made from the game's own data.</p>` +
    li([
      "Round visualizer: every round of every round set, with the bloons, RBE and spawn timeline.",
      "Paragon calculator: what degree your sacrifices make, and the quickest way to reach the next boss breakpoint.",
      "Paragon scaling: what each paragon degree adds, charted.",
      "Farming resources: when a banana farm drops its bananas during a round.",
      "Bank and IMF Loan planner: when to collect a Monkey Bank, and how much to deposit in an IMF Loan.",
      "Hero XP planner: when to place a hero so it reaches a level by a round.",
    ]),
  rounds:
    `<h2>Round visualizer</h2><p>Shows the bloons, RBE and spawn timing of every round, from the game's own data. Pick a round set and a round to see which bloons spawn, how many, and when each one spawns on the round's timeline, along with the round's RBE and cash.</p>` +
    `<p>Round sets include the default rounds and the sets used by events. Each round also has its own page.</p>`,
  paragon:
    `<h2>Paragon degree calculator</h2><p>Shows how much sacrificed cash, pops, towers and totems each paragon degree takes, from the game's own data.</p>` +
    li([
      "Choose the paragon tower.",
      "Enter your inputs: cash spent, pops, sacrificed towers and totems.",
      "See the degree they give and what the next degree takes.",
      "Set a target degree for the quickest way to the next boss breakpoint.",
    ]) +
    `<h2>Paragons</h2>${li(paragonNames)}`,
  "paragon-scaling":
    `<h2>Paragon scaling</h2><p>What every degree adds to a paragon, from degree 1 to 100, charted from the game's data.</p>` +
    li(["Damage and pierce bonus per degree.", "Flat bonuses.", "Attack speed.", "Boss damage.", "Power needed for each degree.", "Breakpoints."]) +
    `<h2>Paragons</h2>${li(paragonNames)}`,
  farming: `<h2>Farming resources</h2><p>Banana farm reference charts: when a 0-0-0, 1-0-0 and 2-0-0 farm drops its bananas during a round, and what they are worth.</p><p>Pick a round to see the banana spawn timing within it.</p>`,
  "bank-planner":
    `<h2>Bank and IMF Loan planner</h2><p>Plans when to collect a Monkey Bank so the cap never eats your cash, and how much to deposit in an IMF Loan.</p>` +
    li([
      "When to collect, with the bank balance before each round.",
      "How much to deposit, with the deposit amounts.",
      "Monkey Knowledge options that change the numbers.",
      "Your bank: enter what you have placed.",
    ]),
  "hero-xp":
    `<h2>Hero XP planner</h2><p>Shows when to place a hero so it reaches a level by a round, such as a boss tier.</p>` +
    li([
      "Hero: pick the hero.",
      "Goal: the level and the round you want it by.",
      "Map and Knowledge: map difficulty, Monkey Knowledge and Energizer.",
      "Answer and timeline: the round to place the hero, and its XP across the rounds.",
      "Every hero, compared.",
    ]),
};

const MAPS_PRE = ["Beginner", "Intermediate", "Advanced", "Expert"]
  .map(
    (t, i) =>
      `<h2>${t} maps</h2><ul>${MAP_LIST.filter((m) => m[1] === i)
        .map((m) => `<li><a href="/maps/${esc(m[0])}">${esc(MAP_NAMES[m[0]] ?? spaced(m[0]))}</a></li>`)
        .join("")}</ul>`,
  )
  .join("");

const LIST_INTRO = {
  bosses: ["Latest boss events", "The seven bosses have stat pages with health per tier and skulls."],
  races: ["Latest races", "Every race has a leaderboard of fastest times, its rules and its map."],
  ct: ["Latest Contested Territory events", "Each event has the hex tile map with relics, team and player leaderboards and medal cut-offs."],
  odyssey: ["Latest odysseys", "Each odyssey has its islands, with map, rules, modifiers and rewards."],
} as const;
const LIST_KIND = { bosses: "boss", races: "race", ct: "ct", odyssey: "odyssey" } as const;

/** Latest events of a list page: one D1 query (index events_by_start); no list if it fails. */
async function listPre(deps: Deps, a: string): Promise<string> {
  if (!Object.hasOwn(LIST_INTRO, a)) return "";
  const k = a as keyof typeof LIST_INTRO;
  const kind = LIST_KIND[k];
  type Row = { id: string; start_at: number; end_at: number; data: string };
  let rows: Row[] = [];
  try {
    rows =
      (await deps.db.prepare("SELECT id, start_at, end_at, data FROM events WHERE kind = ? ORDER BY start_at DESC LIMIT 12").bind(kind).all<Row>()).results ??
      [];
  } catch (err) {
    console.warn("og: event list failed", String(err));
  }
  const items = rows.map((r) => {
    let ev: Obj = {};
    try {
      ev = JSON.parse(r.data) as Obj;
    } catch {
      /* the label falls back below */
    }
    const dates = dateRange(r.start_at, r.end_at).slice(2);
    const n = /(\d+)$/.exec(str(ev.name))?.[1];
    const type = str(ev.bossType);
    const label =
      kind === "boss"
        ? type
          ? `${cap(type)}${n ? ` #${n}` : ""}`
          : str(ev.name) || "Boss event"
        : kind === "ct"
          ? "Contested Territory"
          : str(ev.name) || cap(kind);
    return `<li><a href="/${kind}/${esc(r.id)}">${esc(label)}</a>${dates ? ` (${esc(dates)})` : ""}</li>`;
  });
  const bosses =
    k === "bosses" ? `<ul>${[...BOSS_TYPES].map((t) => `<li><a href="/bosses/${t}">${esc(cap(t))} health and skulls</a></li>`).join("")}</ul>` : "";
  return `<h2>${LIST_INTRO[k][0]}</h2><p>${LIST_INTRO[k][1]}</p>${items.length ? `<ul>${items.join("")}</ul>` : ""}${bosses}`;
}

/** Route-specific tags from cached data only; null/GENERIC when nothing usable is cached. */
export async function describe(deps: Deps, pathname: string): Promise<PageMeta> {
  let seg: string[];
  try {
    seg = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return GENERIC;
  }
  const [a, b, c, d] = seg;
  if (!a) return { ...GENERIC, title: `${SITE_NAME} · Live boss, race & CT leaderboards`, pre: HOME_PRE };
  if (seg.length === 1 && LISTS[a]) return withPre(page(...LISTS[a]), await listPre(deps, a));
  // Tools (/tools, /tools/rounds, /tools/paragon): static pages, no lookup.
  if (a === "tools" && b === "rounds" && !c) return withPre(page(...TOOLS), TOOL_PRE["rounds"]!);
  if (a === "tools" && b === "rounds" && c && !d && /^[1-9]\d{0,2}$/.test(c)) return roundPage(Number(c)) ?? GENERIC;
  if (a === "tools" && b === "paragon" && !c) return withPre(page(...PARAGON), TOOL_PRE["paragon"]!);
  if (a === "tools" && b === "farming" && !c) return withPre(page(...FARMING), TOOL_PRE["farming"]!);
  if (a === "tools" && b === "paragon-scaling" && !c) return withPre(page(...PARAGON_SCALING), TOOL_PRE["paragon-scaling"]!);
  if (a === "tools" && b === "bank-planner" && !c) return withPre(page(...BANK), TOOL_PRE["bank-planner"]!);
  if (a === "tools" && b === "hero-xp" && !c) return withPre(page(...HERO_XP), TOOL_PRE["hero-xp"]!);
  if (a === "tools" && !b) return withPre(page(...TOOLS_HUB), TOOL_PRE["hub"]!);
  if (a === "stats" && !b) return page("Site stats", "How many people use BTD6 Open Data: visits, page views and the most-opened pages."); // old /tools?set=… links are the visualizer, but the hub text is true of both
  if (a === "maps" && !b)
    return withPre(
      page("BTD6 Maps", "Every official Bloons TD 6 map by difficulty, searchable, with the boss events and races played on each, and your medals."),
      MAPS_PRE,
    );
  const m = a === "maps" && b && !c ? MAP_LIST.find((x) => x[0] === b) : undefined;
  if (m) {
    const diff = ["Beginner", "Intermediate", "Advanced", "Expert"][m[1]];
    const name = MAP_NAMES[b];
    return page(
      `${name} · BTD6 Map`,
      `${name}, ${/^[AEIOU]/.test(diff) ? "an" : "a"} ${diff} map in Bloons TD 6${m[2] ? " with water" : ""}: every boss event and race played on ${name}, with their dates and leaderboards.`,
    );
  }
  if (a === "challenges" && !c && (!b || Object.hasOwn(CHALLENGE_LISTS, b))) return page(...CHALLENGE_LISTS[b ?? "daily"]);
  if (a === "bosses" && b && BOSS_TYPES.has(b) && !c) {
    return bossStatsPage(b);
  }
  if (!b) return GENERIC;

  if ((a === "boss" || a === "race" || a === "ct" || a === "odyssey") && EVENT_ID.test(b)) {
    const kind = a;
    const ev = await eventItem(deps, kind, b);
    if (!ev) return GENERIC;
    const dates = dateRange(num(ev.start), num(ev.end));
    if (kind === "boss") {
      const n = /(\d+)$/.exec(str(ev.name))?.[1];
      const type = str(ev.bossType);
      const title = type ? `${cap(type)}${n ? ` #${n}` : ""} · BTD6 Boss Event` : str(ev.name) || "Boss event";
      const meta = await cachedBody(deps, `/btd6/bosses/${b}/metadata/standard`);
      const normal = SCORING[str(ev.normalScoringType)];
      const elite = SCORING[str(ev.eliteScoringType)];
      const scoring = !normal ? "" : elite && elite !== normal ? ` Normal ranks by ${normal}, Elite by ${elite}.` : ` Ranked by ${normal}.`;
      return page(
        title,
        `Bloons TD 6 ${type ? `${cap(type)}${n ? ` #${n}` : ""} ` : ""}boss event${onMap(meta)}${dates}.${scoring} Normal and Elite leaderboards, rules and top scores.`,
        asset(ev.bossTypeURL),
      );
    }
    if (kind === "race") {
      const meta = await cachedBody(deps, `/btd6/races/${b}/metadata`);
      const name = str(ev.name) || "Race";
      return page(
        `${name} · BTD6 Race`,
        `${name}, a Bloons TD 6 race event${onMap(meta)}${dates}: the full leaderboard of fastest times, the rules and the modifiers.`,
        asset(meta?.mapURL),
        true,
      );
    }
    if (kind === "ct") {
      const group = c === "group" && d ? " group" : "";
      const title = `Contested Territory${group}${dates ? ` · ${dates.slice(2)}` : ""}`;
      return group
        ? page(title, `Contested Territory group${dates}: the teams in one group and the points between them.`)
        : page(title, `Contested Territory${dates}: the hex tile map with every relic and banner, team and player leaderboards and medal cut-offs.`);
    }
    const desc = str(ev.description);
    const blurb = clip(desc, 160);
    const sentence = blurb ? ` ${blurb}${/[.!?…]$/.test(blurb) ? "" : "."}` : "";
    return page(
      `${str(ev.name) || "Odyssey"} · BTD6 Odyssey`,
      `Bloons TD 6 odyssey${dates}.${sentence} Each island's map, rules and modifiers, and the rewards.`,
    );
  }

  if (a === "player" && HEX48.test(b)) {
    const p = await cachedBody(deps, `/btd6/users/${b}`);
    const name = str(p?.displayName);
    if (!name) return GENERIC;
    const rank = num(p?.rank);
    return page(name, `${rank ? `Rank ${rank}. ` : ""}Bloons TD 6 player profile: medals, badges and stats.`, asset(p?.avatarURL));
  }
  if (a === "team" && HEX48.test(b)) {
    const g = await cachedBody(deps, `/btd6/guild/${b}`);
    const name = str(g?.name);
    if (!name) return GENERIC;
    const members = num(g?.numMembers);
    return page(name, `${members ? `${members} members. ` : ""}Bloons TD 6 team: badges and Contested Territory history.`, asset(g?.iconURL));
  }
  if (a === "challenge" && CHALLENGE_ID.test(b)) {
    const ch = await cachedBody(deps, `/btd6/challenges/challenge/${b}`);
    const name = str(ch?.name);
    if (!name) return GENERIC;
    const map = str(ch?.map);
    return page(name, `Bloons TD 6 challenge ${b}${map ? ` on ${spaced(map)}` : ""}: rules, towers and stats.`, asset(ch?.mapURL), true);
  }
  return GENERIC;
}

// ─────────────────────────────── cached data only

type Obj = Record<string, unknown>;

/** The event's list item: hot bundle if already parsed here, else the permanent `events` table (1 row). */
async function eventItem(deps: Deps, kind: "boss" | "race" | "ct" | "odyssey", id: string): Promise<Obj | null> {
  const hot = peekHot();
  const list = hot ? hotPayload(hot, LIST_KEY[kind]) : undefined;
  if (Array.isArray(list)) {
    const hit = (list as Obj[]).find((x) => x?.id === id);
    if (hit) return hit;
  }
  const row = await deps.db.prepare("SELECT data FROM events WHERE kind = ? AND id = ?").bind(kind, id).first<{ data: string }>();
  return row ? (JSON.parse(row.data) as Obj) : null;
}

const LIST_KEY = { boss: "/btd6/bosses", race: "/btd6/races", ct: "/btd6/ct", odyssey: "/btd6/odyssey" } as const;

/** A cached NK body: isolate memory, the parsed hot bundle, then one D1 row. Never the origin. */
async function cachedBody(deps: Deps, key: string): Promise<Obj | null> {
  const m = mem.get(key);
  if (m) return m.ok ? bodyOf(m.body) : null;
  const hot = peekHot();
  if (hot?.keys.has(key)) {
    const b = hotPayload(hot, key);
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Obj) : null;
  }
  const row = await deps.db.prepare("SELECT body FROM responses WHERE key = ? AND ok = 1").bind(key).first<{ body: string }>();
  return row ? bodyOf(row.body) : null;
}

function bodyOf(text: string): Obj | null {
  try {
    const b = (JSON.parse(text) as { body?: unknown }).body;
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Obj) : null;
  } catch {
    return null;
  }
}

// ─────────────────────────────── formatting

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "EndOfTheRoad" → "End Of The Road". */
function spaced(s: string) {
  return s.replace(/([a-z])([A-Z0-9])/g, "$1 $2");
}
const SCORING: Record<string, string> = { LeastCash: "Least Cash", LeastTiers: "Least Tiers", GameTime: "fastest time" };
/** " on Sunset Gulch" from an event's cached metadata, or "". */
const onMap = (meta: Obj | null) => {
  const id = str(meta?.map);
  return id ? ` on ${MAP_NAMES[id] ?? spaced(id)}` : "";
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** Only NK's own image host makes it into a preview (was: any https URL; NK assets are https://static-api.nkstatic.com/…). */
const asset = (v: unknown) => (typeof v === "string" && v.startsWith("https://static-api.nkstatic.com/") ? v : null);

function dateRange(start: number, end: number): string {
  if (!start || !end) return "";
  const s = new Date(start);
  const e = new Date(end);
  const day = (x: Date) => `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`;
  return `, ${day(s)} – ${day(e)} ${e.getUTCFullYear()}`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Set <title> and the description, drop any existing og:/twitter: tags, add ours before </head>, and the page's text into #app. */
export function injectMeta(html: string, m: PageMeta, url: URL): string {
  const image = m.image ?? (SITE_IMAGE ? new URL(SITE_IMAGE, url).href : null);
  const prop = (p: string, v: string) => `<meta property="${p}" content="${esc(v)}" />`;
  const name = (n: string, v: string) => `<meta name="${n}" content="${esc(v)}" />`;
  const tags = [
    prop("og:site_name", SITE_NAME),
    prop("og:type", "website"),
    prop("og:title", m.title),
    prop("og:description", m.description),
    prop("og:url", SITE + canonicalPath(url)),
    ...(image ? [prop("og:image", image), prop("og:image:alt", m.title)] : []),
    name("twitter:card", image && m.wide ? "summary_large_image" : "summary"),
    name("twitter:title", m.title),
    name("twitter:description", m.description),
    ...(image ? [name("twitter:image", image), name("twitter:image:alt", m.title)] : []),
  ];
  let out = html.replace(/[ \t]*<meta\s+(?:property|name)="(?:og|twitter):[^"]*"[^>]*>\s*/gi, "");
  out = /<title>[\s\S]*?<\/title>/i.test(out)
    ? out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc(m.title)}</title>`)
    : out.replace(/<\/head>/i, () => `<title>${esc(m.title)}</title></head>`);
  const desc = name("description", m.description);
  // Function replacers throughout: a title containing "$&" must not be read as a replacement pattern.
  out = /<meta\s+name="description"[^>]*>/i.test(out)
    ? out.replace(/<meta\s+name="description"[^>]*>/i, () => desc)
    : out.replace(/<\/head>/i, () => `${desc}</head>`);
  // The notification's card screenshot page (?card): not for search results.
  if (url.searchParams.has("card")) out = out.replace(/<\/head>/i, () => `<meta name="robots" content="noindex" /></head>`);
  const canonical = `<link rel="canonical" href="${esc(SITE + canonicalPath(url))}" />`;
  out = out.replace(/<\/head>/i, () => `${[canonical, ...tags].join("\n    ")}\n  </head>`);
  // Readable text for crawlers that don't run scripts; the app clears it before its first render.
  const links = [...SECTIONS, ...(m.links ?? [])].map(([h, l]) => `<a href="${h}">${l}</a>`).join(" · ");
  const text = `<div class="pre"><h1>${esc(m.title)}</h1><p>${esc(m.description)}</p>${m.pre ?? ""}<nav>${links}</nav></div>`;
  return out.replace(/<div id="app"><\/div>/i, () => `<div id="app">${text}</div>`);
}

const SECTIONS = [
  // The home page's areas and tools, in its order.
  ["/", "Home"],
  ["/bosses", "Boss events"],
  ["/races", "Races"],
  ["/ct", "Contested Territory"],
  ["/odyssey", "Odysseys"],
  ["/challenges", "Challenges"],
  ["/maps", "Maps"],
  ["/me", "My stats"],
  ["/tools", "Tools"],
  ["/tools/rounds", "Round visualizer"],
  ["/tools/paragon", "Paragon calculator"],
  ["/tools/paragon-scaling", "Paragon scaling"],
  ["/tools/farming", "Farming resources"],
  ["/tools/bank-planner", "Bank and IMF Loan planner"], // labels go into the HTML unescaped
  ["/tools/hero-xp", "Hero XP planner"],
];
