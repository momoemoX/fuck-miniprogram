# 宿主桥接契约与网络 Mock

下游应用依赖本运行时后，`wx.login`、支付、手机号等基础库 API 在浏览器里没有真实实现。本文定义两条互不重叠的注入路径：**宿主能力走平台桥接，网络数据走 `CacheManager`**。

## 职责划分

| 类别 | 注入点 | 覆盖 |
| --- | --- | --- |
| 宿主能力（登录、支付、授权、卡券、硬件…） | `globalThis.__FMP_PLATFORM__` 或 `boot({ platform })` | 引擎只能模拟或诚实失败的 API，以及 `button open-type` 事件 |
| 网络数据（`code2session`、业务接口、fixture） | `wx.createCacheManager()` + `on('request')`，或封装好的 `createMockPlatform({ routes })` | `wx.request` |

**不给桥接加 `request` 钩子。** 桥接的语义是"宿主提供引擎给不出的能力"，而 `wx.request` 是引擎已完整实现的传输层，并且规范已经提供了形状正好的拦截面。两处都收 request mock 会产生双源：谁优先、谁 reset、restart 后谁存活——三者答案都不同（桥接跨重启存活，CacheManager 随运行时实例销毁）。这正是 `wx.*` 覆盖层那类多入口不一致。

## 一、平台桥接

### 安装与生命周期

```js
// 方式一：boot 前设置全局
globalThis.__FMP_PLATFORM__ = { login: opts => ({ code: 'sso-code' }) };
__FMP__.boot({ config });

// 方式二：作为 boot 参数（整体覆盖全局那一份，两者只用一个）
__FMP__.boot({ config, platform: { login: opts => ({ code: 'sso-code' }) } });
```

桥接在**每次调用时现读** `globalThis`，因此：

- 可以在 boot 前或 boot 后任意时刻安装，用例之间直接替换，不需要重启运行时。
- 运行时**从不清理** `__FMP_PLATFORM__`，跨用例污染由使用方负责。
- `restartMiniProgram` 会重跑 boot 并重新应用 `boot({ platform })` 声明的桥接，所以它跨重启存活；boot 之后对 `globalThis.__FMP_PLATFORM__` 的临时改动可能被重启覆盖。

### 开发服务器注入

`fmp dev` 支持 `--platform <file>`：把 mock 写成项目目录外的一个普通浏览器脚本，业务代码不用为 mock 让步。脚本会追加在 `boot.js` 末尾执行——运行时和 `wx` 已经就绪，而 app 启动还在微任务里，所以 `onLaunch` / `onLoad` 的第一批请求也能拦住。

一个完整的文件（宿主能力桥接 + 网络 mock 都放这里）：

```js
// dev/mock-platform.js
globalThis.__FMP_PLATFORM__ = {
  login: () => ({ code: 'mock-code' })
};

__FMP__.createMockPlatform({
  routes: [
    { match: 'POST https://api.example.com/code2session', response: { data: { openid: 'o-1', session_key: 'k' } } },
    { match: '/api/profile', response: { data: { nick: 'tester' } } },
    { match: /\/api\/orders\/\d+/, response: { data: [] } },
    { match: evt => evt.data?.forceFail, error: { errMsg: 'cancel' } }
  ]
}).install();
```

```bash
node packages/cli/dist/index.js dev ./my-project --platform ./dev/mock-platform.js
```

- 桥接是每次调用现读的，在 boot 之后设置同样生效。
- 路由语法、成功 / 失败语义与 `createMockPlatform` 的其它约定见下文「四、`createMockPlatform`」。
- 文件在每次请求 `boot.js` 时现读，修改后 dev server 会通知页面刷新；启动时文件不存在直接报错，运行中被删则 `boot.js` 返回 500。
- 业务 mock 路由是下游应用的开发 fixture：放在项目目录外（如 `dev/`）随应用版本管理，不会进小程序包。
- `restartMiniProgram` 会销毁 CacheManager：改 mock 文件触发的整页刷新会重新执行注入脚本；应用内重启不会，mock 会失效。

### 覆盖范围

- **API**：`login`、`checkSession`、`getUserInfo`、`getUserProfile`、`requestPayment` / `requestOrderPayment` / `requestVirtualPayment`、`openCustomerServiceChat` / `openCustomerServiceConversation`、`openOfficialAccountArticle`、`getPrivacySetting` / `openPrivacyContract` / `requirePrivacyAuthorize`、`openCard` / `addCard` / `chooseCard`、`openBusinessView`、`openEmbeddedMiniProgram`、`getGroupEnterInfo`、`getWeRunData`、`getChannelsShareKey`、`getShareInfo`、`setTopBarText`、`setEnableDebug`、`navigateBackMiniProgram`、`makeBluetoothPair`、`startWifi` / `stopWifi` / `setWifiList`、`stopHCE`、`openBeacon` / `startBeaconDiscovery` / `stopBeaconDiscovery`。
- **`button open-type` 事件**：`getPhoneNumber`、`getRealtimePhoneNumber`（未提供时回落到 `getPhoneNumber`）、`contact`（走 `openCustomerServiceConversation`）。

注意 `wx.getPhoneNumber` **不存在**（与官方一致，手机号只能通过按钮事件获取），所以手机号只能靠桥接 mock，改 `wx` 对象覆盖不到。另外 `open-type="getUserInfo"` 走 `wx.getUserInfo`，与其余三个走桥接的入口策略不同。

### 成功与失败：只由 resolve / throw 决定

`errMsg` **不参与路由**。回调与 Promise 双形态由运行时统一交付，桥接实现不用管。

```js
// 成功：返回普通对象或 Promise，errMsg 由运行时补成 `<api>:ok`
login: opts => ({ code: 'sso-code' })

// 成功：返回 undefined / null 也算成功
checkSession: () => undefined

// 失败：必须 throw / reject
requestPayment: () => { throw { errCode: -2, errMsg: 'cancel' }; }
```

返回带失败语义的 `errMsg` 会走成功分支（触发 `success`、Promise resolve），是一个静默假成功。运行时会对此告警一次（按 API 名去重）：

```js
// ✗ 会 resolve 并触发 success，运行时告警
requestPayment: () => ({ errMsg: 'requestPayment:fail cancel' })
```

约定：**成功结果的 `errMsg` 必须以 `:ok` 结尾，要失败就 throw / reject。**

### 保留 errCode 等字段

抛出**带自有可枚举属性的普通对象**，除 `errMsg` 外的字段会原样带到失败结果里：

```js
requestPayment: () => Promise.reject({ errMsg: 'cancel', errCode: -2 })
// → { errMsg: 'requestPayment:fail cancel', errCode: -2 }
```

裸 `Error` 没有自有可枚举属性时会被原样抛出，自定义字段丢失。

### 调用约定

- 传给桥接的 options 已剔除 `success` / `fail` / `complete`。
- 桥接方法以 `this` 绑定到桥接对象，可以把状态放在对象上。

### 类型

```ts
import type { PlatformBridge, PlatformBridgeHandler } from '@fuck-miniprogram/engine/runtime';
```

## 二、网络 Mock：`CacheManager` 是正式路径

规范里的 [CacheManager.on](https://developers.weixin.qq.com/miniprogram/dev/api/storage/cachemanager/CacheManager.on.html)（基础库 2.24.0+）提供的 `request` 事件就是请求拦截钩子，形状正好是 mock 需要的：

- handler 收到 `evt.url` / `evt.data` / `evt.method` / `evt.request`（原始请求，返回 promise）。
- handler **必须返回 promise**：resolve 的数据作为 `wx.request` 的 success 结果，reject 的错误作为 fail 结果。
- 这次返回的结果**默认不写入缓存**；需要写入时调用 `evt.request({ needUpdateCache: true })`。
- 只在缓存管理器开启阶段触发。

```js
const cm = wx.createCacheManager({ mode: 'always' });
cm.on('request', async evt => {
  if (evt.url === 'https://api.example.com/code2session') {
    return { data: { openid: 'o-1', session_key: 'k' }, statusCode: 200, header: {}, cookies: [] };
  }
  return evt.request(); // 未命中则透传真实网络
});
```

### 约束

- **必须处于开启阶段**：拦截只在 `state === 1` 时生效。`mode: 'always'` 构造即为 1；`mode: 'none'` 需要再调 `start()`。
- **单槽**：一个 manager 只取第一个 `request` 监听器，多个 helper 无法叠加。
- **多 manager 顺序**：运行时在第一个 `state === 1` 且有 handler 的 manager 处返回，业务自己先注册拦截器会让 helper 失效。
- **重启后需重装**：CacheManager 随运行时实例销毁，生命周期与桥接相反。
- **二进制请求同样被拦截**：`responseType: 'arraybuffer'` 与 `ArrayBuffer` 请求体都会走 handler 和规则缓存（官方文档没有豁免）。缓存键对二进制请求体按字节长度 + 内容摘要区分，不会因为 `JSON.stringify(ArrayBuffer) === '{}'` 而让不同请求体共用同一条缓存。

### 未覆盖的传输

`downloadFile` / `uploadFile` / `connectSocket` 在规范里**没有**对应钩子。如确有拦截需求，应新增一个明确标注为运行时扩展的拦截点，不要塞进桥接。

## 三、职责边界

- `wx.login` 无桥接时返回本地生成的假 code 并告警一次，目的是不阻断 `onLaunch`。这个 code 拿去真实 `code2session` 必然失败——它只是"不炸"，不是"能用"。
- 任何要参与真实后端交换的凭证（code → openid/session、支付 prepay、手机号 code）必须由下游提供，且**成对提供**：桥接 `login` 的同时必须给 `code2session` 配网络 stub，否则会出现"login 成功、换 session 失败"的半真状态，比直接失败更难排查。

## 四、`createMockPlatform`：网络 mock helper

网络侧 fixture 的封装，建在 CacheManager 之上，随运行时一起导出：

```js
const mock = __FMP__.createMockPlatform({
  routes: [
    { match: 'POST https://api.example.com/code2session', response: { data: { openid: 'o-1', session_key: 'k' } } },
    { match: '/api/profile', response: { data: { nick: 'tester' } } },
    { match: /\/api\/orders\/\d+/, response: { data: [] } },
    { match: evt => evt.data?.forceFail, error: { errMsg: 'cancel' } }
  ]
});
mock.install();

await wx.request({ url: 'https://api.example.com/code2session', method: 'POST', data: { code } });
// → { errMsg: 'request:ok', data: { openid: 'o-1', session_key: 'k' }, statusCode: 200, header: {} }

mock.calls;    // 按到达顺序记录的全部请求，含未命中的
mock.reset();  // 清空路由与记录
mock.teardown(); // 摘掉拦截，请求回到真实网络
```

约定：

- `match` 支持 `'GET https://host/path'`（方法 + 完整 URL）、`'/path?query'`（只比 pathname/search）、RegExp 和判定函数。
- `response` 是 `wx.request` 的成功结果，缺省补 `statusCode: 200` / `header: {}`；`error` 给了就 reject，走 fail（`wx.request` 的 fail 结果只带 `errMsg`，自定义字段不会保留）。
- `delay` 命中后延迟多少毫秒再返回，用来复现真实网络时序（例如登录成功回调依赖页面已挂载时的 `getCurrentPages()`）。
- 未命中默认透传真实网络（`evt.request()`，不写缓存）；`passthrough: false` 时未命中直接 reject。
- 单槽：helper 独占一个 `request` 监听器。业务自己再注册拦截器、或在 helper 之前创建带 handler 的 manager，都会让 helper 失效。
- `restartMiniProgram` 会销毁 CacheManager，**必须重新 `install()`**（与桥接相反）。

宿主能力仍走桥接，不要用 helper 去 mock `wx.login`。

