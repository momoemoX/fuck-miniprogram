import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

describe('swiper 轮播动画', () => {
  it('autoplay 按 duration 平滑推进、圆点跟随、circular 向前回绕', async () => {
    const page = await openRuntime(browser, {
      'pages/home/index': {
        definition:
          'Page({data:{},changed:function(e){this.changes=(this.changes||[]).concat([[e.detail.current,e.detail.source]])},finished:function(e){this.finishes=(this.finishes||[]).concat([[e.detail.current,e.detail.source]])}})',
        template:
          '<swiper id="sw" indicator-dots autoplay circular interval="800" duration="300" indicator-active-color="#E64C7B" bindchange="changed" bindanimationfinish="finished" style="width:300px;height:100px">' +
          '<swiper-item>A</swiper-item><swiper-item>B</swiper-item><swiper-item>C</swiper-item></swiper>'
      }
    });
    try {
      const samples = await page.evaluate(async () => {
        const swiper = document.querySelector('#sw') as any;
        const viewport = swiper.shadowRoot.querySelector('.viewport') as HTMLElement;
        const positions: number[] = [];
        let lastPosition = -1;
        const began = performance.now();
        await new Promise<void>(done => {
          const tick = () => {
            const position = Math.round(viewport.scrollLeft);
            if (position !== lastPosition) {
              positions.push(position);
              lastPosition = position;
            }
            if (performance.now() - began < 3200) requestAnimationFrame(tick);
            else done();
          };
          requestAnimationFrame(tick);
        });
        return positions;
      });
      // 切换过程经过非整页位置（平滑动画），而不是一步跳到目标
      expect(samples.some(position => position > 300 && position < 600 && position % 300 !== 0)).toBe(true);
      const state = await page.evaluate(() => {
        const swiper = document.querySelector('#sw') as any;
        const dots = [...swiper.shadowRoot.querySelectorAll('.dot')].map((dot: HTMLElement) => (dot.style.background.includes('230') ? 1 : 0)).join('');
        return { dots, current: Number(swiper.getAttribute('current') ?? 0) };
      });
      // 圆点与当前页一致
      expect(state.dots).toBe(Array.from({ length: 3 }, (_, index) => (index === state.current ? 1 : 0)).join(''));
      const events = await page.evaluate(() => ({
        changes: ((window as any).__FMP__.currentPage().changes ?? []) as any[],
        finishes: ((window as any).__FMP__.currentPage().finishes ?? []) as any[]
      }));
      // 自动播放依次推进并在最后一页回绕到第一页
      expect(events.changes.slice(0, 3)).toEqual([
        [1, 'autoplay'],
        [2, 'autoplay'],
        [0, 'autoplay']
      ]);
      // animationfinish 在该次 change 之后交付
      expect(events.finishes.slice(0, 3)).toEqual(events.changes.slice(0, 3));
    } finally {
      await page.close();
    }
  });

  it('手动拖动跨越首尾时按相邻页回绕，圆点聚焦新页', async () => {
    const page = await openRuntime(browser, {
      'pages/home/index': {
        definition: 'Page({data:{cur:0}})',
        template:
          '<swiper id="sw" current="{{cur}}" circular duration="0" indicator-dots indicator-active-color="#E64C7B" style="width:300px;height:100px">' +
          '<swiper-item item-id="a">A</swiper-item><swiper-item item-id="b">B</swiper-item><swiper-item item-id="c">C</swiper-item></swiper>'
      }
    });
    const readDots = () =>
      page
        .locator('#sw')
        .evaluate(el =>
          Array.from((el as any).shadowRoot.querySelectorAll('.dot') as NodeListOf<HTMLElement>)
            .map(dot => (dot.style.background.includes('230') ? 1 : 0))
            .join('')
        );
    try {
      const box = (await page.locator('#sw').boundingBox())!;
      // 第一页向右拖：回到最后一页
      await page.mouse.move(box.x + 40, box.y + 50);
      await page.mouse.down();
      await page.mouse.move(box.x + 280, box.y + 50, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.locator('#sw').getAttribute('current'), { timeout: 3000 }).toBe('2');
      expect(await readDots()).toBe('001');
      // 最后一页向左拖：前进回第一页
      await page.mouse.move(box.x + 260, box.y + 50);
      await page.mouse.down();
      await page.mouse.move(box.x + 20, box.y + 50, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.locator('#sw').getAttribute('current'), { timeout: 3000 }).toBe('0');
      expect(await readDots()).toBe('100');
    } finally {
      await page.close();
    }
  });
});
