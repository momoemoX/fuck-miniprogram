import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;

const definition = `Page({
  data: { triggered: false, style: 'black', background: '' },
  onLoad() { this.trace = []; },
  record(type, e) { this.trace.push(type + (e && e.detail && e.detail.dy !== undefined ? ':' + e.detail.dy : '')); },
  onPulling(e) { this.record('pulling', e); },
  onRefresh(e) { this.record('refresh', e); },
  onAbort(e) { this.record('abort', e); },
  onRestore(e) { this.record('restore', e); },
  onScroll() { this.record('scroll'); },
  onTap() { this.record('tap'); }
})`;

const template =
  '<scroll-view id="sv" scroll-y style="height:150px" refresher-enabled refresher-threshold="45"' +
  ' refresher-triggered="{{triggered}}" refresher-default-style="{{style}}" refresher-background="{{background}}"' +
  ' bindrefresherpulling="onPulling" bindrefresherrefresh="onRefresh" bindrefresherabort="onAbort"' +
  ' bindrefresherrestore="onRestore" bindscroll="onScroll">' +
  '<view id="tap-target" style="height:44px;background:#ddd" bindtap="onTap">tap</view>' +
  '<view style="height:600px;background:#eee">tall</view>' +
  '</scroll-view>';

async function pull(target: Page, distance: number, steps = 8) {
  const box = await target.locator('#sv').boundingBox();
  const cdp = await target.context().newCDPSession(target);
  const x = box!.x + box!.width / 2;
  const y0 = box!.y + 20;
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }]
    });
  await touch('touchStart', y0);
  for (let i = 1; i <= steps; i++) {
    await touch('touchMove', y0 + (distance * i) / steps);
    await target.waitForTimeout(16);
  }
  await touch('touchEnd', y0 + distance);
  await target.waitForTimeout(200);
  await cdp.detach();
}

async function mousePull(target: Page, distance: number, steps = 8) {
  const box = await target.locator('#sv').boundingBox();
  const x = box!.x + box!.width / 2;
  const y0 = box!.y + 20;
  await target.mouse.move(x, y0);
  await target.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await target.mouse.move(x, y0 + (distance * i) / steps, { steps: 1 });
    await target.waitForTimeout(16);
  }
  await target.mouse.up();
  await target.waitForTimeout(200);
}

const trace = (target: Page) => target.evaluate(() => (window as any).__FMP__.currentPage().trace as string[]);
const refresherState = (target: Page) =>
  target.evaluate(() => {
    const host = document.querySelector('#sv') as HTMLElement;
    const refresher = host.querySelector('.fmp-scroll-refresher') as HTMLElement | null;
    const indicator = host.querySelector('.fmp-scroll-refresher-indicator') as HTMLElement | null;
    return {
      height: refresher ? refresher.style.height : null,
      background: refresher ? refresher.style.background : null,
      indicatorColor: indicator ? indicator.style.color : null,
      indicatorDisplay: indicator ? indicator.style.display : null,
      spinning: indicator ? indicator.classList.contains('is-refreshing') : null
    };
  });

beforeAll(async () => {
  browser = await launchBrowser();
});
beforeEach(async () => {
  page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});

describe('scroll-view 下拉刷新', () => {
  it('下拉过阈值先连续派发 pulling，松手触发 refresh 并停在刷新态', async () => {
    await pull(page, 120);
    const events = await trace(page);
    expect(events.filter(e => e.startsWith('pulling')).length).toBeGreaterThan(1);
    expect(events[events.length - 1]).toBe('refresh:120');
    const state = await refresherState(page);
    expect(state.height).toBe('65px');
    expect(state.spinning).toBe(true);
  });

  it('下拉不足阈值只派发 abort 并回弹到 0', async () => {
    await pull(page, 30);
    const events = await trace(page);
    expect(events[events.length - 1]).toBe('abort:30');
    expect(events.some(e => e.startsWith('refresh'))).toBe(false);
    expect((await refresherState(page)).height).toBe('0px');
  });

  it('refresher-triggered 置 false 结束刷新并派发 restore', async () => {
    await pull(page, 120);
    await page.evaluate(() => (window as any).__FMP__.currentPage().setData({ triggered: false }));
    await page.waitForTimeout(120);
    const events = await trace(page);
    expect(events[events.length - 1]).toBe('restore:120');
    expect((await refresherState(page)).height).toBe('0px');
  });

  it('桌面鼠标拖拽下拉同样派发 pulling 并触发 refresh', async () => {
    await mousePull(page, 120);
    const events = await trace(page);
    expect(events.filter(e => e.startsWith('pulling')).length).toBeGreaterThan(1);
    expect(events[events.length - 1]).toBe('refresh:120');
    expect((await refresherState(page)).height).toBe('65px');
  });

  it('顶部点击仍派发 tap，不被下拉手势吞掉', async () => {
    const box = await page.locator('#tap-target').boundingBox();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.waitForTimeout(150);
    expect(await trace(page)).toContain('tap');
  });

  it('鼠标在已滚动位置只拖动内容，不派发刷新事件', async () => {
    await page.evaluate(() => {
      (document.querySelector('#sv') as HTMLElement).scrollTop = 80;
    });
    await page.waitForTimeout(120);
    await mousePull(page, 120);
    const events = await trace(page);
    expect(events.some(e => e.startsWith('pulling') || e.startsWith('refresh') || e.startsWith('abort'))).toBe(false);
    expect(await page.evaluate(() => (document.querySelector('#sv') as HTMLElement).scrollTop)).toBeLessThan(80);
  });

  it('已经滚动出去时下拉不接管手势也不派发刷新事件', async () => {
    await page.evaluate(() => {
      (document.querySelector('#sv') as HTMLElement).scrollTop = 80;
    });
    await page.waitForTimeout(120);
    await pull(page, 120);
    const events = await trace(page);
    expect(events.some(e => e.startsWith('pulling') || e.startsWith('refresh') || e.startsWith('abort'))).toBe(false);
  });

  it('triggerRefresh / closeRefresh 只改状态，不派发 bind 事件', async () => {
    const result = await page.evaluate(async () => {
      const host = document.querySelector('#sv') as any;
      host.triggerRefresh({ duration: 0 });
      await new Promise(r => setTimeout(r, 30));
      const during = host.querySelector('.fmp-scroll-refresher').style.height;
      host.closeRefresh();
      await new Promise(r => setTimeout(r, 30));
      return { during, after: host.querySelector('.fmp-scroll-refresher').style.height, trace: (window as any).__FMP__.currentPage().trace };
    });
    expect(result.during).toBe('65px');
    expect(result.after).toBe('0px');
    expect(result.trace).toEqual([]);
  });

  it('refresher-default-style 与 refresher-background 生效', async () => {
    await page.evaluate(() => (window as any).__FMP__.currentPage().setData({ style: 'white', background: '#f7f7f7' }));
    await page.waitForTimeout(60);
    const white = await refresherState(page);
    expect(white.indicatorColor).toBe('rgb(255, 255, 255)');
    expect(white.background).toBe('rgb(247, 247, 247)');
    await page.evaluate(() => (window as any).__FMP__.currentPage().setData({ style: 'none' }));
    await page.waitForTimeout(60);
    expect((await refresherState(page)).indicatorDisplay).toBe('none');
  });

  it('slot="refresher" 的自定义节点被接管并顶替默认指示器', async () => {
    const custom = await page.evaluate(() => {
      const host = document.querySelector('#sv') as HTMLElement;
      const node = document.createElement('div');
      node.setAttribute('slot', 'refresher');
      node.id = 'custom-refresher';
      node.textContent = 'loading';
      host.appendChild(node);
      return new Promise<string>(resolve => {
        setTimeout(() => {
          const refresher = host.querySelector('.fmp-scroll-refresher') as HTMLElement;
          resolve(
            (refresher.querySelector('#custom-refresher') ? 'adopted' : 'missing') +
              '|' +
              (refresher.querySelector('.fmp-scroll-refresher-indicator') ? 'indicator' : 'no-indicator')
          );
        }, 60);
      });
    });
    expect(custom).toBe('adopted|no-indicator');
  });
});
