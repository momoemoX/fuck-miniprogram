/**
 * 开放接口：登录、授权、用户信息、设置、扫码、客服、更新、支付
 *
 * 浏览器里没有微信账号体系：login 返回本地生成的 code，授权状态存在
 * localStorage，用户信息是稳定的模拟值。调用形态、回调与失败原因保持真实。
 */

import { showActionSheet, showContactForm, showModal, showSettingsForm } from '../overlay';
import { scopedKey } from './namespace';
import { apiFail, requireNonEmptyString, tryPlatformBridge, unsupportedFail } from './platform-bridge';
import type { WxHost } from './types';
import { invoke, syncResult, uid } from './util';


/** project.config.json 的 appid（构建期写进 __wxConfig）；直接 boot 时用固定占位值 */
function accountAppId(): string {
  const appId = (globalThis as any).__wxConfig?.appId;
  return typeof appId === 'string' && appId && appId !== 'fmp-engine' ? appId : 'fmpengine00000000';
}

const SCOPE_NAMES: Record<string, string> = {
  'scope.userInfo': '用户信息',
  'scope.userLocation': '位置信息',
  'scope.address': '通讯地址',
  'scope.invoice': '发票',
  'scope.invoiceTitle': '发票抬头',
  'scope.werun': '微信运动步数',
  'scope.record': '录音功能',
  'scope.writePhotosAlbum': '保存到相册',
  'scope.camera': '摄像头',
  'scope.addPhoneContact': '添加到联系人'
};

export class OpenApi {
  private authSetting: Record<string, boolean> = {};
  private userInfo = {
    nickName: 'fmp 用户',
    avatarUrl:
      'data:image/svg+xml;utf8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132"><rect width="132" height="132" rx="16" fill="#07c160"/><circle cx="66" cy="50" r="22" fill="#fff"/><path d="M26 118c4-24 20-36 40-36s36 12 40 36z" fill="#fff"/></svg>'
      ),
    gender: 0,
    country: '中国',
    province: '广东',
    city: '深圳',
    language: 'zh_CN'
  };

  /** 授权记录同样按应用隔离 */
  private readonly scopeKey = scopedKey('fmp:auth');
  private readonly privacyKey = scopedKey('fmp:privacy');
  private privacyAuthorized = false;
  private readonly privacyListeners = new Set<
    (resolve: (res?: { event?: string; buttonId?: string }) => void, eventInfo: { referrer: string }) => void
  >();
  private loginWarned = false;

  constructor(private readonly host: WxHost) {
    try {
      const raw = localStorage.getItem(this.scopeKey);
      if (raw) this.authSetting = JSON.parse(raw);
    } catch {
      /* 忽略 */
    }
    try {
      this.privacyAuthorized = localStorage.getItem(this.privacyKey) === 'true';
    } catch {
      /* 忽略 */
    }
  }

  private savePrivacy(agreed: boolean) {
    this.privacyAuthorized = agreed;
    try {
      localStorage.setItem(this.privacyKey, agreed ? 'true' : 'false');
    } catch {
      /* 忽略 */
    }
  }

  private save() {
    try {
      localStorage.setItem(this.scopeKey, JSON.stringify(this.authSetting));
    } catch {
      /* 忽略 */
    }
  }

  private settings() {
    // 官方 getSetting 只返回已请求过的权限；未请求过的 scope（含系统级）不出现在结果里
    const setting: Record<string, boolean> = {};
    for (const scope of Object.keys(SCOPE_NAMES)) {
      if (scope in this.authSetting) setting[scope] = this.authSetting[scope];
    }
    return setting;
  }

  /** 已允许直接通过，已拒绝不再弹窗，未请求才走授权模态 */
  private async ensureScope(scope: string) {
    if (this.authSetting[scope] === true) return;
    if (this.authSetting[scope] === false) throw new Error('auth deny');
    if (!(await this.ask(scope))) throw new Error('auth deny');
  }

  private async ask(scope: string): Promise<boolean> {
    const name = SCOPE_NAMES[scope] ?? scope;
    const result = await showModal(this.host.overlay(), {
      title: '授权',
      content: `fmp-engine 请求使用「${name}」`,
      confirmText: '允许',
      cancelText: '拒绝',
      confirmColor: '#07c160'
    });
    this.authSetting[scope] = result.confirm;
    this.save();
    return result.confirm;
  }

  api() {
    return {
      login: (options: any) =>
        invoke('login', options, opts => {
          const bridged = tryPlatformBridge('login', opts);
          if (bridged) return bridged;
          if (!this.loginWarned) {
            this.loginWarned = true;
            console.warn(
              '[fmp-engine] wx.login 未配置宿主桥接，返回本地模拟 code（后端 code2session 将失败）；请设置 globalThis.__FMP_PLATFORM__.login'
            );
          }
          return { code: uid('code').replace(/-/g, ''), anonymousCode: '' };
        }),
      checkSession: (options: any) =>
        invoke('checkSession', options, opts => {
          const bridged = tryPlatformBridge('checkSession', opts);
          if (bridged) return bridged;
          unsupportedFail('checkSession', 'no valid WeChat session in Web environment');
        }),

      authorize: (options: any) =>
        invoke('authorize', options, async opts => {
          const scope = String(opts?.scope ?? '');
          if (!scope) throw new Error('parameter error: "scope" is required');
          await this.ensureScope(scope);
          return {};
        }),

      // 官方 3.7.0：插件预授权，scope 白名单外的直接失败（官方消息原文）
      authorizeForMiniProgram: (options: any) =>
        invoke('authorizeForMiniProgram', options, async opts => {
          const scope = String(opts?.scope ?? '');
          const allowed = ['scope.record', 'scope.writePhotosAlbum', 'scope.camera', 'scope.addPhoneContact', 'scope.bluetooth', 'scope.voip'];
          if (!allowed.includes(scope)) throw new Error(`scope "${scope}" is not supported to be authorized by plugin.`);
          if (this.authSetting[scope]) return {};
          const granted = await this.ask(scope);
          if (!granted) throw new Error('authorize:fail auth deny');
          return {};
        }),

      addPhoneContact: (options: any) =>
        invoke('addPhoneContact', options, async opts => {
          if (!opts?.firstName) throw new Error('parameter error: "firstName" is required');
          await this.ensureScope('scope.addPhoneContact');
          const contact = await showContactForm(this.host.overlay(), {
            firstName: opts.firstName,
            lastName: opts.lastName,
            mobilePhoneNumber: opts.mobilePhoneNumber,
            email: opts.email,
            organization: opts.organization,
            title: opts.title
          });
          if (!contact) throw new Error('cancel');
          downloadVCard(contact);
          return {};
        }),

      getSetting: (options: any) =>
        invoke('getSetting', options, opts => ({
          authSetting: this.settings(),
          // 官方：subscriptionsSetting 只在 withSubscriptions === true 时返回
          ...(opts.withSubscriptions === true ? { subscriptionsSetting: { mainSwitch: true } } : {})
        })),

      openSetting: (options: any) =>
        invoke('openSetting', options, async opts => {
          const rows = Object.entries(this.settings()).map(([scope, granted]) => ({
            scope,
            label: SCOPE_NAMES[scope] ?? scope,
            checked: granted
          }));
          const values = await showSettingsForm(this.host.overlay(), rows);
          // 关闭设置页不修改；完成时只写回列出的 scope
          if (values) {
            for (const [scope, granted] of Object.entries(values)) this.authSetting[scope] = granted;
            this.save();
          }
          return {
            authSetting: this.settings(),
            ...(opts.withSubscriptions === true ? { subscriptionsSetting: { mainSwitch: true } } : {})
          };
        }),

      getUserInfo: (options: any) =>
        invoke('getUserInfo', options, opts => {
          const bridged = tryPlatformBridge('getUserInfo', opts);
          if (bridged) return bridged;
          return {
            userInfo: { ...this.userInfo, ...(opts?.withCredentials ? {} : {}) },
            rawData: JSON.stringify(this.userInfo),
            signature: '',
            encryptedData: '',
            iv: '',
            cloudID: ''
          };
        }),

      getUserProfile: (options: any) =>
        invoke('getUserProfile', options, async opts => {
          const bridged = tryPlatformBridge('getUserProfile', opts);
          if (bridged) return bridged;
          if (!opts?.desc) throw new Error('parameter error: "desc" is required');
          // 官方行为：每次调用都弹同意窗，不落 scope
          const result = await showModal(this.host.overlay(), {
            title: '获取用户信息',
            content: String(opts.desc),
            confirmText: '允许',
            cancelText: '拒绝',
            ariaLabel: '获取用户信息'
          });
          if (!result.confirm) throw new Error('cancel');
          return {
            userInfo: { ...this.userInfo },
            rawData: JSON.stringify(this.userInfo),
            signature: '',
            encryptedData: '',
            iv: '',
            cloudID: ''
          };
        }),

      requestSubscribeMessage: (options: any) =>
        invoke('requestSubscribeMessage', options, async opts => {
          const ids: string[] = opts?.tmplIds ?? [];
          if (!ids.length) throw new Error('parameter error: "tmplIds" is required');
          const result = await showModal(this.host.overlay(), {
            title: '订阅消息',
            content: `是否允许发送 ${ids.length} 条订阅消息？`,
            confirmText: '允许',
            cancelText: '拒绝'
          });
          const settings: Record<string, string> = {};
          for (const id of ids) settings[id] = result.confirm ? 'accept' : 'reject';
          return settings;
        }),

      chooseAddress: (options: any) =>
        invoke('chooseAddress', options, async () => {
          await this.ensureScope('scope.address');
          const index = await showActionSheet(this.host.overlay(), {
            itemList: ['张三 广东省深圳市南山区科技园 1 号']
          });
          if (index === null) throw new Error('cancel');
          return {
            userName: '张三',
            postalCode: '518000',
            provinceName: '广东省',
            cityName: '深圳市',
            countyName: '南山区',
            detailInfo: '科技园 1 号',
            nationalCode: '440305',
            telNumber: '13800000000'
          };
        }),

      chooseInvoiceTitle: (options: any) =>
        invoke('chooseInvoiceTitle', options, async () => {
          await this.ensureScope('scope.invoiceTitle');
          const index = await showActionSheet(this.host.overlay(), {
            itemList: ['深圳市示例科技有限公司']
          });
          if (index === null) throw new Error('cancel');
          return {
            type: '0',
            title: '深圳市示例科技有限公司',
            taxNumber: '91440300MA5XXXXXXX',
            companyAddress: '深圳市南山区科技园 1 号',
            telephone: '0755-00000000',
            bankName: '招商银行',
            bankAccount: '0000 0000 0000 0000'
          };
        }),

      chooseInvoice: (options: any) =>
        invoke('chooseInvoice', options, async () => {
          await this.ensureScope('scope.invoice');
          const index = await showActionSheet(this.host.overlay(), {
            itemList: ['示例发票卡（深圳市示例科技有限公司）']
          });
          if (index === null) throw new Error('cancel');
          return {
            invoiceInfo: JSON.stringify({
              card_id: 'card_001',
              encrypt_code: 'enc_001',
              app_id: 'wx1234567890abcdef'
            })
          };
        }),

      scanCode: (options: any) =>
        invoke('scanCode', options, async opts => {
          const detector = (window as any).BarcodeDetector;
          const onlyFromCamera = !!opts?.onlyFromCamera;
          return new Promise((resolve, reject) => {
            const layer = document.createElement('div');
            layer.className = 'fmp-scan';
            layer.setAttribute('role', 'dialog');
            layer.setAttribute('aria-label', '扫码');
            layer.innerHTML = `<div class="fmp-scan-panel">
              <div class="fmp-scan-title">扫码</div>
              <div class="fmp-scan-view"><video class="fmp-scan-video" muted playsinline></video><div class="fmp-scan-frame"></div></div>
              <div class="fmp-scan-status" role="status">正在打开摄像头…</div>
              <div class="fmp-scan-actions"><button class="fmp-scan-file" type="button">从相册选择</button><button class="fmp-scan-cancel" type="button">取消</button></div>
            </div>`;
            const status = layer.querySelector('.fmp-scan-status') as HTMLElement;
            const video = layer.querySelector('video') as HTMLVideoElement;
            video.muted = true;

            let stream: MediaStream | null = null;
            let closed = false;
            let timer: ReturnType<typeof setTimeout> | null = null;

            const teardown = () => {
              if (timer) {
                clearTimeout(timer);
                timer = null;
              }
              if (stream) {
                stream.getTracks().forEach(track => track.stop());
                stream = null;
              }
              layer.remove();
            };
            const settle = (action: () => void) => {
              if (closed) return false;
              closed = true;
              teardown();
              action();
              return true;
            };
            const succeed = (result: { result: string; scanType: string; charSet: string; path: string }) =>
              settle(() => resolve(result));
            const cancel = () => settle(() => reject(new Error('cancel')));
            const fail = (message: string) => settle(() => reject(new Error(message)));

            layer.querySelector('.fmp-scan-cancel')!.addEventListener('click', cancel);

            const pickFile = () =>
              new Promise<File | null>(resolvePick => {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = 'image/*';
                input.onchange = () => resolvePick(input.files?.[0] ?? null);
                input.oncancel = () => resolvePick(null);
                input.click();
              });

            const scanFile = async () => {
              const file = await pickFile();
              if (closed) return;
              if (!file) {
                cancel();
                return;
              }
              const url = URL.createObjectURL(file);
              if (typeof detector === 'function') {
                try {
                  const bar = new detector({ formats: ['qr_code', 'ean_13', 'code_128'] });
                  const bitmap = await createImageBitmap(file);
                  const codes = await bar.detect(bitmap);
                  if (closed) return;
                  if (codes.length) {
                    succeed({ result: codes[0].rawValue, scanType: 'QR_CODE', charSet: 'UTF-8', path: url });
                    return;
                  }
                } catch {
                  /* 识别失败 */
                }
              }
              URL.revokeObjectURL(url);
              if (!closed) fail('scanCode:fail no code found');
            };

            const fileButton = layer.querySelector('.fmp-scan-file') as HTMLButtonElement | null;
            if (onlyFromCamera) fileButton?.remove();
            else fileButton?.addEventListener('click', () => void scanFile());

            const startCamera = async () => {
              const media = navigator.mediaDevices;
              if (!media?.getUserMedia) {
                status.textContent = '无法访问摄像头';
                return;
              }
              let next: MediaStream;
              try {
                next = await media.getUserMedia({ video: { facingMode: 'environment' } });
              } catch {
                if (!closed) status.textContent = '无法访问摄像头';
                return;
              }
              if (closed) {
                next.getTracks().forEach(track => track.stop());
                return;
              }
              stream = next;
              video.srcObject = next;
              try {
                await video.play();
              } catch {
                /* 预览播放失败时仍尝试识别 */
              }
              if (closed) return;
              if (typeof detector !== 'function') {
                status.textContent = '当前环境不支持扫码';
                return;
              }
              const bar = new detector({ formats: ['qr_code', 'ean_13', 'code_128'] });
              const scan = async () => {
                if (closed) return;
                try {
                  const codes = await bar.detect(video);
                  if (closed) return;
                  if (codes.length) {
                    succeed({ result: codes[0].rawValue, scanType: 'QR_CODE', charSet: 'UTF-8', path: '' });
                    return;
                  }
                } catch {
                  /* 单帧识别失败，稍后重试 */
                }
                if (closed) return;
                status.textContent = '未识别到二维码，请调整后重试';
                timer = setTimeout(() => void scan(), 300);
              };
              await scan();
            };

            this.host.overlay().appendChild(layer);
            void startCamera().catch(() => {
              if (!closed) status.textContent = '扫码失败，请重试';
            });
          });
        }),

      // 客服
      openCustomerServiceChat: (options: any) =>
        invoke('openCustomerServiceChat', options, opts => {
          const bridged = tryPlatformBridge('openCustomerServiceChat', opts);
          if (bridged) return bridged;
          if (!opts?.extInfo || typeof opts.extInfo !== 'object') {
            throw new Error('parameter error: "extInfo" is required');
          }
          const url = requireNonEmptyString(opts.extInfo, 'url');
          requireNonEmptyString(opts, 'corpId');
          window.open(url, '_blank');
          return {};
        }),
      openCustomerServiceConversation: (options: any) =>
        invoke('openCustomerServiceConversation', options, opts => {
          const bridged = tryPlatformBridge('openCustomerServiceConversation', opts);
          if (bridged) return bridged;
          unsupportedFail('openCustomerServiceConversation', 'customer service conversation is only available in WeChat client');
        }),
      // 公众号文章只能由微信客户端打开
      openOfficialAccountArticle: (options: any) =>
        invoke('openOfficialAccountArticle', options, opts => {
          const bridged = tryPlatformBridge('openOfficialAccountArticle', opts);
          if (bridged) return bridged;
          unsupportedFail('openOfficialAccountArticle', 'opening official account articles is only available in WeChat client');
        }),

      // 账号 / 更新 / 启动参数
      getAccountInfoSync: () =>
        syncResult('getAccountInfoSync', {
          miniProgram: {
            appId: accountAppId(),
            envVersion: 'develop',
            version: '0.0.0'
          },
          plugin: {
            appId: '',
            version: '',
            envVersion: 'develop'
          }
        }),

      getUpdateManager: () => {
        const listeners = new Map<string, Set<(...args: any[]) => void>>();
        const on = (name: string, callback: (...args: any[]) => void) => {
          let set = listeners.get(name);
          if (!set) {
            set = new Set();
            listeners.set(name, set);
          }
          set.add(callback);
        };
        const emit = (name: string, payload?: any) => {
          for (const callback of Array.from(listeners.get(name) ?? [])) callback(payload);
        };
        return {
          onCheckForUpdate: (callback: (res: { hasUpdate: boolean }) => void) => on('check', callback),
          onUpdateReady: (callback: () => void) => on('ready', callback),
          onUpdateFailed: (callback: () => void) => on('failed', callback),
          applyUpdate: () => {
            emit('ready');
            location.reload();
          },
          onCheckForUpdateEnd: () => undefined,
          __check: () => {
            emit('check', { hasUpdate: false });
          }
        };
      },

      // 运行环境
      getLaunchOptionsSync: () => this.host.launchOptions(),
      getEnterOptionsSync: () => this.host.launchOptions(),
      onAppShow: (callback: (res: any) => void) => this.host.on('appShow', callback),
      offAppShow: (callback?: (res: any) => void) => this.host.off('appShow', callback),
      onAppHide: (callback: () => void) => this.host.on('appHide', callback),
      offAppHide: (callback?: () => void) => this.host.off('appHide', callback),
      onError: (callback: (res: any) => void) => this.host.on('error', callback),
      offError: (callback?: (res: any) => void) => this.host.off('error', callback),
      onUnhandledRejection: (callback: (res: any) => void) => this.host.on('unhandledRejection', callback),
      offUnhandledRejection: (callback?: (res: any) => void) => this.host.off('unhandledRejection', callback),
      onPageNotFound: (callback: (res: any) => void) => this.host.on('pageNotFound', callback),
      offPageNotFound: (callback?: (res: any) => void) => this.host.off('pageNotFound', callback),
      onApiCategoryChange: (callback: (res: any) => void) => this.host.on('apiCategoryChange', callback),
      offApiCategoryChange: (callback?: (res: any) => void) => this.host.off('apiCategoryChange', callback),

      // 隐私
      getPrivacySetting: (options: any) =>
        invoke('getPrivacySetting', options, opts => {
          const bridged = tryPlatformBridge('getPrivacySetting', opts);
          if (bridged) return bridged;
          return {
            needAuthorization: !this.privacyAuthorized,
            privacyContractName: '《用户隐私保护指引》'
          };
        }),
      openPrivacyContract: (options: any) =>
        invoke('openPrivacyContract', options, opts => {
          const bridged = tryPlatformBridge('openPrivacyContract', opts);
          if (bridged) return bridged;
          const overlay = this.host.overlay?.();
          if (!overlay || typeof document === 'undefined') {
            throw new Error('privacy contract UI is unavailable');
          }
          const customContent = (globalThis as any).__wxConfig?.privacyContractContent;
          const content =
            typeof customContent === 'string' && customContent.trim()
              ? customContent
              : `本小程序（${accountAppId()}）运行在 Web 宿主环境中，隐私数据处理遵循当前站点与小程序的隐私保护指引。`;
          void showModal(overlay, {
            title: '《用户隐私保护指引》',
            content,
            showCancel: false,
            confirmText: '我知道了'
          });
          this.host.emit('openPrivacyContract', { appId: accountAppId() });
          return {};
        }),
      requirePrivacyAuthorize: (options: any) =>
        invoke('requirePrivacyAuthorize', options, async opts => {
          const bridged = tryPlatformBridge('requirePrivacyAuthorize', opts);
          if (bridged) return bridged;
          if (this.privacyAuthorized) return {};
          if (this.privacyListeners.size > 0) {
            const agreed = await new Promise<boolean>(resolve => {
              let settled = false;
              const finish = (value: boolean) => {
                if (settled) return;
                settled = true;
                resolve(value);
              };
              const resolver = (res?: { event?: string; buttonId?: string }) => {
                const event = res?.event;
                if (event === 'exposureAuthorization') return;
                if (event === 'agree') finish(true);
                else finish(false);
              };
              for (const listener of Array.from(this.privacyListeners)) {
                listener(resolver, { referrer: 'requirePrivacyAuthorize' });
              }
            });
            if (agreed) {
              this.savePrivacy(true);
              return {};
            }
            throw apiFail('requirePrivacyAuthorize', 'privacy permission is not authorized', { errno: 104 });
          }
          const overlay = this.host.overlay?.();
          if (!overlay || typeof document === 'undefined') {
            throw apiFail('requirePrivacyAuthorize', 'privacy authorization UI is unavailable', { errno: 104 });
          }
          const result = await showModal(overlay, {
            title: '用户隐私保护提示',
            content: '使用本小程序前，请阅读并同意《用户隐私保护指引》。',
            confirmText: '同意',
            cancelText: '拒绝',
            confirmColor: '#07c160'
          });
          if (!result.confirm) {
            throw apiFail('requirePrivacyAuthorize', 'privacy permission is not authorized', { errno: 104 });
          }
          this.savePrivacy(true);
          return {};
        }),
      onNeedPrivacyAuthorization: (
        callback: (resolve: (res?: { event?: string; buttonId?: string }) => void, eventInfo: { referrer: string }) => void
      ) => {
        if (typeof callback === 'function') this.privacyListeners.add(callback);
        this.host.on('needPrivacyAuthorization', callback);
      },

      // 微信运动 / 生物认证 / 卡券
      getWeRunData: (options: any) =>
        invoke('getWeRunData', options, opts => {
          const bridged = tryPlatformBridge('getWeRunData', opts);
          if (bridged) return bridged;
          unsupportedFail('getWeRunData', 'WeRun data is only available in WeChat client');
        }),
      checkIsSupportSoterAuthentication: (options: any) =>
        invoke('checkIsSupportSoterAuthentication', options, () => ({ supportMode: ['fingerPrint'] })),
      checkIsSoterEnrolledInDevice: (options: any) =>
        invoke('checkIsSoterEnrolledInDevice', options, () => ({ isEnrolled: true })),
      startSoterAuthentication: (options: any) =>
        invoke('startSoterAuthentication', options, () => ({ errCode: 0, authMode: 'fingerPrint', resultJSON: '{}', resultJSONSignature: '' })),
      openCard: (options: any) =>
        invoke('openCard', options, opts => {
          const bridged = tryPlatformBridge('openCard', opts);
          if (bridged) return bridged;
          if (!Array.isArray(opts?.cardList) || opts.cardList.length === 0) {
            throw new Error('parameter error: "cardList" must be a non-empty array');
          }
          for (const item of opts.cardList) {
            if (!item || typeof item !== 'object' || typeof item.cardId !== 'string' || !item.cardId || typeof item.code !== 'string' || !item.code) {
              throw new Error('parameter error: each item in "cardList" requires non-empty "cardId" and "code"');
            }
          }
          unsupportedFail('openCard', 'WeChat card wallet is only available in WeChat client');
        }),
      addCard: (options: any) =>
        invoke('addCard', options, opts => {
          const bridged = tryPlatformBridge('addCard', opts);
          if (bridged) return bridged;
          if (!Array.isArray(opts?.cardList) || opts.cardList.length === 0) {
            throw new Error('parameter error: "cardList" must be a non-empty array');
          }
          for (const item of opts.cardList) {
            if (!item || typeof item !== 'object' || typeof item.cardId !== 'string' || !item.cardId || typeof item.cardExt !== 'string') {
              throw new Error('parameter error: each item in "cardList" requires "cardId" and "cardExt"');
            }
          }
          unsupportedFail('addCard', 'WeChat card wallet is only available in WeChat client');
        }),

      // 支付：无宿主桥接时先校验必填参数，再诚实失败
      requestPayment: (options: any) =>
        invoke('requestPayment', options, opts => {
          const bridged = tryPlatformBridge('requestPayment', opts);
          if (bridged) return bridged;
          requireNonEmptyString(opts, 'timeStamp');
          requireNonEmptyString(opts, 'nonceStr');
          requireNonEmptyString(opts, 'package');
          requireNonEmptyString(opts, 'paySign');
          unsupportedFail('requestPayment', 'WeChat Pay is only available in WeChat client');
        }),
      requestVirtualPayment: (options: any) =>
        invoke('requestVirtualPayment', options, opts => {
          const bridged = tryPlatformBridge('requestVirtualPayment', opts);
          if (bridged) return bridged;
          const signData = opts?.signData;
          if (
            signData === undefined ||
            signData === null ||
            signData === '' ||
            (typeof signData !== 'string' && (typeof signData !== 'object' || Array.isArray(signData)))
          ) {
            throw apiFail('requestVirtualPayment', 'parameter error: "signData" is required', { errCode: 1001 });
          }
          requireNonEmptyString(opts, 'mode', { errCode: 1001 }, 'requestVirtualPayment');
          requireNonEmptyString(opts, 'paySig', { errCode: 1001 }, 'requestVirtualPayment');
          requireNonEmptyString(opts, 'signature', { errCode: 1001 }, 'requestVirtualPayment');
          unsupportedFail('requestVirtualPayment', 'Midas virtual payment is only available in WeChat client', { errCode: -1 });
        }),
      requestOrderPayment: (options: any) =>
        invoke('requestOrderPayment', options, opts => {
          const bridged = tryPlatformBridge('requestOrderPayment', opts);
          if (bridged) return bridged;
          requireNonEmptyString(opts, 'timeStamp');
          requireNonEmptyString(opts, 'nonceStr');
          requireNonEmptyString(opts, 'package');
          requireNonEmptyString(opts, 'paySign');
          unsupportedFail('requestOrderPayment', 'WeChat order payment is only available in WeChat client');
        }),

      // 设备订阅消息：与订阅消息同一套授权流程
      requestSubscribeDeviceMessage: (options: any) =>
        invoke('requestSubscribeDeviceMessage', options, opts => ({
          [String(opts?.tmplIds?.[0] ?? 'default')]: 'accept'
        })),

      // 打开业务视图（需要微信客户端）
      openBusinessView: (options: any) =>
        invoke('openBusinessView', options, opts => {
          const bridged = tryPlatformBridge('openBusinessView', opts);
          if (bridged) return bridged;
          unsupportedFail('openBusinessView', 'openBusinessView is only available in WeChat client');
        }),

      // 视频号：浏览器无法唤起，保留标准失败结构
      openChannelsUserProfile: (options: any) =>
        invoke('openChannelsUserProfile', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),
      openChannelsLive: (options: any) =>
        invoke('openChannelsLive', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),
      openChannelsEvent: (options: any) =>
        invoke('openChannelsEvent', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),
      openChannelsActivity: (options: any) =>
        invoke('openChannelsActivity', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),
      getChannelsLiveInfo: (options: any) =>
        invoke('getChannelsLiveInfo', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),
      getChannelsLiveNoticeInfo: (options: any) =>
        invoke('getChannelsLiveNoticeInfo', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),
      reserveChannelsLive: (options: any) =>
        invoke('reserveChannelsLive', options, () => {
          throw new Error('channels is only available in WeChat client');
        }),

      // 群聊进入场景（需要微信群聊启动上下文）
      getGroupEnterInfo: (options: any) =>
        invoke('getGroupEnterInfo', options, opts => {
          const bridged = tryPlatformBridge('getGroupEnterInfo', opts);
          if (bridged) return bridged;
          unsupportedFail('getGroupEnterInfo', 'group enter info is only available in WeChat client', { errCode: 40097 });
        }),

      // 卡券
      chooseCard: (options: any) =>
        invoke('chooseCard', options, opts => {
          const bridged = tryPlatformBridge('chooseCard', opts);
          if (bridged) return bridged;
          unsupportedFail('chooseCard', 'chooseCard is only available in WeChat client');
        })
    };
  }
}

function vCardText(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
}

/** Web 端没有通讯录写入能力，用 vCard 下载替代 */
function downloadVCard(contact: Record<string, string>) {
  const first = contact.firstName ?? '';
  const last = contact.lastName ?? '';
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${vCardText(last)};${vCardText(first)};;;`,
    `FN:${vCardText([first, last].filter(Boolean).join(' '))}`
  ];
  if (contact.mobilePhoneNumber) lines.push(`TEL;TYPE=CELL:${vCardText(contact.mobilePhoneNumber)}`);
  if (contact.email) lines.push(`EMAIL:${vCardText(contact.email)}`);
  if (contact.organization) lines.push(`ORG:${vCardText(contact.organization)}`);
  if (contact.title) lines.push(`TITLE:${vCardText(contact.title)}`);
  lines.push('END:VCARD');
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/vcard;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${first || last || 'contact'}.vcf`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
