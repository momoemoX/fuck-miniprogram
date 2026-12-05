// Cold-start checks of the driver profile, ported from the suite's
// tools/devtools/run.cjs (COLD_START_CHECKS). They restart the mini program, which
// the suite page cannot survive, so they run after the suite report is captured.
// Each check returns result entries in the suite report's format, produced by the
// suite page's own verifyColdStart().

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(page, probe, what, arg) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    await sleep(500);
    const value = await page.evaluate(probe, arg).catch(() => null);
    if (value) return value;
  }
  throw new Error(what);
}

export const COLD_START_CHECKS = [
  {
    ids: ['route.page-not-found-app-hook', 'route.page-not-found-wx-listener', 'route.page-not-found-sync-redirect'],
    async run(page) {
      await page.evaluate(() => {
        wx.restartMiniProgram({ path: '/pages/missing-entry/index?tag=probe&from=cold' });
      });
      // App.onPageNotFound redirects to pages/suite/index?fromNotFound=1.
      return waitFor(
        page,
        () => {
          const suite = getCurrentPages().find(entry => entry.route === 'pages/suite/index');
          if (!suite || !suite.entryOptions || suite.entryOptions.fromNotFound !== '1') return null;
          return typeof suite.verifyColdStart === 'function' ? suite.verifyColdStart('page-not-found') : null;
        },
        'App did not recover to pages/suite/index via App.onPageNotFound'
      );
    }
  },
  {
    ids: ['subpackage.independent-cold-start', 'subpackage.independent-default-app-merge'],
    async run(page) {
      await page.evaluate(() => {
        wx.restartMiniProgram({ path: '/indie/page/index?cold=1' });
      });
      const snapshot = await waitFor(
        page,
        () => {
          const top = getCurrentPages().slice(-1)[0];
          return top && top.route === 'indie/page/index' && top.snapshot ? top.snapshot : null;
        },
        'Independent subpackage page did not cold start'
      );
      // Leaving for a main-package page loads the main package and runs App().
      await page.evaluate(() => {
        wx.reLaunch({ url: '/pages/suite/index?fromIndie=1' });
      });
      return waitFor(
        page,
        coldSnapshot => {
          const suite = getCurrentPages().find(entry => entry.route === 'pages/suite/index');
          if (!suite || !suite.entryOptions || suite.entryOptions.fromIndie !== '1') return null;
          return typeof suite.verifyColdStart === 'function' ? suite.verifyColdStart('independent', coldSnapshot) : null;
        },
        'Main package did not load after the independent subpackage cold start',
        snapshot
      );
    }
  }
];

export const COLD_START_IDS = COLD_START_CHECKS.flatMap(check => check.ids);

/**
 * Runs the cold-start checks whose ids are wanted (all when `wanted` is null) and
 * returns their result entries; a check that throws yields FAIL entries carrying the
 * error, as the suite's runner does.
 */
export async function runColdStartChecks(page, wanted, { log = () => {} } = {}) {
  const results = [];
  for (const check of COLD_START_CHECKS) {
    const ids = wanted ? check.ids.filter(id => wanted.includes(id)) : check.ids;
    if (!ids.length) continue;
    log(`[driver] cold-start check ${check.ids.join(', ')}`);
    let entries;
    try {
      entries = await check.run(page);
    } catch (error) {
      entries = check.ids.map(id => ({
        id,
        category: 'behavior',
        baselineConfirmed: false,
        evidence: 'Cold-start check failed',
        status: 'FAIL',
        expected: 'null',
        actual: String((error && error.message) || error)
      }));
    }
    results.push(...entries.filter(entry => ids.includes(entry.id)));
  }
  return results;
}
