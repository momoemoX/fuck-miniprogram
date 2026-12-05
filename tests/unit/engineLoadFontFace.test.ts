import { afterEach, describe, expect, it, vi } from 'vitest';
import { SystemApi } from '../../packages/engine/src/runtime/api/system';

const host: any = {
  deviceInfo: () => ({
    screenWidth: 375,
    screenHeight: 667,
    statusBarHeight: 20,
    safeAreaBottom: 34,
    model: 'iPhone',
    system: 'iOS',
    platform: 'ios',
    windowHeight: 600,
    windowTop: 64,
    pixelRatio: 2
  }),
  on: vi.fn(),
  off: vi.fn(),
  emit: vi.fn()
};

type FaceOptions = { fail?: Error };

class StubFontFace {
  status = 'unloaded';
  added = false;

  constructor(
    readonly family: string,
    readonly source: string,
    private readonly options: FaceOptions = {}
  ) {}

  load(): Promise<this> {
    if (this.options.fail) {
      this.status = 'error';
      return Promise.reject(this.options.fail);
    }
    this.status = 'loaded';
    return Promise.resolve(this);
  }
}

function stubFontFace(options: FaceOptions = {}) {
  const added: StubFontFace[] = [];
  vi.stubGlobal(
    'FontFace',
    class extends StubFontFace {
      constructor(family: string, source: string) {
        super(family, source, options);
      }
    }
  );
  vi.stubGlobal('document', {
    fonts: {
      add: (face: StubFontFace) => {
        face.added = true;
        added.push(face);
      }
    }
  });
  return added;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('wx.loadFontFace', () => {
  it('加载成功时交付 status "loaded" 与 errMsg "loadFontFace:ok"', async () => {
    const added = stubFontFace();
    const wx: any = new SystemApi(host).api();
    const record: any = { order: [], complete: null, failFired: false };

    await new Promise<void>(resolve => {
      wx.loadFontFace({
        family: 'SuiteProbeFont',
        source: 'url("data:font/ttf;base64,AAEAAA")',
        success() {
          record.order.push('success');
        },
        fail() {
          record.failFired = true;
          record.order.push('fail');
        },
        complete(res: any) {
          record.complete = res;
          record.order.push('complete');
          resolve();
        }
      });
    });

    expect(record.order).toEqual(['success', 'complete']);
    expect(record.failFired).toBe(false);
    expect(record.complete).toEqual({ status: 'loaded', errMsg: 'loadFontFace:ok' });
    // 已经是 url(…) 表达式时不再二次包裹
    expect(added[0].source).toBe('url("data:font/ttf;base64,AAEAAA")');
    expect(added[0].added).toBe(true);
  });

  it('加载失败时交付 status "error" 与官方重复前缀的 errMsg', async () => {
    stubFontFace({ fail: new Error('A network error occurred.') });
    const wx: any = new SystemApi(host).api();
    const record: any = { order: [], complete: null, fail: null, successFired: false };

    await new Promise<void>(resolve => {
      wx.loadFontFace({
        family: 'SuiteProbeFontFail',
        source: 'url("data:font/ttf;base64,Zm9vYmFy")',
        success() {
          record.successFired = true;
          record.order.push('success');
        },
        fail(res: any) {
          record.fail = res;
          record.order.push('fail');
        },
        complete(res: any) {
          record.complete = res;
          record.order.push('complete');
          resolve();
        }
      });
    });

    expect(record.order).toEqual(['fail', 'complete']);
    expect(record.successFired).toBe(false);
    expect(record.complete).toEqual({
      status: 'error',
      errMsg: 'loadFontFace:fail loadFontFace:fail A network error occurred.'
    });
    expect(record.fail).toEqual(record.complete);
  });

  it('Promise 形态下失败 reject 的结果与回调形态一致', async () => {
    stubFontFace({ fail: new Error('A network error occurred.') });
    const wx: any = new SystemApi(host).api();

    await expect(
      wx.loadFontFace({ family: 'SuiteProbeFontFail', source: 'url("data:font/ttf;base64,Zm9vYmFy")' })
    ).rejects.toEqual({
      status: 'error',
      errMsg: 'loadFontFace:fail loadFontFace:fail A network error occurred.'
    });
  });

  it('裸 URL 会被补成 url("…") 表达式', async () => {
    const added = stubFontFace();
    const wx: any = new SystemApi(host).api();

    await wx.loadFontFace({ family: 'SuiteProbeFont', source: '/font.ttf' });

    expect(added[0].source).toBe('url("/font.ttf")');
  });
});
