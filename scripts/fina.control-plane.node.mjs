import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { atLeast, buildRuntimeEnvironment, findRoot, parseToml, resolveProject, selectProfile } from "./fina.mjs";
import { loadLocalEnv } from "./dev-http.mjs";
import { applyRuntimeEnvironment } from "./lib/runtime-env.mjs";
import { tauriAppDataDir } from "./lib/local-env.mjs";

const execFileAsync = promisify(execFile);
const launcher = join(process.cwd(), "scripts", "fina.mjs");

test("default runtime scripts do not launch or build a parallel nip-engine", async () => {
  const { readFile } = await import("node:fs/promises");
  const packageJson = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8"));
  const scripts = packageJson.scripts;
  assert.equal(scripts["nip:http"], undefined);
  assert.equal(scripts["mcp:sidecar:nip"], undefined);
  assert.doesNotMatch(scripts["dev:all"], /\bnip:http\b/);
  assert.doesNotMatch(scripts["mcp:sidecar:engines"], /mcp:sidecar:nip/);
  assert.match(scripts["dev:all"], /mcp:http:fina-scraper/);
  assert.match(scripts["mcp:sidecar:engines"], /mcp:sidecar:fina-scraper/);

  const tauriConfig = JSON.parse(await readFile(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"));
  assert.ok(tauriConfig.bundle.externalBin.includes("binaries/fina-scraper"));
  assert.equal(tauriConfig.bundle.externalBin.some((binary) => binary.includes("nip-engine")), false);
});

test("Tauri fina-scraper binding matches the Vite API proxy port", async () => {
  const { readFile } = await import("node:fs/promises");
  const [viteConfig, tauriRuntime, webLauncher] = await Promise.all([
    readFile(join(process.cwd(), "vite.config.ts"), "utf8"),
    readFile(join(process.cwd(), "src-tauri", "src", "nip_http.rs"), "utf8"),
    readFile(join(process.cwd(), "scripts", "dev-http.mjs"), "utf8"),
  ]);
  assert.match(viteConfig, /DEFAULT_FINA_SCRAPER_HTTP_PORT\s*=\s*'8794'/);
  assert.match(viteConfig, /loadEnv\(mode, process\.cwd\(\), ''\)/);
  assert.match(tauriRuntime, /DEFAULT_FINA_SCRAPER_HTTP_PORT:\s*u16\s*=\s*8794/);
  assert.match(tauriRuntime, /configured_fina_scraper_http_port\(app\)/);
  assert.match(tauriRuntime, /engine_env\(app\)/);
  assert.match(webLauncher, /FINA_SCRAPER_HTTP_PORT\s*\?\?\s*8794/);
});

function configText(overrides = "") {
  return `
[project]
name = "fina-builder"
config_version = 1
version_source = "package.json"

[toolchain]
node_min = "22.19.0"
rust_toolchain_file = "rust-toolchain.toml"
python_manager = "uv"

[paths]
frontend = "."
rust_workspace = "."
rust_target = "modules/target"
skills = "skills"
modules = "modules"
qlib = "modules/tac-qlib"
local_data = ".fina/data"
experiment_repository = ".fina/experiments"

[mcp]
manifest = ".mcp.json"

[profiles.development]
use_source_modules = true
build_mode = "debug"
data_root = ".fina/data"

[profiles.ci]
use_source_modules = true
build_mode = "release"
data_root = ".fina/ci-data"

[profiles.packaged]
use_source_modules = false
build_mode = "release"
data_root = "platform-data"

[commands]
help = "npm run lint"
${overrides}
`;
}

async function cli(args, cwd, env = process.env) {
  return execFileAsync(process.execPath, [launcher, ...args], { cwd, env });
}

test("parses the supported TOML subset and preserves arrays", () => {
  const parsed = parseToml('[section]\nname = "fina"\nflag = true\nitems = ["a", "b"]');
  assert.deepEqual(parsed, { section: { name: "fina", flag: true, items: ["a", "b"] } });
});

test("finds fina.toml from a descendant directory", async () => {
  const root = await mkdtemp(join("/tmp", "fina-root-"));
  const nested = join(root, "one", "two");
  await mkdir(nested, { recursive: true });
  await writeFile(join(root, "fina.toml"), configText());
  assert.equal(findRoot(nested), root);
  await rm(root, { recursive: true, force: true });
});

test("selects known profiles and rejects unknown profiles", () => {
  const config = { profiles: { development: { data_root: ".fina/data" }, ci: { data_root: ".fina/ci-data" } } };
  assert.equal(selectProfile(config, "ci").values.data_root, ".fina/ci-data");
  assert.throws(() => selectProfile(config, "missing"), /unknown profile 'missing'/);
});

test("derives profile-aware service paths without credentials", () => {
  const root = "/tmp/fina-runtime";
  const config = parseToml(configText());
  const project = resolveProject({ root, config, configPath: join(root, "fina.toml") }, "ci");
  const env = buildRuntimeEnvironment(project, {});
  assert.equal(env.FINA_DATA_ROOT, join(root, ".fina", "ci-data"));
  assert.equal(env.TAC_LAKE_DIR, join(root, ".fina", "ci-data", "lake"));
  assert.equal(env.FINA_PROFILE_TAC_LAKE_DIR, join(root, ".fina", "ci-data", "lake"));
  assert.equal(env.NIP_DATA_DIR, join(root, ".fina", "ci-data", "nip", "lake", "_nip"));
  assert.equal(env.NIP_LAKE_DIR, join(root, ".fina", "ci-data", "nip", "lake"));
  assert.equal(env.TAC_ENGINE_BIN, join(root, "modules", "target", "release", "tac-engine"));
  // The scraper binary is resolved at spawn time unless the caller supplied
  // an explicit override, so a not-yet-built checkout still gets the
  // resolver's actionable "binary missing" message instead of a stale path.
  assert.equal(env.FINA_SCRAPER_BIN, undefined);
  assert.equal(env.TAC_QLIB_PYTHON_BIN, join(root, "modules", ".venv", "bin", "python"));
  assert.equal(Object.keys(env).some((key) => /KEY|SECRET|TOKEN|PASSWORD/i.test(key)), false);
});

test("packaged profile defaults to Tauri app data and derives NIP_DATA_DIR", () => {
  const root = "/tmp/fina-packaged";
  const config = parseToml(configText());
  const project = resolveProject({ root, config, configPath: join(root, "fina.toml") }, "packaged");
  const env = buildRuntimeEnvironment(project, {});
  assert.equal(env.NIP_LAKE_DIR, join(tauriAppDataDir(), "NIPLake"));
  assert.equal(env.NIP_DATA_DIR, join(tauriAppDataDir(), "NIPLake", "_nip"));
  assert.equal(project.paths.tac_lake, join(root, "platform-data", "lake"));
});

test("preserves explicit service path and binary overrides", () => {
  const root = "/tmp/fina-runtime-overrides";
  const config = parseToml(configText());
  const project = resolveProject({ root, config, configPath: join(root, "fina.toml") });
  const env = buildRuntimeEnvironment(project, {
    TAC_LAKE_DIR: "/tmp/custom-lake",
    TAC_ENGINE_BIN: "/tmp/custom-tac-engine",
    FINA_SCRAPER_BIN: "/tmp/custom-fina-scraper",
  });
  assert.equal(env.TAC_LAKE_DIR, "/tmp/custom-lake");
  assert.equal(env.FINA_PROFILE_TAC_LAKE_DIR, "");
  assert.equal(env.TAC_ENGINE_BIN, "/tmp/custom-tac-engine");
  assert.equal(env.FINA_SCRAPER_BIN, "/tmp/custom-fina-scraper");
  assert.equal(env.NIP_DATA_DIR, join(root, ".fina", "data", "nip", "lake", "_nip"));
});

test("dev-http dotenv replaces only the launcher profile lake default", async () => {
  const root = await mkdtemp(join("/tmp", "fina-dev-http-env-"));
  await mkdir(join(root, "modules", "tac-engine"), { recursive: true });
  await writeFile(join(root, ".env"), "TAC_LAKE_DIR=/env/lake\nTAC_LAKE_START_DATE=2000-01-03\nSHARED=root\n");
  await writeFile(join(root, "modules", "tac-engine", ".env"), "TAC_LAKE_DIR=/module/lake\nTAC_LAKE_START_DATE=2010-01-01\n");

  const profileEnv = {
    FINA_PROFILE_TAC_LAKE_DIR: "/profile/lake",
    TAC_LAKE_DIR: "/profile/lake",
    SHARED: "shell",
  };
  loadLocalEnv(root, profileEnv, { cwd: root });
  assert.equal(profileEnv.TAC_LAKE_DIR, "/env/lake");
  assert.equal(profileEnv.TAC_LAKE_START_DATE, "2000-01-03");
  assert.equal(profileEnv.SHARED, "shell");

  const explicitEnv = { TAC_LAKE_DIR: "/explicit/lake" };
  loadLocalEnv(root, explicitEnv, { cwd: root });
  assert.equal(explicitEnv.TAC_LAKE_DIR, "/explicit/lake");
  assert.equal(explicitEnv.TAC_LAKE_START_DATE, "2000-01-03");
  await rm(root, { recursive: true, force: true });
});

test("dotenv order is cwd, app data, checkout, then submodules", async () => {
  const root = await mkdtemp(join("/tmp", "fina-env-order-"));
  const cwd = join(root, "cwd");
  const appData = join(root, "app-data");
  await mkdir(cwd, { recursive: true });
  await mkdir(appData, { recursive: true });
  await mkdir(join(root, "modules", "tac-engine"), { recursive: true });
  await writeFile(join(cwd, ".env"), "ORDER=cwd\n");
  await writeFile(join(appData, ".env"), "ORDER=app-data\nAPP_ONLY=yes\n");
  await writeFile(join(root, ".env"), "ORDER=checkout\nCHECKOUT_ONLY=yes\n");
  await writeFile(join(root, "modules", "tac-engine", ".env"), "ORDER=tac-engine\nTAC_ONLY=yes\n");
  const env = {};
  loadLocalEnv(root, env, { cwd, appDataDir: appData });
  assert.equal(env.ORDER, "cwd");
  assert.equal(env.APP_ONLY, "yes");
  assert.equal(env.CHECKOUT_ONLY, "yes");
  assert.equal(env.TAC_ONLY, "yes");
  await rm(root, { recursive: true, force: true });
});

test("sidecar runtime environment loads .env and fills profile defaults", async () => {
  const root = await mkdtemp(join("/tmp", "fina-sidecar-env-"));
  await writeFile(join(root, "fina.toml"), configText());
  await writeFile(join(root, ".env"), "NIP_LAKE_DIR=./custom/nip-lake\nNIP_DATA_DIR=/retired/nip\nAPCA_API_KEY_ID=local-test-key\n");
  // `.mcp.json` can pass an unexpanded placeholder; the launcher treats it as
  // unset so the checkout `.env`/profile default still wins.
  const env = { NIP_LAKE_DIR: "${NIP_LAKE_DIR}" };
  const { project } = applyRuntimeEnvironment(root, env, undefined, { cwd: root });
  assert.ok(project);
  assert.equal(env.NIP_LAKE_DIR, join(root, "custom", "nip-lake"));
  assert.equal(env.NIP_DATA_DIR, join(root, "custom", "nip-lake", "_nip"));
  assert.equal(env.TAC_LAKE_DIR, join(root, ".fina", "data", "lake"));
  assert.equal(env.FINA_DATA_ROOT, join(root, ".fina", "data"));
  assert.equal(env.APCA_API_KEY_ID, "local-test-key");
  await rm(root, { recursive: true, force: true });
});

test("compares toolchain versions numerically", () => {
  assert.equal(atLeast("22.19.0", "22.19.0"), true);
  assert.equal(atLeast("22.20.0", "22.19.0"), true);
  assert.equal(atLeast("22.18.9", "22.19.0"), false);
});

test("config --json reports the selected profile and resolved data root", async () => {
  const root = await mkdtemp(join("/tmp", "fina-config-"));
  await writeFile(join(root, "fina.toml"), configText());
  const { stdout } = await cli(["--profile", "ci", "config", "--json"], root);
  const output = JSON.parse(stdout);
  assert.equal(output._resolved.profile, "ci");
  // macOS resolves /tmp to /private/tmp when a child process starts with that
  // cwd, so compare against the canonical root.
  assert.equal(output._resolved.data_root, join(await realpath(root), ".fina", "ci-data"));
  await rm(root, { recursive: true, force: true });
});

test("malformed config fails with a source location", async () => {
  const root = await mkdtemp(join("/tmp", "fina-invalid-"));
  await writeFile(join(root, "fina.toml"), "[project]\nname = \"fina-builder\"\ninvalid");
  await assert.rejects(cli(["config", "--json"], root), /expected a section or key = value/);
  await rm(root, { recursive: true, force: true });
});

test("doctor --json returns a structured result for a checkout", async () => {
  const root = await mkdtemp(join("/tmp", "fina-doctor-"));
  await mkdir(join(root, "skills"));
  await writeFile(join(root, "package.json"), "{}");
  await writeFile(join(root, "rust-toolchain.toml"), "[toolchain]\nchannel = \"stable\"\n");
  await writeFile(join(root, ".mcp.json"), "{}\n");
  await writeFile(join(root, "fina.toml"), configText());
  // Scrub any ambient FINA_SCRAPER_BIN so the "binary missing" expectation
  // holds even when the developer's shell points at a built binary.
  const scrubbedEnv = { ...process.env };
  delete scrubbedEnv.FINA_SCRAPER_BIN;
  // doctor exits 1 here (no binary in the temp checkout, and the test
  // shell may lack cargo on PATH); capture stdout from the rejection.
  let stdout;
  try {
    ({ stdout } = await cli(["--profile=development", "doctor", "--json"], root, scrubbedEnv));
  } catch (error) {
    stdout = error.stdout;
  }
  const output = JSON.parse(stdout);
  assert.equal(output.profile, "development");
  assert.equal(typeof output.ok, "boolean");
  assert.ok(Array.isArray(output.checks));
  // Revamp F1: doctor reports the fina-scraper sidecar binary and the lake
  // dir. The temp checkout has no binary, so the check is present but failing.
  const checkNames = output.checks.map((check) => check.name);
  assert.ok(checkNames.includes("fina-scraper binary"));
  assert.ok(checkNames.includes("NIP_LAKE_DIR"));
  assert.equal(output.checks.find((check) => check.name === "fina-scraper binary").ok, false);
  assert.equal(output.checks.find((check) => check.name === "NIP_LAKE_DIR").ok, true);
  await rm(root, { recursive: true, force: true });
});
