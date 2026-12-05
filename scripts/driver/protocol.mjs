// Playwright implementation of the conformance suite's driver protocol.
//
// Cases call cases/driver.js `drive(selector, action, ...args)`, which pushes
// `{ id, selector, action, args }` onto `getApp().__driverQueue` and waits for
// `getApp().__driverSettle(id, error)`. The suite's own runner
// (tools/devtools/run.cjs) performs those requests with miniprogram-automator; this
// module performs the same requests in Chrome:
//
// - `tap`: a real CDP touch (touchStart → touchEnd) at the element's centre. Chrome
//   derives pointer events and the click from it exactly as for a finger.
// - `longpress`: a real CDP touch held for LONGPRESS_HOLD_MS before release. Automator
//   holds for 350 ms, the documented threshold; holding longer keeps the release
//   clear of the runtime's 350 ms timer.
// - `touchstart` / `touchmove` / `touchend` with explicit `touches` /
//   `changedTouches`: automator injects these points on the element regardless of
//   where it sits, and the recorded expectations carry those literal coordinates. A
//   real touch can only reach an element at the element's own position, so these
//   actions dispatch touch-type PointerEvents on the element. The point is
//   interpreted in the mini program viewport (the current <fmp-page>), and the
//   runtime's own gesture layer turns it into the mini program touch event.
// - `input`: automator's Element.input calls the component's `input.input` and
//   writes the value directly, without keyboard truncation (the cases note this). The
//   driver focuses the field with a real touch, then writes the native field's value
//   and fires `input`. Typing through page.keyboard would let maxlength truncate the
//   text, which is correct for typing but not what the expectations recorded.
//
// Real touches need the element inside the browser viewport. The suite parks most
// fixtures in a container at `left:-200vw` (automator taps reach it anyway), which no
// scroll can reveal under the page's overflow-x:hidden. For the duration of one
// action the driver shifts the outermost off-screen ancestor into view with the CSS
// `translate` property, scrolls vertically if needed, and afterwards restores both
// the translate and every scroll offset it changed.

export const LONGPRESS_HOLD_MS = 500;
const TAP_HOLD_MS = 40;
const POLL_MS = 80;
// A synthetic pointer id far from Chrome's real touch ids.
const INJECTED_POINTER_BASE = 7000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Resolves `selector` inside the current page (the last rendered <fmp-page>), the
 * scope automator's `currentPage().$(selector)` searches. Returns a diagnostic string
 * instead of an element when nothing matches.
 */
function resolveInPage(selector) {
  // Hidden stack pages are display:none; the one that renders is the current page.
  const pages = Array.from(document.querySelectorAll('.fmp-pages > fmp-page')).filter(page => page.getClientRects().length > 0);
  const scope = pages[pages.length - 1] || document;
  const found = scope.querySelector(selector);
  if (found) return found;
  const stack = typeof getCurrentPages === 'function' ? getCurrentPages().map(page => page.route).join(' -> ') : '?';
  return `stack ${stack}; ${pages.length} rendered page(s); ${document.querySelectorAll(selector).length} match(es) in the whole document`;
}

async function elementFor(page, selector) {
  const handle = await page.evaluateHandle(resolveInPage, selector);
  const element = handle.asElement();
  if (!element) {
    const why = await handle.jsonValue().catch(() => '');
    await handle.dispose();
    throw new Error('Driver found no element ' + selector + (why ? ' (' + why + ')' : ''));
  }
  return element;
}

/** Makes the element reachable by a real touch; runs in the page. Returns undo state. */
function bringIntoReach(el) {
  const pages = Array.from(document.querySelectorAll('.fmp-pages > fmp-page')).filter(page => page.getClientRects().length > 0);
  const viewport = pages[pages.length - 1] || document.documentElement;
  const view = viewport.getBoundingClientRect();
  const scrolls = [];
  for (let node = el.parentElement; node; node = node.parentElement) scrolls.push([node, node.scrollLeft, node.scrollTop]);
  const state = { scrolls, shifted: null };
  const rect = el.getBoundingClientRect();
  if (rect.right <= view.left || rect.left >= view.right) {
    let anchor = el;
    for (let node = el.parentElement; node && node !== viewport; node = node.parentElement) {
      const box = node.getBoundingClientRect();
      if (box.right <= view.left || box.left >= view.right) anchor = node;
      else break;
    }
    const dx = view.left + Math.max(0, (view.width - rect.width) / 2) - rect.left;
    state.shifted = [anchor, anchor.style.translate];
    anchor.style.translate = `${dx}px 0px`;
  }
  window.__fmpDriverReach = state;
}

/** Undoes bringIntoReach; runs in the page. */
function releaseReach() {
  const state = window.__fmpDriverReach;
  delete window.__fmpDriverReach;
  if (!state) return;
  if (state.shifted) state.shifted[0].style.translate = state.shifted[1];
  for (const [node, left, top] of state.scrolls) {
    if (node.scrollLeft !== left || node.scrollTop !== top) node.scrollTo({ left, top, behavior: 'instant' });
  }
}

async function withReach(element, run) {
  await element.evaluate(bringIntoReach);
  try {
    return await run();
  } finally {
    // Let the click Chrome derives from the touch land before the layout moves back.
    await sleep(60);
    await element.evaluate(releaseReach).catch(() => {});
  }
}

/**
 * Brings the element into view and returns its centre in CSS pixels of the browser
 * viewport. Fails when another element covers that point, so a misrouted touch
 * reports the real cause instead of a timeout inside the case.
 */
async function touchPointOf(element, selector) {
  await element.scrollIntoViewIfNeeded().catch(() => {});
  const box = await element.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) throw new Error('Driver cannot touch invisible element ' + selector);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const covered = await element.evaluate((el, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    if (!hit) return 'nothing (outside the viewport)';
    if (el.contains(hit) || hit.contains(el)) return null;
    return hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + (hit.className && typeof hit.className === 'string' ? '.' + hit.className.trim().split(/\s+/).join('.') : '');
  }, { x, y });
  if (covered) throw new Error('Driver touch on ' + selector + ' would land on ' + covered);
  return { x, y };
}

async function realTouch(cdp, point, holdMs) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: point.x, y: point.y, id: 0, radiusX: 1, radiusY: 1, force: 1 }]
  });
  await sleep(holdMs);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Injected touch phase; runs in the page. */
function injectTouch(el, { phase, init, pointerBase }) {
  const pages = Array.from(document.querySelectorAll('.fmp-pages > fmp-page')).filter(page => page.getClientRects().length > 0);
  const viewport = pages[pages.length - 1] || document.documentElement;
  const rect = viewport.getBoundingClientRect();
  const scaleX = viewport.clientWidth ? rect.width / viewport.clientWidth : 1;
  const scaleY = viewport.clientHeight ? rect.height / viewport.clientHeight : 1;
  const changed = (init && init.changedTouches) || (init && init.touches) || [{ identifier: 0, clientX: 0, clientY: 0 }];
  const type = phase === 'touchstart' ? 'pointerdown' : phase === 'touchmove' ? 'pointermove' : phase === 'touchend' ? 'pointerup' : 'pointercancel';
  for (const point of changed) {
    const clientX = point.clientX ?? point.pageX ?? 0;
    const clientY = point.clientY ?? point.pageY ?? 0;
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: pointerBase + (Number(point.identifier) || 0),
      pointerType: 'touch',
      isPrimary: !point.identifier,
      pressure: phase === 'touchend' || phase === 'touchcancel' ? 0 : 0.5,
      button: phase === 'touchmove' ? -1 : 0,
      buttons: phase === 'touchend' || phase === 'touchcancel' ? 0 : 1,
      clientX: rect.left + clientX * scaleX,
      clientY: rect.top + clientY * scaleY
    });
    el.dispatchEvent(event);
  }
}

/**
 * Cancels injected pointers a case left open (wxs.event-responder-touch-sets-style
 * stops after touchmove, as automator allows). Automator's touches are stateless, but
 * the runtime tracks every pointer, so an open one would turn the next real touch into
 * a second finger. Dispatched on the document: the fixture element is usually gone.
 */
function cancelInjected(ids) {
  for (const pointerId of ids) {
    document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, composed: true, pointerId, pointerType: 'touch' }));
  }
}

/** Writes a native field's value the way automator's input.input does; runs in the page. */
function injectValue(el, value) {
  const field = el.matches('input, textarea') ? el : el.querySelector('input, textarea');
  if (!field) throw new Error('No native input inside ' + el.tagName.toLowerCase());
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, String(value));
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: String(value) }));
}

function pointerIdsOf(init) {
  const points = (init && init.changedTouches) || (init && init.touches) || [{ identifier: 0 }];
  return points.map(point => INJECTED_POINTER_BASE + (Number(point.identifier) || 0));
}

async function perform(page, cdp, request, openPointers) {
  const { selector, action } = request;
  const args = request.args || [];
  const continuesGesture = action === 'touchmove' || action === 'touchend' || action === 'touchcancel';
  if (!continuesGesture && openPointers.size) {
    await page.evaluate(cancelInjected, Array.from(openPointers));
    openPointers.clear();
  }
  const element = await elementFor(page, selector);
  try {
    switch (action) {
      case 'tap':
        await withReach(element, async () => realTouch(cdp, await touchPointOf(element, selector), TAP_HOLD_MS));
        return;
      case 'longpress':
        await withReach(element, async () => realTouch(cdp, await touchPointOf(element, selector), LONGPRESS_HOLD_MS));
        return;
      case 'touchstart':
      case 'touchmove':
      case 'touchend':
      case 'touchcancel':
        await element.evaluate(injectTouch, { phase: action, init: args[0] || {}, pointerBase: INJECTED_POINTER_BASE });
        for (const id of pointerIdsOf(args[0])) {
          if (action === 'touchstart') openPointers.add(id);
          else if (action !== 'touchmove') openPointers.delete(id);
        }
        return;
      case 'input': {
        const focusTarget = (await element.$('input, textarea')) || element;
        await withReach(element, async () => {
          await realTouch(cdp, await touchPointOf(focusTarget, selector), TAP_HOLD_MS);
          await element.evaluate(injectValue, args[0] ?? '');
        });
        return;
      }
      default:
        throw new Error('Driver does not implement action ' + action);
    }
  } finally {
    await element.dispose().catch(() => {});
  }
}

/**
 * Polls the app's driver queue and performs each request until the returned stop
 * function is awaited. `log` receives one line per request.
 */
export function startDriver(page, cdp, { log = () => {} } = {}) {
  let running = true;
  const openPointers = new Set();
  const loop = (async () => {
    while (running) {
      await sleep(POLL_MS);
      let requests = [];
      try {
        requests = await page.evaluate(() => {
          const app = typeof getApp === 'function' ? getApp() : null;
          const queue = app && app.__driverQueue;
          return queue ? queue.splice(0, queue.length) : [];
        });
      } catch {
        continue;
      }
      for (const request of requests || []) {
        let error = null;
        const started = Date.now();
        try {
          await perform(page, cdp, request, openPointers);
        } catch (cause) {
          error = String((cause && cause.message) || cause);
        }
        log(`[driver] #${request.id} ${request.action} ${request.selector} ${error ? 'ERROR ' + error : 'ok'} (${Date.now() - started}ms)`);
        await page
          .evaluate(({ id, message }) => getApp().__driverSettle(id, message), { id: request.id, message: error })
          .catch(() => null);
      }
    }
  })();
  return async () => {
    running = false;
    await loop;
    if (openPointers.size) await page.evaluate(cancelInjected, Array.from(openPointers)).catch(() => {});
  };
}
