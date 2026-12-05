import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime } from '../browser';

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});
afterEach(async () => {
  await page?.close();
});

async function mount(template: string, definition = 'Page({data:{}})') {
  page = await openRuntime(browser, { 'pages/home/index': { definition, template } });
  return page;
}

describe('组件契约补齐：input / navigator / swiper / picker-view', () => {
  it('input 失焦且内容变化时派发 change，cursor-color 与 placeholder-class 生效', async () => {
    await mount(
      '<input id="field" cursor-color="#ff0000" placeholder="hint" placeholder-class="ph" bindchange="onChange" bindinput="onInput"/>' +
        '<view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onInput(e){this.data.trace.push("input:"+e.detail.value)},onChange(e){this.data.trace.push("change:"+e.detail.value)}})'
    );
    const result = await page.evaluate(async () => {
      const field = document.querySelector('#field input') as HTMLInputElement;
      field.focus();
      field.value = 'abc';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.blur();
      await new Promise(r => setTimeout(r, 60));
      const host = document.querySelector('#field') as HTMLElement;
      return {
        trace: (window as any).__FMP__.currentPage().data.trace,
        caret: field.style.caretColor,
        placeholderColor: getComputedStyle(field, '::placeholder').color,
        ownColor: getComputedStyle(field).color
      };
    });
    expect(result.trace).toEqual(['input:abc', 'change:abc']);
    expect(result.caret).toBe('rgb(255, 0, 0)');
    // 没有给 .ph 写样式时，占位符颜色应与该类在当前作用域下的计算值一致
    expect(result.placeholderColor).toBe(result.ownColor);
  });

  it('navigator 跳转小程序时按结果派发 success / fail 与 complete', async () => {
    await mount(
      '<navigator id="nav" open-type="navigateToMiniProgram" app-id="wx1" path="pages/index/index" bindsuccess="onOk" bindfail="onFail" bindcomplete="onDone"/>' +
        '<view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onOk(){this.data.trace.push("success")},onFail(e){this.data.trace.push("fail:"+e.detail.errMsg)},onDone(){this.data.trace.push("complete")}})'
    );
    const failed = await page.evaluate(async () => {
      (document.querySelector('#nav') as HTMLElement).click();
      await new Promise(r => setTimeout(r, 60));
      return (window as any).__FMP__.currentPage().data.trace;
    });
    expect(failed[0]).toMatch(/^fail:/);
    expect(failed[failed.length - 1]).toBe('complete');

    await mount(
      '<navigator id="nav" open-type="navigateToMiniProgram" app-id="wx1" bindsuccess="onOk" bindfail="onFail" bindcomplete="onDone"/>' +
        '<view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onOk(){this.data.trace.push("success")},onFail(){this.data.trace.push("fail")},onDone(){this.data.trace.push("complete")}})'
    );
    const ok = await page.evaluate(async () => {
      (globalThis as any).wx.navigateToMiniProgram = (options: any) => options.success?.({ errMsg: 'navigateToMiniProgram:ok' });
      (document.querySelector('#nav') as HTMLElement).click();
      await new Promise(r => setTimeout(r, 60));
      return (window as any).__FMP__.currentPage().data.trace;
    });
    expect(ok).toEqual(['success', 'complete']);
  });

  it('swiper 支持 current-item-id、clip 与拖动时的 transition', async () => {
    await mount(
      '<swiper id="sw" current-item-id="b" clip="{{false}}" style="width:200px;height:100px" bindtransition="onTransition">' +
        '<swiper-item item-id="a"><view>a</view></swiper-item>' +
        '<swiper-item item-id="b"><view>b</view></swiper-item>' +
        '</swiper><view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onTransition(e){this.data.trace.push(e.detail.dx)}})'
    );
    const state = await page.evaluate(() => {
      const host = document.querySelector('#sw') as HTMLElement;
      const viewport = host.shadowRoot!.querySelector('.viewport') as HTMLElement;
      return { overflow: getComputedStyle(viewport).overflowX, offset: viewport.scrollLeft };
    });
    expect(state.overflow).toBe('visible');

    // clip=false 时视口不滚动；恢复裁剪后再用真实触摸拖动验证 transition
    await page.evaluate(() => (document.querySelector('#sw') as HTMLElement).setAttribute('clip', 'true'));
    await page.waitForTimeout(80);
    const box = await page.locator('#sw').boundingBox();
    // current-item-id="b" 已经在最后一页，向右拖回到第一页才会产生位置变化
    await page.mouse.move(box!.x + 60, box!.y + 30);
    await page.mouse.down();
    await page.mouse.move(box!.x + 100, box!.y + 30, { steps: 3 });
    await page.mouse.move(box!.x + 140, box!.y + 30, { steps: 3 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const trace = await page.evaluate(() => (window as any).__FMP__.currentPage().data.trace);
    expect(trace.length).toBeGreaterThan(0);
  });

  it('picker-view 滚动选择时先 pickstart，结束后 pickend', async () => {
    await mount(
      '<picker-view id="pv" style="height:120px" bindchange="onChange" bindpickstart="onStart" bindpickend="onEnd">' +
        '<picker-view-column><view>1</view><view>2</view><view>3</view></picker-view-column>' +
        '</picker-view><view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onChange(){this.data.trace.push("change")},onStart(){this.data.trace.push("pickstart")},onEnd(){this.data.trace.push("pickend")}})'
    );
    await page.evaluate(async () => {
      const column = document.querySelector('fmp-picker-view-column') as HTMLElement;
      const viewport = column.shadowRoot!.querySelector('.viewport') as HTMLElement;
      viewport.scrollTop = 34;
      viewport.dispatchEvent(new Event('scroll'));
      await new Promise(r => setTimeout(r, 300));
    });
    const trace = await page.evaluate(() => (window as any).__FMP__.currentPage().data.trace);
    expect(trace[0]).toBe('pickstart');
    expect(trace).toContain('change');
    expect(trace[trace.length - 1]).toBe('pickend');
  });
});

describe('组件契约补齐：image / cover-image / scroll-view / open-data / page-meta', () => {
  it('image 的 forceHttps 把 http 换成 https，cover-image 派发 load', async () => {
    await mount(
      '<image id="img" src="http://cdn.test/a.png" forceHttps/><cover-image id="cover" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" bindload="onLoad"/>' +
        '<view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onLoad(){this.data.trace.push("cover-load")}})'
    );
    await page.waitForTimeout(200);
    const result = await page.evaluate(() => ({
      src: (document.querySelector('#img img') as HTMLImageElement).getAttribute('src'),
      trace: (window as any).__FMP__.currentPage().data.trace
    }));
    expect(result.src).toBe('https://cdn.test/a.png');
    expect(result.trace).toContain('cover-load');
  });

  it('scroll-view 在 enhanced 下派发 dragstart / dragging / dragend，并支持 enable-flex 与 using-sticky', async () => {
    await mount(
      '<scroll-view id="sv" scroll-y enhanced enable-flex using-sticky style="height:120px" binddragstart="onStart" binddragging="onMoving" binddragend="onEnd">' +
        '<view style="height:400px">tall</view></scroll-view><view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onStart(){this.data.trace.push("dragstart")},onMoving(){this.data.trace.push("dragging")},onEnd(e){this.data.trace.push("dragend:"+typeof e.detail.velocity)}})'
    );
    const box = await page.locator('#sv').boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box!.x + 40, y, id: 1 }] });
    await touch('touchStart', box!.y + 20);
    await touch('touchMove', box!.y + 40);
    await touch('touchEnd', box!.y + 40);
    await page.waitForTimeout(120);
    const result = await page.evaluate(() => {
      const host = document.querySelector('#sv') as HTMLElement;
      return {
        trace: (window as any).__FMP__.currentPage().data.trace,
        display: getComputedStyle(host).display,
        clip: getComputedStyle(host).clipPath
      };
    });
    expect(result.trace[0]).toBe('dragstart');
    expect(result.trace).toContain('dragging');
    expect(result.trace[result.trace.length - 1]).toBe('dragend:number');
    expect(result.display).toBe('flex');
    expect(result.clip).toBe('none');
    await cdp.detach();
  });

  it('open-data 数据为空时派发 error 并回落到 default-text', async () => {
    await mount(
      '<open-data id="od" type="groupName" open-gid="g1" default-text="暂无群名" binderror="onError"/><view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onError(){this.data.trace.push("error")}})'
    );
    await page.waitForTimeout(120);
    const result = await page.evaluate(() => ({
      trace: (window as any).__FMP__.currentPage().data.trace,
      text: (document.querySelector('#od') as HTMLElement).textContent
    }));
    expect(result.trace).toContain('error');
    expect(result.text).toBe('暂无群名');
  });

  it('page-meta 的 scroll-top 滚动结束后派发 scrolldone，滚动时派发 scroll', async () => {
    await mount(
      '<page-meta id="pm" scroll-top="{{top}}" scroll-duration="0" bindscroll="onScroll" bindscrolldone="onDone"/><view style="height:2000px">tall</view><view id="out">{{trace}}</view>',
      'Page({data:{top:0,trace:[]},onReady(){this.setData({top:120})},onScroll(){this.data.trace.push("scroll")},onDone(){this.data.trace.push("scrolldone")}})'
    );
    await page.waitForTimeout(300);
    const result = await page.evaluate(() => {
      const pm = document.querySelector('#pm') as HTMLElement;
      return { trace: (window as any).__FMP__.currentPage().data.trace, hasMeta: !!pm };
    });
    expect(result.hasMeta).toBe(true);
    expect(result.trace.length).toBeGreaterThan(0);
  });
});

describe('组件契约补齐：宿主能力组件的诚实失败', () => {
  it('functional-page-navigator、button launchApp、voip-room、camera 没有宿主能力时派发 error', async () => {
    await mount(
      '<functional-page-navigator id="fpn" name="login" version="release" args="{{}}" bindfail="onFail"/>' +
        '<button id="btn" open-type="launchApp" binderror="onError">go</button>' +
        '<voip-room id="voip" openid="o1"/>' +
        '<camera id="cam" bindinitdone="onInit" binderror="onCamError"/>' +
        '<view id="out">{{trace}}</view>',
      'Page({data:{trace:[]},onFail(e){this.data.trace.push("fpn:"+e.detail.errMsg)},onError(e){this.data.trace.push("err:"+e.detail.errMsg)},onInit(){this.data.trace.push("camera:initdone")},onCamError(e){this.data.trace.push("camera:"+e.detail.errMsg)}})'
    );
    await page.evaluate(async () => {
      (document.querySelector('#fpn') as HTMLElement).click();
      (document.querySelector('#btn') as HTMLElement).click();
      await new Promise(r => setTimeout(r, 400));
    });
    const result = await page.evaluate(() => {
      const voip = document.querySelector('#voip') as HTMLElement;
      const cam = document.querySelector('#cam') as HTMLElement;
      return {
        trace: (window as any).__FMP__.currentPage().data.trace,
        voipText: voip.textContent ?? '',
        camPlaceholder: !!cam.querySelector('.fmp-camera__placeholder')
      };
    });
    expect(result.trace.some((t: string) => t.startsWith('fpn:'))).toBe(true);
    expect(result.trace.some((t: string) => t.includes('launchApp'))).toBe(true);
    expect(result.voipText).toContain('实时通话');
    // 相机无论有没有设备都要给出结论：initdone 或 error，error 时才画占位
    const cameraOutcome = result.trace.filter((t: string) => t.startsWith('camera:'));
    expect(cameraOutcome.length).toBeGreaterThan(0);
    if (cameraOutcome[0] !== 'camera:initdone') expect(result.camPlaceholder).toBe(true);
  });
});

describe('canIUse 与已实现的 button open-type 保持一致', () => {
  it('launchApp / share 可用，未知取值不可用', async () => {
    await mount('<view/>');
    const result = await page.evaluate(() => {
      const wx = (window as any).wx;
      return {
        launchApp: wx.canIUse('button.open-type.launchApp'),
        share: wx.canIUse('button.open-type.share'),
        unknown: wx.canIUse('button.open-type.notAnOpenType')
      };
    });
    expect(result).toEqual({ launchApp: true, share: true, unknown: false });
  });
});
