/**
 * 原生浮层的度量与动效令牌
 *
 * 客户端在 iOS 和 Android 上不是同一套：iOS 的弹层更慢、更"重"，靠速度决定是否关闭；
 * Android 更快、更"干脆"，更早按位移判定。这里把差异收敛成两份数据，
 * sheet / preview / toast 只读令牌，不再各自写死数字。
 *
 * 数值是观感拟合的结果，不是从客户端里抓出来的常量；换平台只会换整份令牌，
 * 不会散落成 if (android) 分支。
 */

export type PlatformFamily = 'ios' | 'android';

export interface MotionTokens {
  /** 底部弹层进场 / 退场（毫秒） */
  sheetEnter: number;
  sheetExit: number;
  /** 居中弹窗进场 / 退场 */
  dialogEnter: number;
  dialogExit: number;
  /** 居中弹窗的起始缩放 */
  dialogScale: number;
  /** 下拉关闭的位移阈值（px）与速度阈值（px/ms） */
  dismissDistance: number;
  dismissVelocity: number;
  /** 拖动结束后吞噬 click 的时长，避免"拖完顺手点中一项" */
  clickGuard: number;
  /** 回弹弹簧 */
  springStiffness: number;
  springDamping: number;
  /** Toast 进出场与起始缩放 */
  toastEnter: number;
  toastExit: number;
  toastScale: number;
  /** 预览层进场 / 退场 / 翻页落位 / 回弹归位 */
  previewEnter: number;
  previewExit: number;
  /** 预览层下拉关闭的位移 / 速度阈值 */
  previewDismissDistance: number;
  previewDismissVelocity: number;
  pageSettle: number;
  snapBack: number;
  /** 双击放大 */
  zoomEnter: number;
  /** 预览层单击后等多久关闭（等双击来取消） */
  tapClose: number;
}

export interface MetricTokens {
  navigationBarHeight: number;
  tabBarHeight: number;
  /** actionSheet 取消区与选项卡片之间的空隙；0 表示连成一块 */
  actionSheetCancelGap: number;
  /** 圆角（px） */
  sheetRadius: number;
  dialogRadius: number;
}

const IOS_MOTION: MotionTokens = {
  sheetEnter: 300,
  sheetExit: 200,
  dialogEnter: 220,
  dialogExit: 180,
  dialogScale: 0.92,
  dismissDistance: 96,
  dismissVelocity: 0.5,
  clickGuard: 160,
  springStiffness: 210,
  springDamping: 26,
  toastEnter: 160,
  toastExit: 160,
  toastScale: 0.92,
  previewEnter: 240,
  previewExit: 160,
  previewDismissDistance: 120,
  previewDismissVelocity: 0.55,
  pageSettle: 260,
  snapBack: 220,
  zoomEnter: 240,
  tapClose: 260
};

const ANDROID_MOTION: MotionTokens = {
  sheetEnter: 250,
  sheetExit: 200,
  dialogEnter: 200,
  dialogExit: 150,
  dialogScale: 0.94,
  dismissDistance: 120,
  dismissVelocity: 0.4,
  clickGuard: 140,
  // Android 的动画手感更紧，弹簧收敛更快
  springStiffness: 260,
  springDamping: 30,
  toastEnter: 140,
  toastExit: 120,
  toastScale: 0.94,
  previewEnter: 220,
  previewExit: 140,
  previewDismissDistance: 140,
  previewDismissVelocity: 0.45,
  pageSettle: 240,
  snapBack: 200,
  zoomEnter: 220,
  tapClose: 220
};

const IOS_METRICS: MetricTokens = {
  navigationBarHeight: 44,
  // 客户端是 49pt；这里沿用外壳既有的 50px，避免整体布局和视觉基线漂移
  tabBarHeight: 50,
  actionSheetCancelGap: 8,
  sheetRadius: 12,
  dialogRadius: 12
};

const ANDROID_METRICS: MetricTokens = {
  navigationBarHeight: 48,
  tabBarHeight: 50,
  actionSheetCancelGap: 0,
  sheetRadius: 12,
  dialogRadius: 4
};

/** 小程序 `systemInfo.platform` 的取值：ios / android / devtools / ohos… */
export function platformFamily(platform?: string): PlatformFamily {
  const value = (platform ?? '').toLowerCase();
  if (value.includes('android') || value.includes('ohos')) return 'android';
  // devtools / ios / mac 都按 iOS 度量走，和默认设备档位一致
  return 'ios';
}

let family: PlatformFamily = 'ios';

/** 由 Runtime 在启动时按设备档位设置一次 */
export function configurePlatform(platform?: string) {
  family = platformFamily(platform);
}

export function currentPlatform(): PlatformFamily {
  return family;
}

export function motionTokens(): MotionTokens {
  return family === 'android' ? ANDROID_MOTION : IOS_MOTION;
}

export function metricTokens(): MetricTokens {
  return family === 'android' ? ANDROID_METRICS : IOS_METRICS;
}

/** 测试用：临时切平台，返回恢复函数 */
export function usePlatform(platform?: string): () => void {
  const previous = family;
  configurePlatform(platform);
  return () => {
    family = previous;
  };
}
