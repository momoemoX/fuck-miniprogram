import { describe, expect, it } from 'vitest';
import { launchBrowser, openRuntime } from '../browser';
import { motionTokens, metricTokens, platformFamily, usePlatform } from '../../packages/engine/src/runtime/native/tokens';

const ANDROID_DEVICE = {
  model: 'Pixel 7',
  system: 'Android 14',
  platform: 'android',
  screenWidth: 412,
  screenHeight: 915,
  pixelRatio: 2.625,
  statusBarHeight: 24,
  safeAreaBottom: 0
};

const pageDef = `Page({ data: { ready: true } })`;
const template = `<view class="home">home</view>`;

describe('平台令牌', () => {
  it('按 systemInfo.platform 归到 iOS / Android 两套', () => {
    expect(platformFamily('android')).toBe('android');
    expect(platformFamily('Android 14')).toBe('android');
    expect(platformFamily('ohos')).toBe('android');
    expect(platformFamily('ios')).toBe('ios');
    expect(platformFamily('devtools')).toBe('ios');
    expect(platformFamily(undefined)).toBe('ios');
  });

  it('两套令牌只在节奏上有差异，不是复制一份', () => {
    const restore = usePlatform('ios');
    const ios = { ...motionTokens() };
    const iosMetric = { ...metricTokens() };
    const restoreAndroid = usePlatform('android');
    const android = motionTokens();
    const androidMetric = metricTokens();
    restoreAndroid();
    restore();

    expect(ios.sheetEnter).toBeGreaterThan(android.sheetEnter);
    expect(ios.dismissDistance).toBeLessThan(android.dismissDistance);
    expect(ios.springStiffness).toBeLessThan(android.springStiffness);
    expect(iosMetric.navigationBarHeight).toBe(44);
    expect(androidMetric.navigationBarHeight).toBe(48);
    expect(androidMetric.dialogRadius).toBeLessThan(iosMetric.dialogRadius);
  });
});

describe('运行时按设备平台渲染', () => {
  it('默认设备按 iOS 度量渲染，预览层吃到 240ms 进场', async () => {
    const browser = await launchBrowser();
    const page = await openRuntime(browser, { 'pages/home/index': { definition: pageDef, template } });
    const metrics = await page.evaluate(() => {
      const nav = document.querySelector('.fmp-navbar')!;
      return {
        nav: getComputedStyle(nav).height,
        tab: getComputedStyle(document.querySelector('.fmp-tabbar') ?? nav).height
      };
    });
    expect(metrics.nav).toBe('44px');

    await page.evaluate(() => {
      void (window as any).wx.previewImage({ urls: ['data:image/gif;base64,R0lGODlhAQABAAAAACw='] });
    });
    await expect.poll(() => page.locator('.fmp-preview').count()).toBe(1);
    const fade = await page.locator('.fmp-preview').evaluate(el => getComputedStyle(el).getPropertyValue('--fmp-preview-fade').trim());
    expect(fade).toBe('240ms');
    await browser.close();
  }, 60000);

  it('android 档位切换到 48px 导航栏、4px 弹窗圆角与 220ms 预览进场', async () => {
    const browser = await launchBrowser();
    const page = await openRuntime(
      browser,
      { 'pages/home/index': { definition: pageDef, template } },
      {},
      { device: ANDROID_DEVICE }
    );
    const info = await page.evaluate(() => ({
      platform: (window as any).wx.getSystemInfoSync().platform,
      nav: getComputedStyle(document.querySelector('.fmp-navbar')!).height
    }));
    expect(info.platform).toBe('android');
    expect(info.nav).toBe('48px');

    // showModal 返回的 Promise 在关闭时才 settle，这里不能 await
    await page.evaluate(() => {
      void (window as any).wx.showModal({ title: 't', content: 'c' });
    });
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(1);
    const radius = await page.locator('.fmp-modal').evaluate(el => getComputedStyle(el).borderRadius);
    expect(radius).toBe('4px');

    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(() => page.locator('.fmp-modal').count()).toBe(0);

    await page.evaluate(() => {
      void (window as any).wx.previewImage({ urls: ['data:image/gif;base64,R0lGODlhAQABAAAAACw='] });
    });
    await expect.poll(() => page.locator('.fmp-preview').count()).toBe(1);
    const fade = await page.locator('.fmp-preview').evaluate(el => getComputedStyle(el).getPropertyValue('--fmp-preview-fade').trim());
    expect(fade).toBe('220ms');
    await browser.close();
  }, 60000);

  it('toast 走补间进场而不是直接出现，退场期间不再拦截点击', async () => {
    const browser = await launchBrowser();
    const page = await openRuntime(
      browser,
      {
        'pages/home/index': {
          definition: `Page({ data: { hits: 0 }, tap() { this.setData({ hits: this.data.hits + 1 }); } })`,
          template: `<button id="under" bindtap="tap">under</button>`
        }
      }
    );
    // 在页面内按帧采样：一次 round-trip 就可能超过 160ms 的进场时长
    const samples = await page.evaluate(
      () =>
        new Promise<number[]>(resolve => {
          void (window as any).wx.showToast({ title: '已保存', mask: true, duration: 60000 });
          const values: number[] = [];
          const started = performance.now();
          const tick = () => {
            const el = document.querySelector('.fmp-toast');
            values.push(el ? Number(getComputedStyle(el).opacity) : -1);
            if (performance.now() - started < 260) requestAnimationFrame(tick);
            else resolve(values);
          };
          requestAnimationFrame(tick);
        })
    );
    expect(samples.some(value => value > 0 && value < 1)).toBe(true);
    expect(samples.at(-1)).toBe(1);

    await page.evaluate(() => (window as any).wx.hideToast());
    // 退场动画还没结束，但遮罩必须已经放手
    await page.locator('#under').click();
    expect(await page.evaluate(() => (window as any).getCurrentPages()[0].data.hits)).toBe(1);
    await expect.poll(() => page.locator('.fmp-toast').count()).toBe(0);

    // 替换 Toast 时旧的必须立刻消失，不能和新的一起淡出
    await page.evaluate(() => {
      void (window as any).wx.showToast({ title: '第一条', icon: 'none', duration: 60000 });
    });
    await expect.poll(() => page.locator('.fmp-toast').count()).toBe(1);
    await page.evaluate(() => {
      void (window as any).wx.showToast({ title: '第二条', icon: 'none', duration: 60000 });
    });
    await page.waitForTimeout(80);
    expect(await page.locator('.fmp-toast').count()).toBe(1);
    expect(await page.locator('.fmp-toast-title').textContent()).toBe('第二条');
    await browser.close();
  }, 60000);
});
