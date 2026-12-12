// Release gates in one run, with a summary at the end (the report the owner reads; nothing is written to git).
//
//   node scripts/gates.ts              before deploy: types, contracts, unit tests + coverage, lint + format, dependency
//                                      audit, SAST + secrets (Semgrep), build, offline e2e (incl. the layout sweep)
//   node scripts/gates.ts live <url>   after deploy: smoke + live e2e
//
// Each step's full output goes to .wrangler/gates/<step>.log. Exit code 1 when a step FAILs; WARN doesn't fail.
// Every step runs even after a failure (one report with everything), except the e2e when the build failed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOGS = join(root, ".wrangler/gates");
mkdirSync(LOGS, { recursive: true });
const SEMGREP = join(root, process.platform === "win32" ? ".venv-tools/Scripts/semgrep.exe" : ".venv-tools/bin/semgrep");
const LIVE = process.argv[2] === "live";
const URL_ = process.argv[3] ?? "";

type Status = "PASS" | "WARN" | "FAIL" | "SKIP";
type Judge = (log: string, code: number) => [Status, string];
type Step = { name: string; cmd: string; env?: Record<string, string>; judge?: Judge; skip?: () => string | false };

const grab = (log: string, re: RegExp) => log.match(re)?.[1];

const audit =
  (bad: Status): Judge =>
  (l, c) => {
    const sev = ["critical", "high", "moderate", "low"]
      .map((s) => [s, (l.match(new RegExp(`Severity: ${s}`, "g")) ?? []).length] as const)
      .filter(([, k]) => k);
    return [c ? bad : "PASS", sev.length ? sev.map(([s, k]) => `${k} ${s}`).join(", ") : "0 vulnerabilities"];
  };

const e2e: Judge = (l, c) => {
  if (!c && /Every navigation opened from memory/.test(l)) return ["PASS", "every navigation instant · layout sweep 1280/390/360 px clean"];
  const problems = l.split("\n").filter((x) => /^(\d+ px |layout sweep|NOT INSTANT|light |mobile |page error|CSP)/.test(x));
  return ["FAIL", problems.length ? `${problems.length} problem(s), first: ${problems[0].slice(0, 160)}` : "crashed (see log)"];
};

const steps: Step[] = LIVE
  ? [
      { name: "smoke", cmd: `node scripts/smoke.ts ${URL_}`, skip: () => !URL_ && "no URL given" },
      { name: "live e2e", cmd: "node scripts/e2e.ts", env: { E2E_BASE: URL_ }, judge: e2e, skip: () => !URL_ && "no URL given" },
    ]
  : [
      { name: "types", cmd: "npx tsc -p ." },
      { name: "contracts", cmd: "npm run validate" },
      {
        name: "unit tests + coverage",
        cmd: "npm test",
        judge: (l, c) => {
          const all = l.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/);
          const cov = all ? `lines ${all[1]}% · branches ${all[2]}% · functions ${all[3]}%` : "no coverage table";
          const low = l.match(/coverage for \w+ \([\d.]+%\) does not meet[^\n]*/g);
          return [
            c ? "FAIL" : "PASS",
            `${grab(l, /ℹ tests (\d+)/) ?? "?"} tests, ${grab(l, /ℹ fail (\d+)/) ?? "?"} failed · ${cov}${low ? ` · ${low.join("; ")}` : ""}`,
          ];
        },
      },
      {
        name: "lint + format (Biome)",
        cmd: "npx biome ci --error-on-warnings --max-diagnostics=30",
        judge: (l, c) => [
          c ? "FAIL" : "PASS",
          [/Found (\d+ errors?)/, /Found (\d+ warnings?)/, /Found (\d+ infos?)/]
            .map((re) => grab(l, re))
            .filter(Boolean)
            .join(", ") ||
            (grab(l, /(Checked \d+ files)/) ?? ""),
        ],
      },
      { name: "deps shipped (npm audit)", cmd: "npm audit --omit=dev --audit-level=high", judge: audit("FAIL") },
      { name: "deps tooling (npm audit)", cmd: "npm audit --audit-level=high", judge: audit("WARN") },
      {
        name: "SAST + secrets (Semgrep)",
        cmd: `"${SEMGREP}" scan --config p/typescript --config p/javascript --config p/xss --config p/secrets --metrics=off --error --exclude web/src/art --exclude web/src/data --exclude docs/api/fixtures src web/src scripts test migrations`,
        env: { PYTHONUTF8: "1" },
        judge: (l, c) => [
          c ? "FAIL" : "PASS",
          `${grab(l, /Findings: (\d+)/) ?? "?"} findings · ${grab(l, /Rules run: (\d+)/) ?? "?"} rules · ${grab(l, /Targets scanned: (\d+)/) ?? "?"} files`,
        ],
        skip: () => !existsSync(SEMGREP) && "Semgrep not installed (setup in CLAUDE.md)",
      },
      { name: "build", cmd: "npm run build", judge: (l, c) => [c ? "FAIL" : "PASS", grab(l, /(built in [\d.]+\s*m?s)/) ?? ""] },
      {
        name: "offline e2e",
        cmd: "node scripts/e2e.ts",
        judge: e2e,
        skip: () => rows.some((r) => r.step === "build" && r.status === "FAIL") && "build failed",
      },
    ];

const rows: { step: string; status: Status; secs: string; detail: string }[] = [];
for (const s of steps) {
  const why = s.skip?.();
  if (why) {
    rows.push({ step: s.name, status: "FAIL", secs: "", detail: `not run: ${why}` });
    continue;
  }
  console.log(`… ${s.name}`);
  const log = join(LOGS, `${s.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.log`);
  const t0 = Date.now();
  const r = spawnSync(s.cmd, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    env: { ...process.env, ...s.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    maxBuffer: 256 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  writeFileSync(log, out);
  const code = r.status ?? 1;
  const [status, detail]: [Status, string] = s.judge
    ? s.judge(out, code)
    : code
      ? [
          "FAIL",
          out
            .split("\n")
            .find((x) => /error/i.test(x))
            ?.trim()
            .slice(0, 160) ?? "",
        ]
      : ["PASS", ""];
  rows.push({
    step: s.name,
    status,
    secs: `${Math.round((Date.now() - t0) / 1000)}s`,
    detail: status === "PASS" ? detail : `${detail} → ${relative(root, log)}`,
  });
}

const w = Math.max(...rows.map((r) => r.step.length));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
console.log(`\nRelease gates, ${LIVE ? `live ${URL_}` : "pre-deploy"}, site v${version}`);
for (const r of rows) console.log(`${r.status.padEnd(4)}  ${r.step.padEnd(w)}  ${r.secs.padStart(4)}  ${r.detail}`);
const failed = rows.filter((r) => r.status === "FAIL").length;
console.log(failed ? `\n${failed} gate(s) FAILED: do not deploy.` : "\nAll gates passed.");
process.exitCode = failed ? 1 : 0;
