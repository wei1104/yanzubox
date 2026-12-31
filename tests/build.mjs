import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 把待测的主进程纯逻辑模块打成 ESM 到 .test-build/，供 node --test 直接 import。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, '.test-build');
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const entries = [
  'src/main/playurl.ts',
  'src/main/bili.ts',
  'src/main/live.ts',
  'src/main/cms.ts',
  'src/main/config.ts',
  'src/main/subscriptions.ts',
  'src/main/search-merge.ts',
  'src/main/proxy-bridge.ts',
  'src/main/netdisk-login.ts',
].map((f) => path.join(root, f));

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outExtension: { '.js': '.mjs' },
  logLevel: 'warning',
};

await build({
  ...common,
  entryPoints: entries,
  outdir,
});
await build({
  ...common,
  entryPoints: [
    path.join(root, 'src/shared/player-format.ts'),
    path.join(root, 'src/shared/douban.ts'),
    path.join(root, 'src/shared/ad-rules.ts'),
  ],
  outdir,
  outbase: path.join(root, 'src/shared'),
});
console.log(`[tests] built ${entries.length} modules -> ${outdir}`);
