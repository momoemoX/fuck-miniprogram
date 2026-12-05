// Derived app profiles (tools/profiles/build.cjs in the suite). The suite's default
// app.json keeps tabBar.custom=true, so the native tabBar control case only runs in a
// project copy whose app.json the suite's own profile patch rewrites. The patch is
// loaded from the suite and applied to our temporary copy; the suite checkout is not
// touched.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/** Case ids registered only under each profile (pages/suite/index.js). */
export const PROFILE_CASES = {
  'native-tabbar': ['tabbar.native-controls-roundtrip']
};

/**
 * Copies `srcDir` (an already prepared suite copy) to `dstDir` and applies the
 * suite's patch for `name` to its app.json.
 */
export function materializeProfile(suiteDir, name, srcDir, dstDir) {
  const require = createRequire(import.meta.url);
  const { PROFILES } = require(path.join(suiteDir, 'tools/profiles/build.cjs'));
  const profile = PROFILES[name];
  if (!profile) throw new Error(`Unknown suite profile '${name}' (known: ${Object.keys(PROFILES).join(', ')})`);
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.cpSync(srcDir, dstDir, { recursive: true });
  const appJsonPath = path.join(dstDir, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  profile.patch(appJson);
  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2) + '\n');
  return dstDir;
}
