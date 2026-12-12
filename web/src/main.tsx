import { render } from "preact";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import type { ChallengeDocument, CT as CTEvent, Guild, Odyssey, Race, UserProfile } from "../../src/nk/types.ts";
import { bossName, bossTitle, dailyTitle, fmtDay, mapName } from "./format.ts";
import { backTo, onRoute, refreshNow, route as initialRoute, routeCommitted, setBackLabeler, store } from "./nav.ts";
import { challengeKey, guildKey, historyKey, href, LIST_KEY, needs, roundPageNo, userKey, type EventKind, type Route } from "./routes.ts";
import "./fonts.css";
import "./logo-font.css";
import { homePicks } from "./picks.ts";
import "./styles.css";
import { warmAllOnIdle, warmFor, Spr } from "./sprite.tsx";
import { A, body, EvIcon } from "./ui.tsx";
import { BossPage, bossTitleFor, CardOnly, bossTypeFor, EventList, Home, OdysseyPage, RacePage } from "./views/events.tsx";
import { CTPage } from "./views/ct.tsx";
import { CTGroupPage } from "./views/ctGroup.tsx";
import { CTOverview } from "./views/ctOverview.tsx";
import { MapPage, MapsPage } from "./views/maps.tsx";
import { ChallengesPage } from "./views/challenges.tsx";
import { NotFound } from "./views/errors.tsx";
import { BossStatsPage } from "./views/bossstats.tsx";
import { ChallengePage, PlayerPage, TeamPage } from "./views/people.tsx";
import { ParagonPage } from "./views/paragon.tsx";
import { RoundsPage, roundsTitle, roundsBoss } from "./views/rounds.tsx";
import { ParagonScalingPage } from "./views/paragonScaling.tsx";
import { BankPlannerPage } from "./views/bankPlanner.tsx";
import { HeroXpPage } from "./views/heroXp.tsx";
import { FarmingPage } from "./views/farming.tsx";
import { TOOLS, ToolsHub } from "./views/tools.tsx";
import toolsArt from "./art/tools/overclock.webp";
import mapsArt from "./art/tools/maps.webp";
import { StatsPage } from "./views/stats.tsx";
import { SuggestPage } from "./views/suggest.tsx";
import { MePage } from "./views/me.tsx";
import { ThemeToggle } from "./theme.tsx";

/** Site version from package.json (vite.config.ts `define`). */
declare const __APP_VERSION__: string;

function Page(props: { r: Route }) {
  const r = props.r;
  switch (r.name) {
    case "home":
      return <Home />;
    case "events":
      return r.kind === "ct" ? <CTOverview /> : <EventList kind={r.kind} />;
    case "boss":
      return <BossPage id={r.id} d={r.d} n={r.n} p={r.p} />;
    case "bossstats":
      return <BossStatsPage r={r} />;
    case "race":
      return <RacePage id={r.id} p={r.p} />;
    case "ct":
      return <CTPage id={r.id} tab={r.tab} p={r.p} />;
    case "ctgroup":
      return <CTGroupPage id={r.id} gid={r.gid} />;
    case "odyssey":
      return <OdysseyPage id={r.id} d={r.d} />;
    case "player":
      return <PlayerPage id={r.id} />;
    case "team":
      return <TeamPage id={r.id} />;
    case "challenge":
      return <ChallengePage id={r.id} />;
    case "rounds":
      return <RoundsPage r={r} />;
    case "tools":
      return <ToolsHub />;
    case "paragon":
      return <ParagonPage r={r} />;
    case "farming":
      return <FarmingPage r={r.r} />;
    case "bankPlanner":
      return <BankPlannerPage r={r} />;
    case "heroXp":
      return <HeroXpPage r={r} />;
    case "pgscaling":
      return <ParagonScalingPage d={r.d} to={r.to} />;
    case "stats":
      return <StatsPage />;
    case "suggest":
      return <SuggestPage />;
    case "me":
      return <MePage />;
    case "maps":
      return <MapsPage r={r} />;
    case "map":
      return <MapPage id={r.id} />;
    case "challenges":
      return <ChallengesPage filter={r.filter} p={r.p} />;
    default: {
      return (
        <NotFound what="page">
          <p>That address doesn't match anything on this site. Events, leaderboards and profiles are all reachable from the menu above.</p>
        </NotFound>
      );
    }
  }
}

const peekBody = <T,>(k: string): T | undefined => {
  const e = store.peek(k);
  return e?.ok ? (e.data?.body as T) : undefined;
};
/** An event from the live list or the archive, by id. */
function findEvent<T extends { id: string }>(kind: EventKind, id: string): T | undefined {
  return peekBody<T[]>(LIST_KEY[kind])?.find((e) => e.id === id) ?? peekBody<T[]>(historyKey(kind))?.find((e) => e.id === id);
}
/** "Gun_Game_mu19oabt" → "Gun Game" (race ids carry the name). */
const raceFromId = (id: string) => id.replace(/_[a-z0-9]{8}$/, "").replace(/_/g, " ");

/** Browser-tab title for every route; refined as the page's data lands. */
export function title(r: Route): string {
  const base = "BTD6 Open Data";
  const t = (s: string | undefined) => (s ? `${s} · ${base}` : base);
  if (r.name === "challenges") return t(r.filter === "daily" ? "Daily challenges" : r.filter === "newest" ? "Newest challenges" : "Trending challenges");
  switch (r.name) {
    case "home":
      return base;
    case "events":
      return t({ boss: "Boss events", race: "Races", ct: "Contested Territory", odyssey: "Odysseys" }[r.kind]);
    case "boss": {
      // From the lists (bare ids like "msi6n2qi" carry no name); "Vortex47_…" ids can be read before they land.
      const name = bossTitleFor(r.id) ?? (/^[A-Za-z]+\d+_/.test(r.id) ? bossTitle(r.id.split("_")[0]) : "Boss event");
      return t(`${name}${r.d === "elite" ? " Elite" : ""}`);
    }
    case "bossstats":
      return t(`BTD6 ${bossName(r.type)} Health & Skulls: HP per Tier, Normal & Elite`);
    case "race":
      return t(`${findEvent<Race>("race", r.id)?.name ?? raceFromId(r.id)} · Race`);
    case "ct":
    case "ctgroup": {
      const e = findEvent<CTEvent>("ct", r.id);
      const when = e ? `CT ${fmtDay(e.start)}` : "Contested Territory";
      return t(r.name === "ctgroup" ? `${when} · Group` : r.tab === "teams" ? `${when} · Teams` : r.tab === "map" ? `${when} · Map` : when);
    }
    case "odyssey": {
      const o = findEvent<Odyssey>("odyssey", r.id);
      return t(`${o?.name ?? "Odyssey"}${r.d !== "easy" ? ` (${r.d === "medium" ? "Medium" : "Hard"})` : ""}`);
    }
    case "player":
      return t(peekBody<UserProfile>(userKey(r.id))?.displayName ?? "Player");
    case "team":
      return t(peekBody<Guild>(guildKey(r.id))?.name ?? "Team");
    case "challenge":
      return t(dailyTitle(r.id) ?? peekBody<ChallengeDocument>(challengeKey(r.id))?.name ?? "Challenge");
    case "rounds":
      return t(`${roundsTitle(r)} · Round visualizer`);
    case "maps":
      return t("Maps");
    case "map":
      return t(mapName(r.id));
    case "tools":
      return t("Tools");
    case "paragon":
      return t("Paragon degree calculator");
    case "farming":
      return t("Farming resources");
    case "bankPlanner":
      return t("Bank & IMF Loan planner");
    case "heroXp":
      return t("Hero XP planner");
    case "pgscaling":
      return t("Paragon scaling");
    case "stats":
      return t("Site stats");
    case "suggest":
      return t("Suggest");
    case "me":
      return t("My stats");
    default:
      return t("Page not found");
  }
}

/** Browser-tab / search-result headline: the main pages use the words people search for (same as og.ts);
 *  the back link keeps title()'s short names. */
function tabTitle(r: Route): string {
  if (r.name === "home") return "BTD6 Open Data · Live boss, race & CT leaderboards";
  const s =
    r.name === "events" && r.kind !== "odyssey"
      ? `BTD6 ${{ boss: "Boss Event", race: "Race", ct: "Contested Territory (CT)" }[r.kind]} Leaderboards`
      : r.name === "paragon"
        ? "BTD6 Paragon Degree Calculator"
        : r.name === "rounds"
          ? roundPageNo(r) !== undefined
            ? `BTD6 Round ${r.r}: Bloons, RBE & Cash`
            : `${roundsTitle(r)} · BTD6 Round Visualizer`
          : undefined;
  return s ? `${s} · BTD6 Open Data` : title(r);
}

/** How a page is named in the back link: its title, plus the team size / page it was on. */
function backLabel(r: Route): string {
  let s = title(r).replace(/ · BTD6 Open Data$/, "");
  if (s === "BTD6 Open Data") return "Home";
  if (r.name === "boss" && r.n > 1) s += ` · ${r.n}P`;
  if ((r.name === "boss" || r.name === "race" || r.name === "ct") && r.p > 1) s += ` · page ${r.p}`;
  return s;
}
setBackLabeler(backLabel);

/** Pages you drill into from a list or board get "‹ <where you came from>" (in-site clicks only, not shared links). */
const BACK_ON = new Set<string>(["player", "team", "challenge", "ctgroup", "map", "boss", "race", "odyssey", "ct"]);
function BackLink(props: { r: Route }) {
  const b = BACK_ON.has(props.r.name) ? backTo() : undefined;
  // a tab or page of the same event (Normal → Elite, Teams → Map) is not a page to go back to
  if (!b || new URL(b.href, location.origin).pathname === location.pathname) return null;
  return (
    <a
      class="backlink"
      href={b.href}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        history.back(); // same entry as the browser's back button: the board page and scroll position come back
      }}
    >
      <span aria-hidden="true">‹</span> {b.label}
    </a>
  );
}

/** [href, label, section]: a page belongs to the section its list lives in. */
const NAV: [string, string, string][] = [
  [href.home(), "Home", "home"],
  [href.events("boss"), "Bosses", "boss"],
  [href.events("race"), "Races", "race"],
  [href.events("ct"), "CT", "ct"],
  [href.events("odyssey"), "Odysseys", "odyssey"],
  ["/challenges", "Challenges", "challenges"],
  [href.maps(), "Maps", "maps"],
  ["/tools", "Tools", "tools"],
];
/** Phone bottom bar: Home, Bosses, Races, the Tools menu and "More" (the rest, in the sheet). */
const BAR = [NAV[0], NAV[1], NAV[2]];
const SHEET = [NAV[3], NAV[4], NAV[5], NAV[6]];
type Menu = "" | "more" | "tools";
const ICON: Record<string, string> = { boss: "boss", race: "race", ct: "ct", odyssey: "odyssey", challenges: "daily" };
const svg = {
  width: 24,
  height: 24,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": 2,
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": true,
} as const;
const MoreIcon = () => (
  // biome-ignore lint/a11y/noSvgWithoutTitle: decorative, aria-hidden comes from the shared props
  <svg {...svg}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);
// Maps: the game's map editor map.
const MapIcon = () => <img src={mapsArt} width={24} height={24} alt="" decoding="async" />;
// Tools: the game's wrench (Overclock upgrade icon).
const ToolsIcon = () => <img src={toolsArt} width={24} height={24} alt="" decoding="async" />;
/** The Tools menu (header dropdown on desktop, bottom sheet on phones): the hub, then every tool with its art. */
const toolLinks = (r: Route) => [
  <A key="/tools" href="/tools" class={r.name === "tools" ? "on" : undefined} current={r.name === "tools"}>
    <ToolsIcon />
    All tools
  </A>,
  ...TOOLS.map((t) => (
    <A key={t.to} href={t.to} class={location.pathname === t.to.split("?")[0] ? "on" : undefined}>
      <img src={t.art} width={28} height={28} alt="" decoding="async" />
      {t.title}
    </A>
  )),
];
const sectionIcon = (sec: string) =>
  sec === "home" ? (
    <Spr family="ui" k="GamesPlayed" size={24} />
  ) : sec === "maps" ? (
    <MapIcon />
  ) : sec === "tools" ? (
    <ToolsIcon />
  ) : (
    <EvIcon k={ICON[sec]} size={24} />
  );
function section(r: Route): string {
  const n = r.name;
  if (r.name === "events") return r.kind;
  if (r.name === "ctgroup") return "ct";
  if (r.name === "challenge") return "challenges";
  if (r.name === "map") return "maps";
  if (r.name === "rounds" || r.name === "paragon" || r.name === "farming" || r.name === "bankPlanner" || r.name === "heroXp" || r.name === "pgscaling")
    return "tools";
  if (r.name === "bossstats") return "boss";
  return n;
}

/** "Blastapopolous19_mt1zqdkz" → "blastapopoulos" (until the lists know the id). */
const bossPrefix = (id: string) => {
  const m = /^([A-Za-z]+)\d+_/.exec(id);
  return m ? bossName(m[1]).toLowerCase() : undefined;
};

/**
 * The page's area drives the background tint (styles.css "Areas"): same navy field everywhere, each area in its
 * own colour; boss pages take their boss's. The boss type comes from the lists (bare ids like "msi6n2qi" have no
 * name), else from the id's name prefix; it is re-applied when the lists land.
 */
function setArea(r: Route): void {
  const el = document.documentElement;
  el.dataset.area = r.name === "events" ? `events-${r.kind}` : section(r) === "tools" ? "tools" : r.name === "bossstats" ? "boss" : r.name;
  // Home wears the colour of the boss it headlines (same pick as the page: live, just ended, or next up).
  const boss =
    r.name === "boss"
      ? (bossTypeFor(r.id) ?? bossPrefix(r.id))
      : r.name === "home"
        ? homePicks(body, store.featured).boss?.bossType
        : r.name === "bossstats"
          ? r.type
          : r.name === "rounds"
            ? roundsBoss(r) // a boss's round set wears that boss's tint, like its event pages
            : undefined;
  if (boss) el.dataset.boss = boss;
  else delete el.dataset.boss;
}

function App() {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [r, setR] = useState<Route>(initialRoute);
  const live = useRef<HTMLParagraphElement>(null); // polite live region: the new page's name after an in-site navigation
  const first = useRef(true);
  const [more, setMore] = useState<Menu>(""); // the open menu: phones' "More" sheet, or Tools (both widths)
  const at = useRef(location.pathname);
  // Each menu has a desktop and a phone element; the one laid out at this width is the one in use.
  const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.getClientRects().length);
  useEffect(() => store.subscribe(() => bump(0)), []);
  useEffect(() => onRoute(setR), []);
  useLayoutEffect(() => {
    setArea(r);
    routeCommitted();
    if (first.current) first.current = false;
    else if (live.current) live.current.textContent = backLabel(r); // no re-render for a status line
    if (at.current !== location.pathname) setMore(""); // the menu closes when the page changes
    at.current = location.pathname;
  }, [r]);
  useEffect(() => {
    if (!more) return;
    shown(`[data-menu="${more}"]`)?.querySelector("a")?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      shown(`[data-menu-btn="${more}"]`)?.focus();
      setMore("");
    };
    // Desktop has no scrim: a press anywhere outside the menu and its button closes it.
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.("[data-menu], [data-menu-btn]")) setMore("");
    };
    addEventListener("keydown", esc);
    addEventListener("pointerdown", away);
    return () => (removeEventListener("keydown", esc), removeEventListener("pointerdown", away));
  }, [more]);
  // Every render: the title gets the real name (player, boss…) as soon as that data lands.
  useLayoutEffect(() => {
    const t = tabTitle(r);
    if (document.title !== t) document.title = t;
  });
  // The headline boss is known once /api/now lands (after the first paint on a cold start).
  const homeBoss = r.name === "home" ? homePicks(body, store.featured).boss?.bossType : r.name === "boss" ? bossTypeFor(r.id) : undefined;
  useLayoutEffect(() => setArea(r), [homeBoss]);
  // ?card: just the event card (the Discord notification screenshots it).
  if ((r.name === "boss" || r.name === "race") && new URLSearchParams(location.search).has("card")) return <CardOnly r={r} />;
  return (
    <>
      <a class="skip" href="#main">
        Skip to content
      </a>
      <header class="top">
        <A href="/" class="brand" label="BTD6 Open Data, home">
          <span class="brand-mark">BTD6</span>
          <span class="brand-t">Open Data</span>
        </A>
        <div class="top-tools">
          <A
            href="/me"
            class={r.name === "me" ? "sug-btn me-hdr gbtn gp-blue on" : "sug-btn me-hdr gbtn gp-blue"}
            current={r.name === "me"}
            label="My stats"
            title="My stats"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" />
            </svg>
            <span class="sug-t">My stats</span>
          </A>
          <A
            href="/suggest"
            class={r.name === "suggest" ? "sug-btn gbtn gp-violet on" : "sug-btn gbtn gp-violet"}
            current={r.name === "suggest"}
            label="Suggest an improvement"
            title="Suggest"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              <path d="M12 7v6M9 10h6" />
            </svg>
            <span class="sug-t">Suggest</span>
          </A>
          <span class="top-sep" aria-hidden="true" />
          <ThemeToggle />
        </div>
        <nav aria-label="Sections">
          {NAV.map(([h, label, sec]) => {
            const on = section(r) === sec;
            if (sec === "tools")
              return (
                <span key={h} class="nav-dd">
                  <button
                    type="button"
                    class={on ? "on" : undefined}
                    data-menu-btn="tools"
                    aria-expanded={more === "tools"}
                    aria-controls="tools-dd"
                    onClick={() => setMore(more === "tools" ? "" : "tools")}
                  >
                    <span class="nav-i">{sectionIcon(sec)}</span>
                    {label}
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                  <div class="dd" id="tools-dd" role="group" aria-label="Tools" data-menu="tools" data-open={more === "tools" ? "" : undefined}>
                    {toolLinks(r)}
                  </div>
                </span>
              );
            // aria-current="page" only on the page itself; a detail page (a boss, a player) just keeps the tab lit.
            return (
              <A key={h} href={h} class={on ? "on" : undefined} current={on && location.pathname === h}>
                <span class="nav-i">{sectionIcon(sec)}</span>
                {label}
              </A>
            );
          })}
        </nav>
      </header>
      <nav class="bar" aria-label="Sections">
        {BAR.map(([h, label, sec]) => {
          const on = section(r) === sec;
          return (
            <A key={h} href={h} class={on ? "on" : undefined} current={on && location.pathname === h}>
              {sectionIcon(sec)}
              {label}
            </A>
          );
        })}
        <button
          type="button"
          class={more === "tools" || section(r) === "tools" ? "on" : undefined}
          data-menu-btn="tools"
          aria-expanded={more === "tools"}
          aria-controls="tools-sheet"
          onClick={() => setMore(more === "tools" ? "" : "tools")}
        >
          <ToolsIcon />
          Tools
        </button>
        <button
          type="button"
          class={more === "more" || SHEET.some((n) => n[2] === section(r)) ? "on" : undefined}
          data-menu-btn="more"
          aria-expanded={more === "more"}
          aria-controls="more-sheet"
          onClick={() => setMore(more === "more" ? "" : "more")}
        >
          <MoreIcon />
          More
        </button>
      </nav>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: backdrop click only duplicates Escape */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop, hidden from keyboard and AT */}
      <div class="scrim" hidden={!more} onClick={() => (shown(`[data-menu-btn="${more}"]`)?.focus(), setMore(""))} />
      <div class="sheet" id="tools-sheet" role="group" aria-label="Tools" data-menu="tools" data-open={more === "tools" ? "" : undefined}>
        {toolLinks(r)}
      </div>
      <div class="sheet" id="more-sheet" role="group" aria-label="More sections" data-menu="more" data-open={more === "more" ? "" : undefined}>
        {SHEET.map(([h, label, sec]) => (
          <A key={h} href={h} class={section(r) === sec ? "on" : undefined} current={section(r) === sec && location.pathname === h}>
            {sectionIcon(sec)}
            {label}
          </A>
        ))}
      </div>
      <p class="vh" role="status" aria-live="polite" ref={live} />
      <main id="main" tabIndex={-1} inert={!!more}>
        <BackLink r={r} />
        <Page r={r} />
      </main>
      <footer inert={!!more}>
        <div class="ft-top">
          <p class="ft-brand">
            <A href="/">btd6data.com</A>
            <span>BTD6 Open Data · v{__APP_VERSION__}</span>
          </p>
          <A href="/suggest">Suggest an improvement</A>
        </div>
        <p class="ft-fine">
          Unofficial fan site, not affiliated with Ninja Kiwi. Data and images from the Ninja Kiwi Open Data API; game art © Ninja Kiwi. Times are in your time
          zone.
        </p>
      </footer>
    </>
  );
}

// Boot: last session's data first (instant repeat visits), then the hot bundle (preloaded by index.html).
await Promise.race([store.hydrate(), new Promise((r) => setTimeout(r, 120))]);
void refreshNow(true);
void store.want(needs(initialRoute));
warmFor(initialRoute.name); // this page's sprite sheets first; sprites show text chips until decoded
const root = document.getElementById("app")!;
root.replaceChildren(); // the Worker's text for crawlers (og.ts injectMeta)
render(<App />, root);
warmAllOnIdle();

setInterval(() => document.visibilityState === "visible" && void store.loadNow(), 5 * 60_000);
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void store.loadNow());
// Not on the old workers.dev address: the worker there only retires itself (sw.js).
if ("serviceWorker" in navigator && import.meta.env.PROD && !location.hostname.endsWith(".workers.dev")) void navigator.serviceWorker.register("/sw.js");
