import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createDevProxy, PROXY_BOOT_PRELUDE } from './proxy';

const require = createRequire(import.meta.url);

function resolveCompilerBin(): string {
  return require.resolve('@fuck-miniprogram/internal-build');
}

function option(args: string[], name: string, fallback?: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return fallback;
  return args[idx + 1] ?? fallback;
}

function printHelp() {
  console.log(`
fuck-miniprogram (fmp) — dev server for Mini Program source projects on the Web

Usage:
  fmp dev <project-dir> [--port 3000] [--out .tmp/web] [--platform <file>]

  --platform <file>  appends a browser script to boot.js — it runs after the
                     runtime starts and before the app launches, e.g. to install
                     globalThis.__FMP_PLATFORM__ mocks and CacheManager routes
                     without touching the project.

Examples:
  fmp dev ./examples/starter
  fmp dev ./examples/starter --platform ./dev/mock-platform.js
`);
}

/** dev server 每次都先把项目编译进 outDir，再静态服务 + 监听重建 */
function compileProject(projectDir: string, outDir: string): boolean {
  const started = Date.now();
  const compilerBin = resolveCompilerBin();
  const result = spawnSync(process.execPath, [compilerBin, projectDir, outDir], {
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout || 'Build failed');
    return false;
  }
  const summary = (result.stdout || '').trim();
  console.log(`[fmp] ${summary || 'compiled'} (${Date.now() - started}ms)`);
  return true;
}

function findFreePort(start: number): Promise<number> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(findFreePort(start + 1)));
    server.once('listening', () => server.close(() => resolve(start)));
    server.listen(start, '127.0.0.1');
  });
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.zip': 'application/zip',
  '.br': 'application/brotli',
  '.bin': 'application/octet-stream',
  '.mov': 'video/quicktime',
  '.wasm': 'application/wasm'
};

const RELOAD_SCRIPT = `<script>new EventSource('/__fmp_reload').onmessage = () => location.reload();</script>`;

async function runDev(projectDir: string, outDir: string, requestedPort: number, platformFile: string | null) {
  if (!compileProject(projectDir, outDir)) process.exit(1);

  const resolvedOut = path.resolve(outDir);
  const clients = new Set<http.ServerResponse>();
  // cookie jar 落盘在 tmpdir（不能放进被静态服务的 outDir），按项目目录派生文件名
  const persistFile = path.join(
    os.tmpdir(),
    'fmp-dev-cookies',
    `${crypto.createHash('sha1').update(path.resolve(projectDir)).digest('hex').slice(0, 12)}.json`
  );
  const proxy = createDevProxy({ persistFile });
  const server = http.createServer((req, res) => {
    if (proxy.handle(req, res)) return;
    let url: string;
    try {
      url = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Bad Request');
      return;
    }
    if (url === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    if (url === '/__fmp_reload') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const rel = url === '/' ? 'index.html' : url.replace(/^\/+/, '');
    const file = path.resolve(resolvedOut, rel);
    if (
      (file !== resolvedOut && !file.startsWith(resolvedOut + path.sep)) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    ) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not Found');
      return;
    }
    const ext = path.extname(file);
    if (ext === '.html') {
      const html = fs.readFileSync(file, 'utf8').replace('</body>', `${RELOAD_SCRIPT}</body>`);
      res.writeHead(200, { 'content-type': MIME['.html'] }).end(html);
      return;
    }
    if (path.basename(file) === 'boot.js') {
      let platform = '';
      if (platformFile) {
        try {
          platform = `${fs.readFileSync(platformFile, 'utf8')}\n`;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(`[fmp] failed to read --platform file: ${message}`);
          return;
        }
      }
      res.writeHead(200, { 'content-type': MIME['.js'] }).end(PROXY_BOOT_PRELUDE + fs.readFileSync(file, 'utf8') + platform);
      return;
    }
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });

  server.on('upgrade', (req, socket, head) => {
    if (!proxy.handleUpgrade(req, socket, head)) socket.destroy();
  });

  const port = await findFreePort(requestedPort);
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', () => resolve()));

  console.log(`\n  fuck-miniprogram dev server`);
  console.log(`  URL      http://localhost:${port}`);
  console.log(`  Project  ${projectDir}`);
  console.log(`  Output   ${outDir}`);
  if (platformFile) console.log(`  Platform ${platformFile}`);
  console.log('');

  let timer: NodeJS.Timeout | null = null;
  let building = false;
  const watcher = fs.watch(projectDir, { recursive: true }, (_event, filename) => {
    if (!filename || filename.split(/[\\/]/).some(seg => seg === 'node_modules' || seg.startsWith('.'))) return;
    if (building) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      building = true;
      try {
        if (compileProject(projectDir, outDir)) {
          for (const client of clients) client.write('data: reload\n\n');
        }
      } finally {
        building = false;
      }
    }, 120);
  });

  const platformWatcher = platformFile
    ? fs.watch(path.dirname(platformFile), (_event, filename) => {
        if (!filename || path.basename(filename.toString()) !== path.basename(platformFile)) return;
        for (const client of clients) client.write('data: reload\n\n');
      })
    : null;

  const shutdown = () => {
    if (timer) clearTimeout(timer);
    watcher.close();
    platformWatcher?.close();
    proxy.flush();
    for (const client of clients) client.end();
    clients.clear();
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    printHelp();
    process.exit(0);
  }
  const positional = args.slice(1).filter((arg, idx, list) => {
    if (arg.startsWith('-')) return false;
    const prev = list[idx - 1];
    return prev !== '--port' && prev !== '--out' && prev !== '-o' && prev !== '--platform';
  });
  const projectDir = path.resolve(process.cwd(), positional[0] ?? '.');
  if (!fs.existsSync(projectDir)) {
    console.error(`[fmp] Project directory not found: ${projectDir}`);
    process.exit(1);
  }

  if (cmd === 'dev') {
    const outDir = path.resolve(process.cwd(), option(args, '--out') ?? option(args, '-o') ?? '.tmp/web');
    const port = Number(option(args, '--port', '3000'));
    const platformArg = option(args, '--platform');
    if (args.includes('--platform') && !platformArg) {
      console.error('[fmp] --platform requires a file path');
      process.exit(1);
    }
    const platformFile = platformArg ? path.resolve(process.cwd(), platformArg) : null;
    if (platformFile && (!fs.existsSync(platformFile) || !fs.statSync(platformFile).isFile())) {
      console.error(`[fmp] --platform file not found: ${platformFile}`);
      process.exit(1);
    }
    await runDev(projectDir, outDir, Number.isFinite(port) ? port : 3000, platformFile);
    return;
  }

  console.error(`[fmp] Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
