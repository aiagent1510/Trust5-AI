// Stable data folder for the shared vault: outside the install folder, with a
// one-time copy from an older .service-data folder. No secrets in results.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultDataDir, migrateLegacyData, resolveDataDir } from "../service/data-dir.mjs";

test("defaultDataDir keeps data outside the install folder on every system", () => {
  assert.equal(
    defaultDataDir({ env: { APPDATA: "/roam" }, platform: "win32", home: "/home/u" }),
    join("/roam", "TrustFive"),
  );
  assert.equal(defaultDataDir({ env: {}, platform: "linux", home: "/home/u" }), "/home/u/.trustfive");
  assert.equal(
    defaultDataDir({ env: { TRUST5_DATA_DIR: "/custom/dir" }, platform: "win32", home: "/home/u" }),
    "/custom/dir",
  );
});

test("migrateLegacyData copies the vault files once and never overwrites a stable vault", (t) => {
  const base = mkdtempSync(join(tmpdir(), "trust5-data-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const legacy = join(base, "Trust5", ".service-data");
  const stable = join(base, "roam", "TrustFive");
  mkdirSync(join(legacy, "backups"), { recursive: true });
  writeFileSync(join(legacy, "vault.json"), '{"format":"trust5.vault.v1","old":true}');
  writeFileSync(join(legacy, "vault.key"), '{"v":1,"scheme":"dpapi-current-user","data":"x"}');
  writeFileSync(join(legacy, "vault.auto"), "auto\n");
  writeFileSync(join(legacy, "token.txt"), "t".repeat(64));
  writeFileSync(join(legacy, "vault.json.tmp"), "temp file, not carried");
  writeFileSync(join(legacy, "backups", "vault-2026-12-25.json"), '{"copy":1}');

  const first = migrateLegacyData({ dir: stable, legacyDir: legacy });
  assert.equal(first.migrated, true);
  assert.ok(first.copied.includes("vault.json"));
  assert.ok(first.copied.includes("vault.key"));
  assert.ok(first.copied.includes("token.txt"));
  assert.ok(first.copied.includes("backups/vault-2026-12-25.json"));
  assert.equal(first.copied.includes("vault.json.tmp"), false);
  assert.ok(!JSON.stringify(first).includes("t".repeat(64)), "result lists names only, no file contents");
  assert.match(readFileSync(join(stable, "vault.json"), "utf8"), /"old":true/);
  assert.ok(existsSync(join(stable, "vault.key")));
  assert.ok(existsSync(join(stable, "backups", "vault-2026-12-25.json")));

  // A newer vault already in the stable folder is never replaced.
  writeFileSync(join(stable, "vault.json"), '{"format":"trust5.vault.v1","new":true}');
  const again = migrateLegacyData({ dir: stable, legacyDir: legacy });
  assert.equal(again.migrated, false);
  assert.deepEqual(again.copied, []);
  assert.match(readFileSync(join(stable, "vault.json"), "utf8"), /"new":true/);
});

test("resolveDataDir uses the stable folder and carries over an older install folder", (t) => {
  const base = mkdtempSync(join(tmpdir(), "trust5-resolve-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "Trust5");
  const legacy = join(root, ".service-data");
  const home = join(base, "home");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "vault.json"), '{"a":1}');

  const dir = resolveDataDir({ rootDir: root, env: {}, platform: "linux", home });
  assert.equal(dir, join(home, ".trustfive"));
  assert.equal(readFileSync(join(dir, "vault.json"), "utf8"), '{"a":1}');

  // An explicit TRUST5_DATA_DIR is used as given and nothing is copied.
  const explicitDir = join(base, "elsewhere");
  const explicit = resolveDataDir({
    rootDir: root,
    env: { TRUST5_DATA_DIR: explicitDir },
    platform: "linux",
    home,
  });
  assert.equal(explicit, explicitDir);
  assert.equal(existsSync(join(explicitDir, "vault.json")), false);
});
