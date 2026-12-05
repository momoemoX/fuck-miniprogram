import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Browser, Page } from 'playwright';
import { createApi } from '../../packages/engine/src/runtime/api';
import { DeviceApi } from '../../packages/engine/src/runtime/api/device';
import { MiscApi } from '../../packages/engine/src/runtime/api/misc';
import { OpenApi } from '../../packages/engine/src/runtime/api/open';
import { RouteApi } from '../../packages/engine/src/runtime/api/route';
import { UiApi } from '../../packages/engine/src/runtime/api/ui';
import { launchBrowser, openRuntime } from '../browser';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    }
  };
}

function makeHost() {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  return {
    listeners,
    deviceInfo: () => ({
      screenWidth: 375,
      screenHeight: 667,
      statusBarHeight: 20,
      safeAreaBottom: 34,
      model: 'iPhone',
      system: 'iOS 17',
      platform: 'ios',
      windowHeight: 600,
      windowTop: 64,
      pixelRatio: 2
    }),
    overlay: vi.fn(() => null as any),
    launchOptions: () => ({ path: 'pages/home/index', query: {}, scene: 1001, referrerInfo: {} }),
    pages: () => [],
    pageStack: () => [],
    pageElement: () => null,
    pageInstance: () => null,
    appInstance: () => null,
    navigate: vi.fn(),
    back: vi.fn(),
    restart: vi.fn(),
    hasTabBar: () => false,
    setNavigationBarTitle: vi.fn(),
    setNavigationBarColor: vi.fn(),
    setNavigationBarLoading: vi.fn(),
    setStatusBarHidden: vi.fn(),
    setTabBarHidden: vi.fn(),
    updateTabBarItem: vi.fn(() => true),
    updateTabBarStyle: vi.fn(),
    setTabBarMark: vi.fn(() => true),
    setBackgroundColor: vi.fn(),
    setBackgroundTextStyle: vi.fn(),
    startPullDownRefresh: vi.fn(),
    stopPullDownRefresh: vi.fn(),
    setPageScrollTop: vi.fn(),
    setOpenerChannel: vi.fn(),
    on: vi.fn((name: string, callback: (...args: any[]) => void) => {
      listeners.set(name, [...(listeners.get(name) ?? []), callback]);
    }),
    off: vi.fn((name: string, callback?: (...args: any[]) => void) => {
      if (!callback) listeners.delete(name);
      else listeners.set(name, (listeners.get(name) ?? []).filter(fn => fn !== callback));
    }),
    emit: vi.fn((name: string, ...args: any[]) => {
      for (const callback of listeners.get(name) ?? []) callback(...args);
    })
  };
}

describe('空实现改造：诚实失败、参数优先与真实 Web 语义', () => {
  let host: ReturnType<typeof makeHost>;

  beforeEach(() => {
    host = makeHost();
    vi.stubGlobal('localStorage', createMemoryStorage());
    delete (globalThis as any).__FMP_PLATFORM__;
    delete (globalThis as any).__FMP_DEBUG__;
  });

  afterEach(() => {
    delete (globalThis as any).__FMP_PLATFORM__;
    delete (globalThis as any).__FMP_DEBUG__;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('微信账号/支付/卡券/客服/群聊/运动在无桥接时诚实失败且参数错误优先', async () => {
    const open = new OpenApi(host as any).api();

    await expect(open.checkSession({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^checkSession:fail /)
    });

    await expect(open.openCustomerServiceConversation({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openCustomerServiceConversation:fail /)
    });

    // openCustomerServiceChat：缺参数报参数错误，参数完整才打开新窗口
    const windowOpen = vi.fn();
    vi.stubGlobal('window', { open: windowOpen });
    await expect(open.openCustomerServiceChat({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openCustomerServiceChat:fail parameter error/)
    });
    await expect(open.openCustomerServiceChat({ extInfo: { url: 'https://work.weixin.qq.com/kfid/1' } })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openCustomerServiceChat:fail parameter error.*"corpId"/)
    });
    await expect(
      open.openCustomerServiceChat({ extInfo: { url: 'https://work.weixin.qq.com/kfid/1' }, corpId: 'ww123' })
    ).resolves.toMatchObject({ errMsg: 'openCustomerServiceChat:ok' });
    expect(windowOpen).toHaveBeenCalledWith('https://work.weixin.qq.com/kfid/1', '_blank');

    // requestPayment：参数错误优先于平台不支持
    await expect(open.requestPayment({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^requestPayment:fail parameter error.*"timeStamp"/)
    });
    await expect(open.requestPayment({ timeStamp: '1', nonceStr: 'n', package: 'prepay_id=1' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^requestPayment:fail parameter error.*"paySign"/)
    });
    await expect(
      open.requestPayment({ timeStamp: '1', nonceStr: 'n', package: 'prepay_id=1', paySign: 'sig' })
    ).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^requestPayment:fail .*WeChat Pay/)
    });

    // requestOrderPayment
    await expect(open.requestOrderPayment({ timeStamp: '1' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^requestOrderPayment:fail parameter error/)
    });
    await expect(
      open.requestOrderPayment({ timeStamp: '1', nonceStr: 'n', package: 'prepay_id=2', paySign: 'sig' })
    ).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^requestOrderPayment:fail /)
    });

    // requestVirtualPayment：参数错带 errCode 1001，合法参数报平台不支持
    await expect(open.requestVirtualPayment({})).rejects.toMatchObject({
      errCode: 1001,
      errMsg: expect.stringMatching(/^requestVirtualPayment:fail parameter error/)
    });
    await expect(
      open.requestVirtualPayment({ signData: '{"offerId":"1"}', mode: 'short_series_goods', paySig: 'p', signature: 's' })
    ).rejects.toMatchObject({
      errCode: -1,
      errMsg: expect.stringMatching(/^requestVirtualPayment:fail /)
    });

    // openCard / addCard
    await expect(open.openCard({ cardList: [] })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openCard:fail parameter error/)
    });
    await expect(open.openCard({ cardList: [{ cardId: 'c1', code: 'code1' }] })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openCard:fail /)
    });

    await expect(open.addCard({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^addCard:fail parameter error/)
    });
    await expect(open.addCard({ cardList: [{ cardId: 'c1', cardExt: '{}' }] })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^addCard:fail /)
    });

    // getWeRunData / getGroupEnterInfo
    await expect(open.getWeRunData({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^getWeRunData:fail /)
    });
    await expect(open.getGroupEnterInfo({})).rejects.toMatchObject({
      errCode: 40097,
      errMsg: expect.stringMatching(/^getGroupEnterInfo:fail /)
    });
  });

  it('getSetting 只在 withSubscriptions=true 时返回 subscriptionsSetting，且不预报告系统 scope', async () => {
    const open = new OpenApi(host as any).api();
    await expect(open.getSetting({})).resolves.toEqual({ errMsg: 'getSetting:ok', authSetting: {} });
    await expect(open.getSetting({ withSubscriptions: false })).resolves.toEqual({ errMsg: 'getSetting:ok', authSetting: {} });
    await expect(open.getSetting({ withSubscriptions: true })).resolves.toEqual({
      errMsg: 'getSetting:ok',
      authSetting: {},
      subscriptionsSetting: { mainSwitch: true }
    });

    // 已请求过的 scope 照常返回；未请求过的系统 scope（camera/record/userLocation）不出现
    localStorage.setItem(
      'fmp:auth',
      JSON.stringify({ 'scope.writePhotosAlbum': true, 'scope.record': false, 'scope.unknown': true })
    );
    const seeded = new OpenApi(host as any).api();
    const setting = await seeded.getSetting({});
    expect(setting.authSetting).toEqual({ 'scope.writePhotosAlbum': true, 'scope.record': false });
    expect(setting).not.toHaveProperty('subscriptionsSetting');
  });

  it('login 无桥接时保留本地 code 降级（避免阻断 onLaunch）并仅告警一次', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const open = new OpenApi(host as any).api();

    const first = await open.login({});
    const second = await open.login({});
    expect(first.errMsg).toBe('login:ok');
    expect(typeof first.code).toBe('string');
    expect(first.code.length).toBeGreaterThan(0);
    expect(second.code).not.toBe(first.code);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('__FMP_PLATFORM__.login');
  });

  it('route / ui / misc 空实现改为诚实失败且参数错误优先', async () => {
    const route = new RouteApi(host as any).api();
    await expect(route.navigateBackMiniProgram({ extraData: 'invalid' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^navigateBackMiniProgram:fail parameter error/)
    });
    await expect(route.navigateBackMiniProgram({ extraData: { ok: 1 } })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^navigateBackMiniProgram:fail /)
    });

    const ui = new UiApi(host as any).api();
    await expect(ui.setTopBarText({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^setTopBarText:fail parameter error.*"text"/)
    });
    await expect(ui.setTopBarText({ text: 'hello' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^setTopBarText:fail /)
    });

    await expect(ui.getShareInfo({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^getShareInfo:fail parameter error.*"shareTicket"/)
    });
    await expect(ui.getShareInfo({ shareTicket: 'ticket-1' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^getShareInfo:fail /)
    });

    const misc = new MiscApi(host as any).api();
    await expect(misc.getChannelsShareKey({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^getChannelsShareKey:fail /)
    });
  });

  it('device 硬件空实现：不支持的诚实失败，Wi-Fi 与 Beacon 按状态机运行', async () => {
    const deviceInstance = new DeviceApi(host as any);
    const device = deviceInstance.api();

    // makeBluetoothPair
    await expect(device.makeBluetoothPair({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^makeBluetoothPair:fail parameter error.*"deviceId"/)
    });
    await expect(device.makeBluetoothPair({ deviceId: 'AA:BB', pin: '123456' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^makeBluetoothPair:fail /)
    });

    // setWifiList
    await expect(device.setWifiList({ wifiList: 'bad' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^setWifiList:fail parameter error.*"wifiList"/)
    });
    await expect(device.setWifiList({ wifiList: [] })).rejects.toMatchObject({
      errCode: 12001,
      errMsg: expect.stringMatching(/^setWifiList:fail system not support/)
    });

    // stopWifi：未 startWifi 时报 12000 not init；startWifi 后可正常关闭且二次关闭再次报 12000
    await expect(device.stopWifi({})).rejects.toMatchObject({
      errCode: 12000,
      errMsg: 'stopWifi:fail not init'
    });
    await expect(device.startWifi({})).resolves.toMatchObject({ errMsg: 'startWifi:ok' });
    await expect(device.stopWifi({})).resolves.toMatchObject({ errMsg: 'stopWifi:ok' });
    await expect(device.stopWifi({})).rejects.toMatchObject({
      errCode: 12000,
      errMsg: 'stopWifi:fail not init'
    });

    // stopHCE & NFCAdapter.stopDiscovery
    await expect(device.stopHCE({})).rejects.toMatchObject({
      errCode: 13000,
      errMsg: expect.stringMatching(/^stopHCE:fail HCE is not supported/)
    });
    await expect(device.getNFCAdapter().stopDiscovery({})).rejects.toMatchObject({
      errCode: 13000,
      errMsg: expect.stringMatching(/^NFCAdapter\.stopDiscovery:fail NFC is not supported/)
    });

    // openBeacon：不支持
    await expect(device.openBeacon({})).rejects.toMatchObject({
      errCode: 11000,
      errMsg: expect.stringMatching(/^openBeacon:fail unsupport/)
    });

    // stopBeaconDiscovery：未启动时报 11004；启动后可停止并触发 beaconServiceChange
    await expect(device.stopBeaconDiscovery({})).rejects.toMatchObject({
      errCode: 11004,
      errMsg: 'stopBeaconDiscovery:fail not startBeaconDiscovery'
    });
    await expect(device.startBeaconDiscovery({})).rejects.toMatchObject({
      errCode: 11006,
      errMsg: expect.stringMatching(/^startBeaconDiscovery:fail parameter error/)
    });
    const serviceEvents: any[] = [];
    device.onBeaconServiceChange((res: any) => serviceEvents.push(res));
    await expect(device.startBeaconDiscovery({ uuids: ['FDA50693-A4E2-4FB1-AFCF-C6EB07647825'] })).resolves.toMatchObject({
      errMsg: 'startBeaconDiscovery:ok'
    });
    await expect(device.startBeaconDiscovery({ uuids: ['FDA50693-A4E2-4FB1-AFCF-C6EB07647825'] })).rejects.toMatchObject({
      errCode: 11003,
      errMsg: 'startBeaconDiscovery:fail already start'
    });
    await expect(device.stopBeaconDiscovery({})).resolves.toMatchObject({ errMsg: 'stopBeaconDiscovery:ok' });
    expect(serviceEvents).toEqual([
      { available: true, discovering: true },
      { available: true, discovering: false }
    ]);
    await expect(device.stopBeaconDiscovery({})).rejects.toMatchObject({
      errCode: 11004,
      errMsg: 'stopBeaconDiscovery:fail not startBeaconDiscovery'
    });
    deviceInstance.dispose();
  });

  it('openEmbeddedMiniProgram / openOfficialAccountArticle 无桥接时诚实失败，桥接存在时走宿主', async () => {
    const route = new RouteApi(host as any).api();
    // appId 参数错误优先于平台不支持
    await expect(route.openEmbeddedMiniProgram({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openEmbeddedMiniProgram:fail parameter error.*"appId"/)
    });
    await expect(route.openEmbeddedMiniProgram({ appId: 'fmp-target-1' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openEmbeddedMiniProgram:fail .*WeChat client/)
    });

    const open = new OpenApi(host as any).api();
    await expect(open.openOfficialAccountArticle({ url: 'https://mp.weixin.qq.com/s/example' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openOfficialAccountArticle:fail .*WeChat client/)
    });

    (globalThis as any).__FMP_PLATFORM__ = {
      openEmbeddedMiniProgram: (opts: any) => ({ appId: opts.appId }),
      openOfficialAccountArticle: (opts: any) => ({ url: opts.url })
    };
    await expect(route.openEmbeddedMiniProgram({ appId: 'fmp-target-1', path: 'pages/a' })).resolves.toEqual({
      errMsg: 'openEmbeddedMiniProgram:ok',
      appId: 'fmp-target-1'
    });
    await expect(open.openOfficialAccountArticle({ url: 'https://mp.weixin.qq.com/s/example' })).resolves.toEqual({
      errMsg: 'openOfficialAccountArticle:ok',
      url: 'https://mp.weixin.qq.com/s/example'
    });
  });

  it('setEnableDebug 校验布尔参数并真实切换调试态与 getAppBaseInfo/getSystemInfoSync', async () => {
    const bundle = createApi(host as any);
    const { wx } = bundle;
    expect(wx.getAppBaseInfo().enableDebug).toBe(false);
    expect(wx.getSystemInfoSync().enableDebug).toBe(false);

    await expect(wx.setEnableDebug({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^setEnableDebug:fail parameter error.*"enableDebug"/)
    });
    await expect(wx.setEnableDebug({ enableDebug: 'true' })).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^setEnableDebug:fail parameter error.*"enableDebug"/)
    });

    await expect(wx.setEnableDebug({ enableDebug: true })).resolves.toMatchObject({ errMsg: 'setEnableDebug:ok' });
    expect((globalThis as any).__FMP_DEBUG__).toBe(true);
    expect(wx.getAppBaseInfo().enableDebug).toBe(true);
    expect(wx.getSystemInfoSync().enableDebug).toBe(true);
    const asyncInfo = await wx.getSystemInfo({});
    expect(asyncInfo.enableDebug).toBe(true);
    expect(host.emit).toHaveBeenCalledWith('enableDebugChange', { enableDebug: true });

    await expect(wx.setEnableDebug({ enableDebug: false })).resolves.toMatchObject({ errMsg: 'setEnableDebug:ok' });
    expect((globalThis as any).__FMP_DEBUG__).toBe(false);
    expect(wx.getAppBaseInfo().enableDebug).toBe(false);
    bundle.dispose();
  });

  it('app.json 的 debug 决定 getAppBaseInfo().enableDebug 初始值，持久化开关仍然优先', async () => {
    const debugBundle = createApi(host as any, { debug: true });
    expect(debugBundle.wx.getAppBaseInfo().enableDebug).toBe(true);
    expect(debugBundle.wx.getSystemInfoSync().enableDebug).toBe(true);
    expect((globalThis as any).__FMP_DEBUG__).toBe(true);
    debugBundle.dispose();
    delete (globalThis as any).__FMP_DEBUG__;

    // setEnableDebug 写过的 localStorage 选择优先于 app.json debug
    localStorage.setItem('fmp:debug', 'false');
    const overridden = createApi(host as any, { debug: true });
    expect(overridden.wx.getAppBaseInfo().enableDebug).toBe(false);
    overridden.dispose();
    localStorage.removeItem('fmp:debug');
  });

  it('requirePrivacyAuthorize 遵循 onNeedPrivacyAuthorization 协议并持久化授权状态', async () => {
    const open = new OpenApi(host as any).api();
    expect((await open.getPrivacySetting({})).needAuthorization).toBe(true);

    let mode: 'disagree' | 'agree' = 'disagree';
    const triggered: string[] = [];
    open.onNeedPrivacyAuthorization((resolve: any, info: any) => {
      triggered.push(info.referrer);
      resolve({ event: 'exposureAuthorization' });
      resolve({ event: mode });
    });

    await expect(open.requirePrivacyAuthorize({})).rejects.toMatchObject({
      errno: 104,
      errMsg: 'requirePrivacyAuthorize:fail privacy permission is not authorized'
    });
    expect((await open.getPrivacySetting({})).needAuthorization).toBe(true);

    mode = 'agree';
    await expect(open.requirePrivacyAuthorize({})).resolves.toMatchObject({ errMsg: 'requirePrivacyAuthorize:ok' });
    expect((await open.getPrivacySetting({})).needAuthorization).toBe(false);
    expect(triggered).toEqual(['requirePrivacyAuthorize', 'requirePrivacyAuthorize']);

    // 已同意后再次调用直接成功，不再重复弹出
    await expect(open.requirePrivacyAuthorize({})).resolves.toMatchObject({ errMsg: 'requirePrivacyAuthorize:ok' });
    expect(triggered).toHaveLength(2);
  });

  it('openPrivacyContract 在无 DOM/overlay 时诚实失败，而不是静默 :ok', async () => {
    const open = new OpenApi(host as any).api();
    await expect(open.openPrivacyContract({})).rejects.toMatchObject({
      errMsg: expect.stringMatching(/^openPrivacyContract:fail /)
    });
  });
});

describe('宿主平台桥接（globalThis.__FMP_PLATFORM__）', () => {
  let host: ReturnType<typeof makeHost>;

  beforeEach(() => {
    host = makeHost();
    vi.stubGlobal('localStorage', createMemoryStorage());
    delete (globalThis as any).__FMP_PLATFORM__;
  });

  afterEach(() => {
    delete (globalThis as any).__FMP_PLATFORM__;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('支持同步对象、Promise、void 返回并由 invoke 统一补齐 errMsg 与回调形态', async () => {
    const receivedOpts: Record<string, any> = {};
    (globalThis as any).__FMP_PLATFORM__ = {
      token: 'host-token',
      login(opts: any) {
        receivedOpts.login = opts;
        return { code: `real-code-${this.token}` };
      },
      async requestPayment(opts: any) {
        receivedOpts.requestPayment = opts;
        return { transactionId: 'tx-99' };
      },
      checkSession() {
        return undefined;
      },
      navigateBackMiniProgram(opts: any) {
        receivedOpts.navigateBackMiniProgram = opts;
        return {};
      },
      setTopBarText(opts: any) {
        receivedOpts.setTopBarText = opts;
      },
      getChannelsShareKey() {
        return Promise.resolve({ sharerOpenId: 'open-1' });
      },
      makeBluetoothPair(opts: any) {
        receivedOpts.makeBluetoothPair = opts;
        return Promise.resolve({});
      }
    };

    const bundle = createApi(host as any);
    const { wx } = bundle;

    // 同步返回值 + this 绑定 + 剔除回调键
    const loginTrace: string[] = [];
    const callbackReturn = wx.login({
      timeout: 3000,
      success: (res: any) => loginTrace.push(`success:${res.errMsg}:${res.code}`),
      complete: (res: any) => loginTrace.push(`complete:${res.errMsg}`)
    });
    expect(callbackReturn).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(loginTrace).toEqual(['success:login:ok:real-code-host-token', 'complete:login:ok']);
    expect(receivedOpts.login).toEqual({ timeout: 3000 });

    // 异步 Promise 返回值
    const payRes = await wx.requestPayment({ package: 'prepay_id=abc' });
    expect(payRes).toEqual({ errMsg: 'requestPayment:ok', transactionId: 'tx-99' });
    expect(receivedOpts.requestPayment).toEqual({ package: 'prepay_id=abc' });

    // void 返回自动补 errMsg
    await expect(wx.checkSession({})).resolves.toEqual({ errMsg: 'checkSession:ok' });
    await expect(wx.setTopBarText({ text: 'pinned' })).resolves.toEqual({ errMsg: 'setTopBarText:ok' });
    expect(receivedOpts.setTopBarText).toEqual({ text: 'pinned' });

    // 其它桥接 API
    await expect(wx.navigateBackMiniProgram({ extraData: { from: 'sub' } })).resolves.toEqual({
      errMsg: 'navigateBackMiniProgram:ok'
    });
    expect(receivedOpts.navigateBackMiniProgram).toEqual({ extraData: { from: 'sub' } });
    await expect(wx.getChannelsShareKey({})).resolves.toEqual({
      errMsg: 'getChannelsShareKey:ok',
      sharerOpenId: 'open-1'
    });
    await expect(wx.makeBluetoothPair({ deviceId: 'dev-1', pin: '0000' })).resolves.toEqual({
      errMsg: 'makeBluetoothPair:ok'
    });
    bundle.dispose();
  });

  it('桥接抛错或 reject 时按 invoke 规范格式化 errMsg 并保留 errCode', async () => {
    (globalThis as any).__FMP_PLATFORM__ = {
      requestPayment() {
        return Promise.reject({ errMsg: 'cancel', errCode: -2 });
      },
      checkSession() {
        throw new Error('session expired');
      }
    };

    const bundle = createApi(host as any);
    const { wx } = bundle;

    // Promise 形态
    await expect(wx.requestPayment({ package: 'p' })).rejects.toEqual({
      errMsg: 'requestPayment:fail cancel',
      errCode: -2
    });

    // 回调形态：只触发 fail + complete，返回 undefined
    const trace: any[] = [];
    const ret = wx.checkSession({
      success: () => trace.push('success'),
      fail: (err: any) => trace.push(['fail', err.errMsg]),
      complete: (res: any) => trace.push(['complete', res.errMsg])
    });
    expect(ret).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(trace).toEqual([
      ['fail', 'checkSession:fail session expired'],
      ['complete', 'checkSession:fail session expired']
    ]);
    bundle.dispose();
  });

  it('桥接返回失败语义的 errMsg 时告警一次，仍按成功交付且 :ok 不告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    (globalThis as any).__FMP_PLATFORM__ = {
      getUserProfile: () => ({ errMsg: 'getUserProfile:fail cancel' }),
      login: () => ({ errMsg: 'login:ok', code: 'c-1' })
    };

    const bundle = createApi(host as any);
    const { wx } = bundle;

    await expect(wx.getUserProfile({ desc: 'x' })).resolves.toEqual({ errMsg: 'getUserProfile:fail cancel' });
    await expect(wx.getUserProfile({ desc: 'x' })).resolves.toEqual({ errMsg: 'getUserProfile:fail cancel' });
    await expect(wx.login({})).resolves.toEqual({ errMsg: 'login:ok', code: 'c-1' });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('__FMP_PLATFORM__.getUserProfile');
    expect(warn.mock.calls[0][0]).toContain('throw / reject');
    bundle.dispose();
  });
});

describe('真实浏览器运行时：隐私弹窗、调试开关与 boot 前宿主桥接', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await launchBrowser();
  });

  beforeEach(async () => {
    page = await openRuntime(browser, {
      'pages/home/index': {
        definition: 'Page({})',
        template: '<view id="root">home</view>'
      }
    });
  });

  afterEach(async () => {
    await page?.close();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('setEnableDebug 在真实 overlay 挂载/切换/移除调试面板并同步 getAppBaseInfo', async () => {
    await page.evaluate(async () => {
      const wx = (window as any).wx;
      wx.getLogManager().info('hello-debug');
      await wx.setEnableDebug({ enableDebug: true });
    });

    const toggle = page.locator('[data-fmp-debug-toggle]');
    await expect(toggle.isVisible()).resolves.toBe(true);
    await toggle.click();
    const panelText = await page.locator('[data-fmp-debug-panel]').textContent();
    expect(panelText).toContain('hello-debug');

    const flagOn = await page.evaluate(() => (window as any).wx.getAppBaseInfo().enableDebug);
    expect(flagOn).toBe(true);

    await page.evaluate(async () => {
      await (window as any).wx.setEnableDebug({ enableDebug: false });
    });
    await expect(toggle.count()).resolves.toBe(0);
    const flagOff = await page.evaluate(() => (window as any).wx.getAppBaseInfo().enableDebug);
    expect(flagOff).toBe(false);
  });

  it('boot 配置里的 debug 作为 getAppBaseInfo().enableDebug 的初始值', async () => {
    await page.close();
    page = await openRuntime(browser, { 'pages/home/index': { definition: 'Page({})', template: '<view/>' } }, { debug: true });
    const flag = await page.evaluate(() => (window as any).wx.getAppBaseInfo().enableDebug);
    expect(flag).toBe(true);
  });

  it('getSetting/openSetting 只在 withSubscriptions=true 时带 subscriptionsSetting，初始 authSetting 为空', async () => {
    const initial = await page.evaluate(() => (window as any).wx.getSetting({}));
    expect(initial).toEqual({ errMsg: 'getSetting:ok', authSetting: {} });

    const withoutPromise = page.evaluate(() => (window as any).wx.openSetting({}));
    await page.waitForSelector('.fmp-modal');
    await page.locator('.fmp-modal-confirm').click();
    const without = await withoutPromise;
    expect(without).toEqual({ errMsg: 'openSetting:ok', authSetting: {} });
    await page.waitForFunction(() => document.querySelectorAll('.fmp-modal').length === 0);

    const withPromise = page.evaluate(() => (window as any).wx.openSetting({ withSubscriptions: true }));
    await page.waitForSelector('.fmp-modal');
    await page.locator('.fmp-modal-confirm').click();
    const withSubscriptions = await withPromise;
    expect(withSubscriptions).toEqual({
      errMsg: 'openSetting:ok',
      authSetting: {},
      subscriptionsSetting: { mainSwitch: true }
    });
  });

  it('openPrivacyContract 弹出可关闭的隐私协议对话框并立即 resolve :ok', async () => {
    const res = await page.evaluate(() => (window as any).wx.openPrivacyContract({}));
    expect(res.errMsg).toBe('openPrivacyContract:ok');
    const title = await page.locator('.fmp-modal-title').textContent();
    expect(title).toContain('用户隐私保护指引');
    await page.locator('.fmp-modal-confirm').click();
    await page.waitForFunction(() => document.querySelectorAll('.fmp-modal').length === 0);
  });

  it('requirePrivacyAuthorize 未注册监听时弹出真实授权框：拒绝则 fail，同意则成功并持久化', async () => {
    // 第一次：点击拒绝
    const firstPromise = page.evaluate(() =>
      (window as any).wx
        .requirePrivacyAuthorize({})
        .then((r: any) => ({ ok: true, res: r }))
        .catch((e: any) => ({ ok: false, err: e }))
    );
    await page.locator('.fmp-modal-cancel').waitFor({ state: 'visible' });
    await page.locator('.fmp-modal-cancel').click();
    const first = await firstPromise;
    expect(first).toEqual({
      ok: false,
      err: { errno: 104, errMsg: 'requirePrivacyAuthorize:fail privacy permission is not authorized' }
    });
    await page.waitForFunction(() => document.querySelectorAll('.fmp-modal').length === 0);

    // 第二次：点击同意
    const secondPromise = page.evaluate(() => (window as any).wx.requirePrivacyAuthorize({}));
    await page.locator('.fmp-modal-confirm').waitFor({ state: 'visible' });
    await page.locator('.fmp-modal-confirm').click();
    const second = await secondPromise;
    expect(second).toEqual({ errMsg: 'requirePrivacyAuthorize:ok' });

    // 第三次：已同意后直接成功，不弹窗
    const setting = await page.evaluate(() => (window as any).wx.getPrivacySetting({}));
    expect(setting.needAuthorization).toBe(false);
    const third = await page.evaluate(() => (window as any).wx.requirePrivacyAuthorize({}));
    expect(third).toEqual({ errMsg: 'requirePrivacyAuthorize:ok' });
  });

  it('boot 前注入 globalThis.__FMP_PLATFORM__ 在运行时内生效', async () => {
    await page.evaluate(async () => {
      (window as any).__FMP_PLATFORM__ = {
        login: () => Promise.resolve({ code: 'sso-code-2026' }),
        requestPayment: (opts: any) => Promise.resolve({ paidPackage: opts.package })
      };
      (window as any).__FMP__.boot({ config: { pages: ['pages/home/index'] } });
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    const result = await page.evaluate(async () => {
      const wx = (window as any).wx;
      const loginRes = await wx.login({});
      const payRes = await wx.requestPayment({ package: 'prepay_id=web-1' });
      return { loginRes, payRes };
    });

    expect(result.loginRes).toEqual({ errMsg: 'login:ok', code: 'sso-code-2026' });
    expect(result.payRes).toEqual({ errMsg: 'requestPayment:ok', paidPackage: 'prepay_id=web-1' });
  });

  it('boot({ platform }) 注入桥接并在 restartMiniProgram 后仍生效', async () => {
    await page.evaluate(async () => {
      (window as any).__FMP__.boot({
        config: { pages: ['pages/home/index'] },
        platform: { login: () => Promise.resolve({ code: 'boot-code' }) }
      });
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    const result = await page.evaluate(async () => {
      const before = await (window as any).wx.login({});
      await (window as any).wx.restartMiniProgram({});
      await new Promise(resolve => setTimeout(resolve, 0));
      const after = await (window as any).wx.login({});
      return { before, after };
    });

    expect(result.before).toEqual({ errMsg: 'login:ok', code: 'boot-code' });
    expect(result.after).toEqual({ errMsg: 'login:ok', code: 'boot-code' });
  });
});
