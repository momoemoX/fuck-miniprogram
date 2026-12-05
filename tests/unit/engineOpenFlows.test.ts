import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchBrowser, openRuntime, type Fixture } from '../browser';

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await launchBrowser();
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});

async function open(fixture: Fixture = { definition: 'Page({})', template: '<view/>' }) {
  page = await openRuntime(browser, { 'pages/home/index': fixture });
  return page;
}

/** 以回调形态调用 wx API，按实际顺序记录 success/fail/complete 及 errMsg */
async function call(name: string, options: Record<string, any> = {}) {
  return page.evaluate(
    ({ name, options }) =>
      new Promise<string[][]>(resolve => {
        const trace: string[][] = [];
        (window as any).wx[name]({
          ...options,
          success: (res: any) => trace.push(['success', res.errMsg]),
          fail: (res: any) => trace.push(['fail', res.errMsg]),
          complete: (res: any) => {
            trace.push(['complete', res.errMsg]);
            resolve(trace);
          }
        });
      }),
    { name, options }
  );
}

/** 以 Promise 形态调用，返回完整结果（含负载字段） */
async function run(name: string, options: Record<string, any> = {}) {
  return page.evaluate(({ name, options }) => (window as any).wx[name](options), { name, options });
}

const svg = (width: number) =>
  'data:image/svg+xml,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="300"><rect width="100%" height="100%" fill="red"/></svg>`);

async function tempImagePath() {
  return page.evaluate(async src => (await (window as any).wx.getImageInfo({ src })).path as string, svg(320));
}

async function readSetting() {
  return page.evaluate(() => (window as any).wx.getSetting({}));
}

/** 先把 writePhotosAlbum 拒掉，让它在 settings() 里出现（未请求过的 scope 不在列表里） */
async function denyAlbum() {
  const filePath = await tempImagePath();
  const pending = call('saveImageToPhotosAlbum', { filePath });
  await page.getByRole('button', { name: '拒绝' }).click();
  await pending;
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
}

describe('wx.getUserProfile 同意窗', () => {
  it('缺少 desc 时直接 fail 参数错误，不弹窗', async () => {
    await open();
    const trace = await call('getUserProfile', {});
    expect(trace).toEqual([
      ['fail', 'getUserProfile:fail parameter error: "desc" is required'],
      ['complete', 'getUserProfile:fail parameter error: "desc" is required']
    ]);
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('拒绝时 fail cancel 且不写 scope.userInfo', async () => {
    await open();
    const pending = call('getUserProfile', { desc: '用于展示头像昵称' });
    const dialog = page.getByRole('dialog', { name: '获取用户信息' });
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain('用于展示头像昵称');
    await dialog.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('getUserProfile:fail cancel');
    const setting = await readSetting();
    expect(setting.authSetting).not.toHaveProperty('scope.userInfo');
  });

  it('允许时返回现有 userInfo 载荷且不写 scope.userInfo', async () => {
    await open();
    const pending = run('getUserProfile', { desc: '用于展示头像昵称' });
    await page.getByRole('dialog', { name: '获取用户信息' }).getByRole('button', { name: '允许' }).click();
    const res = await pending;
    expect(res.errMsg).toBe('getUserProfile:ok');
    expect(res.userInfo.nickName).toBe('fmp 用户');
    expect(JSON.parse(res.rawData).nickName).toBe('fmp 用户');
    expect(res).toMatchObject({ signature: '', encryptedData: '', iv: '', cloudID: '' });
    const setting = await readSetting();
    expect(setting.authSetting).not.toHaveProperty('scope.userInfo');
  });

  it('每次调用都重新弹同意窗', async () => {
    await open();
    for (let i = 0; i < 2; i++) {
      const pending = call('getUserProfile', { desc: '用途' });
      const dialog = page.getByRole('dialog', { name: '获取用户信息' });
      await dialog.waitFor();
      await dialog.getByRole('button', { name: '允许' }).click();
      await pending;
      await expect.poll(() => page.getByRole('dialog', { name: '获取用户信息' }).count()).toBe(0);
    }
  });
});

describe('wx.scanCode 扫码浮层', () => {
  it('浮层内取消走 scanCode:fail cancel', async () => {
    await open();
    const pending = call('scanCode', {});
    const dialog = page.getByRole('dialog', { name: '扫码' });
    await dialog.waitFor();
    await dialog.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('scanCode:fail cancel');
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('onlyFromCamera 且摄像头不可用时浮层提示且可取消，不是立即失败', async () => {
    await open();
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) }
      });
      (window as any).BarcodeDetector = class {
        async detect() {
          return [];
        }
      };
    });
    const pending = call('scanCode', { onlyFromCamera: true });
    const dialog = page.getByRole('dialog', { name: '扫码' });
    await dialog.waitFor();
    await expect.poll(() => dialog.textContent()).toContain('无法访问摄像头');
    expect(await dialog.getByRole('button', { name: '从相册选择' }).count()).toBe(0);
    await dialog.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('scanCode:fail cancel');
  });

  it('识别成功返回既有载荷形状并停止所有摄像头 track', async () => {
    await open();
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 20;
      canvas.height = 20;
      canvas.getContext('2d')!.fillRect(0, 0, 20, 20);
      const stream = (canvas as any).captureStream() as MediaStream;
      (window as any).__tracks = stream.getTracks();
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: () => Promise.resolve(stream) }
      });
      (window as any).BarcodeDetector = class {
        async detect() {
          return [{ rawValue: 'https://example.com/qr' }];
        }
      };
      HTMLVideoElement.prototype.play = function () {
        return Promise.resolve();
      };
    });
    const res = await run('scanCode', {});
    expect(res.errMsg).toBe('scanCode:ok');
    expect(res).toMatchObject({
      result: 'https://example.com/qr',
      scanType: 'QR_CODE',
      charSet: 'UTF-8',
      path: ''
    });
    await expect.poll(() => page.evaluate(() => (window as any).__tracks.every((track: MediaStreamTrack) => track.readyState === 'ended'))).toBe(true);
    await expect.poll(() => page.getByRole('dialog', { name: '扫码' }).count()).toBe(0);
  });
});

describe('wx.openSetting 逐 scope 开关', () => {
  it('完成时写回开关值并返回 authSetting', async () => {
    await open();
    await denyAlbum();

    const pending = run('openSetting', {});
    const dialog = page.getByRole('dialog', { name: '权限设置' });
    await dialog.waitFor();
    const toggle = dialog.getByRole('switch', { name: '保存到相册' });
    expect(await toggle.isChecked()).toBe(false);
    await toggle.click();
    expect(await toggle.isChecked()).toBe(true);
    await dialog.getByRole('button', { name: '完成' }).click();
    const res = await pending;
    expect(res.errMsg).toBe('openSetting:ok');
    expect(res.authSetting['scope.writePhotosAlbum']).toBe(true);
    const setting = await readSetting();
    expect(setting.authSetting['scope.writePhotosAlbum']).toBe(true);
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('关闭时不修改授权值，同样 success 返回当前授权', async () => {
    await open();
    await denyAlbum();

    const pending = run('openSetting', {});
    const dialog = page.getByRole('dialog', { name: '权限设置' });
    await dialog.waitFor();
    await dialog.getByRole('switch', { name: '保存到相册' }).click();
    await dialog.getByRole('button', { name: '关闭' }).click();
    const res = await pending;
    expect(res.errMsg).toBe('openSetting:ok');
    expect(res.authSetting['scope.writePhotosAlbum']).toBe(false);
    const setting = await readSetting();
    expect(setting.authSetting['scope.writePhotosAlbum']).toBe(false);
  });
});

describe('wx.chooseAddress', () => {
  it('拒绝通讯地址 scope 时 fail auth deny 且不出现选择菜单', async () => {
    await open();
    const pending = call('chooseAddress', {});
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('chooseAddress:fail auth deny');
    await expect.poll(() => page.getByRole('dialog', { name: '操作菜单' }).count()).toBe(0);
  });

  it('取消选择时 fail cancel', async () => {
    await open();
    const pending = call('chooseAddress', {});
    await page.getByRole('button', { name: '允许' }).click();
    const sheet = page.getByRole('dialog', { name: '操作菜单' });
    await sheet.waitFor();
    await sheet.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('chooseAddress:fail cancel');
  });

  it('选中地址返回现有 mock 字段形状', async () => {
    await open();
    const pending = run('chooseAddress', {});
    await page.getByRole('button', { name: '允许' }).click();
    await page
      .getByRole('dialog', { name: '操作菜单' })
      .getByRole('button', { name: '张三 广东省深圳市南山区科技园 1 号' })
      .click();
    const res = await pending;
    expect(res.errMsg).toBe('chooseAddress:ok');
    expect(res).toMatchObject({
      userName: '张三',
      postalCode: '518000',
      provinceName: '广东省',
      cityName: '深圳市',
      countyName: '南山区',
      detailInfo: '科技园 1 号',
      nationalCode: '440305',
      telNumber: '13800000000'
    });
  });
});

describe('wx.chooseInvoiceTitle', () => {
  it('拒绝发票抬头 scope 时 fail auth deny 且不出现选择菜单', async () => {
    await open();
    const pending = call('chooseInvoiceTitle', {});
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('chooseInvoiceTitle:fail auth deny');
    await expect.poll(() => page.getByRole('dialog', { name: '操作菜单' }).count()).toBe(0);
  });

  it('取消选择时 fail cancel', async () => {
    await open();
    const pending = call('chooseInvoiceTitle', {});
    await page.getByRole('button', { name: '允许' }).click();
    const sheet = page.getByRole('dialog', { name: '操作菜单' });
    await sheet.waitFor();
    await sheet.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('chooseInvoiceTitle:fail cancel');
  });

  it('选中抬头返回现有 mock 字段形状', async () => {
    await open();
    const pending = run('chooseInvoiceTitle', {});
    await page.getByRole('button', { name: '允许' }).click();
    await page.getByRole('dialog', { name: '操作菜单' }).getByRole('button', { name: '深圳市示例科技有限公司' }).click();
    const res = await pending;
    expect(res.errMsg).toBe('chooseInvoiceTitle:ok');
    expect(res).toMatchObject({
      type: '0',
      title: '深圳市示例科技有限公司',
      taxNumber: '91440300MA5XXXXXXX',
      companyAddress: '深圳市南山区科技园 1 号',
      telephone: '0755-00000000',
      bankName: '招商银行',
      bankAccount: '0000 0000 0000 0000'
    });
  });
});

describe('wx.chooseInvoice', () => {
  it('拒绝发票 scope 时 fail auth deny 且不出现选择菜单', async () => {
    await open();
    const pending = call('chooseInvoice', {});
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: '拒绝' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('chooseInvoice:fail auth deny');
    await expect.poll(() => page.getByRole('dialog', { name: '操作菜单' }).count()).toBe(0);
  });

  it('取消选择时 fail cancel', async () => {
    await open();
    const pending = call('chooseInvoice', {});
    await page.getByRole('button', { name: '允许' }).click();
    const sheet = page.getByRole('dialog', { name: '操作菜单' });
    await sheet.waitFor();
    await sheet.getByRole('button', { name: '取消' }).click();
    const trace = await pending;
    expect(trace.map(entry => entry[0])).toEqual(['fail', 'complete']);
    expect(trace[0][1]).toBe('chooseInvoice:fail cancel');
  });

  it('选中发票卡返回 { invoiceInfo } 且可解析出官方三字段', async () => {
    await open();
    const pending = run('chooseInvoice', {});
    await page.getByRole('button', { name: '允许' }).click();
    await page
      .getByRole('dialog', { name: '操作菜单' })
      .getByRole('button', { name: '示例发票卡（深圳市示例科技有限公司）' })
      .click();
    const res = await pending;
    expect(res.errMsg).toBe('chooseInvoice:ok');
    expect(JSON.parse(res.invoiceInfo)).toEqual({
      card_id: 'card_001',
      encrypt_code: 'enc_001',
      app_id: 'wx1234567890abcdef'
    });
  });
});

describe('showToast error 图标', () => {
  it('error 使用内联圆圈警告 SVG，success 仍为 ✓', async () => {
    await open();
    await page.evaluate(() => (window as any).wx.showToast({ title: '出错了', icon: 'error', duration: 60000 }));
    const icon = page.locator('.fmp-toast-icon');
    await icon.waitFor();
    expect(await icon.locator('svg').count()).toBe(1);
    expect((await icon.textContent()) ?? '').not.toContain('✕');

    await page.evaluate(() => (window as any).wx.showToast({ title: '成功了', icon: 'success', duration: 60000 }));
    await expect
      .poll(() => page.evaluate(() => Array.from(document.querySelectorAll('.fmp-toast-icon')).map(el => el.textContent)))
      .toEqual(['✓']);
  });
});
