/**
 * 分包脚本 / 样式的按需加载
 *
 * 构建期把每个分包的模板、业务模块打成 `<root>/__fmp_package__.js`，样式打成
 * `<root>/__fmp_package__.css`。这里用 `<script>` / `<link>` 加载（不用 fetch），
 * 这样直接以 file:// 打开产物也能工作。
 *
 * 已加载的地址在模块级缓存：restartMiniProgram 重建运行时后不会重复执行分包脚本。
 */

export interface PackageBundle {
  script?: string;
  style?: string;
}

const loaded = new Map<string, Promise<void>>();
const done = new Set<string>();

function insertStyle(link: HTMLLinkElement) {
  // 和主包 app.css 保持同一层叠位置：排在运行时注入的内置样式之前
  const anchor = document.head.querySelector('style[data-fmp]');
  if (anchor) document.head.insertBefore(link, anchor);
  else document.head.appendChild(link);
}

function load(url: string, create: () => HTMLScriptElement | HTMLLinkElement): Promise<void> {
  const existing = loaded.get(url);
  if (existing) return existing;
  const pending = new Promise<void>((resolve, reject) => {
    const element = create();
    element.onload = () => {
      done.add(url);
      resolve();
    };
    element.onerror = () => {
      element.remove();
      // 失败不缓存：下次进入分包可以重试
      loaded.delete(url);
      reject(new Error(`loadSubpackage: 加载失败 ${url}`));
    };
    if (element instanceof HTMLLinkElement) insertStyle(element);
    else document.head.appendChild(element);
  });
  loaded.set(url, pending);
  return pending;
}

export function loadPackageBundle(bundle: PackageBundle): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (bundle.style) {
    const url = bundle.style;
    tasks.push(
      load(url, () => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        link.setAttribute('data-fmp-package', '');
        return link;
      })
    );
  }
  if (bundle.script) {
    const url = bundle.script;
    tasks.push(
      load(url, () => {
        const script = document.createElement('script');
        script.src = url;
        // 动态插入的脚本默认 async；同一分包只有一个脚本，不需要保序
        script.setAttribute('data-fmp-package', '');
        return script;
      })
    );
  }
  return Promise.all(tasks).then(() => undefined);
}

/** 分包脚本与样式都已执行完（不含仍在加载中的） */
export function isBundleLoaded(bundle: PackageBundle): boolean {
  return [bundle.script, bundle.style].every(url => !url || done.has(url));
}
