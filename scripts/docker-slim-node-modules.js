#!/usr/bin/env node
/**
 * 生产镜像瘦身：删 sourcemap、其它数据库 WASM、多余 sharp 平台包。
 * 必须保留 @prisma/client/runtime 中 library/binary + *mysql*（entrypoint 的 prisma generate 依赖）。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', 'node_modules');
if (!fs.existsSync(root)) {
  console.error('[slim] node_modules missing');
  process.exit(1);
}

let removed = 0;
let bytes = 0;

function rm(p) {
  if (!fs.existsSync(p)) return;
  const st = fs.lstatSync(p);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(p)) rm(path.join(p, name));
    try {
      fs.rmdirSync(p);
    } catch {
      /* ignore */
    }
    return;
  }
  bytes += st.size;
  fs.unlinkSync(p);
  removed += 1;
}

function walk(dir, fn) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, fn);
    else fn(p, name);
  }
}

walk(root, (p, name) => {
  if (name.endsWith('.map') || name === 'README.md' || name === 'CHANGELOG.md') rm(p);
});

const runtimeDir = path.join(root, '@prisma', 'client', 'runtime');
if (fs.existsSync(runtimeDir)) {
  for (const name of fs.readdirSync(runtimeDir)) {
    const keep =
      name === 'library.js' ||
      name === 'library.d.ts' ||
      name === 'binary.js' ||
      name === 'binary.d.ts' ||
      name.includes('mysql') ||
      // prisma generate / CLI 还会碰到这些入口
      name === 'client.js' ||
      name === 'client.d.ts' ||
      name === 'index-browser.js' ||
      name === 'index-browser.d.ts';
    const dropOtherDb =
      name.includes('postgresql') ||
      name.includes('sqlite') ||
      name.includes('sqlserver') ||
      name.includes('cockroachdb');
    if (dropOtherDb || !keep) {
      // 再放行：非其它库的 .mjs 若带 mysql 已在 keep；其余可删
      if (keep && !dropOtherDb) continue;
      rm(path.join(runtimeDir, name));
    }
  }
}

// 重复 query engine（.prisma/client 与 @prisma/engines 已有）
rm(path.join(root, 'prisma', 'libquery_engine-debian-openssl-3.0.x.so.node'));
rm(path.join(root, 'prisma', 'prisma-client'));

// 构建产物里的其它库 wasm（生成后会再写 mysql；其它库可删）
const prismaClientGen = path.join(root, '.prisma', 'client');
if (fs.existsSync(prismaClientGen)) {
  for (const name of fs.readdirSync(prismaClientGen)) {
    if (
      name.includes('edge') ||
      name.includes('browser') ||
      (name.includes('wasm') && !name.includes('mysql')) ||
      name.endsWith('.d.ts')
    ) {
      rm(path.join(prismaClientGen, name));
    }
  }
}

const imgDir = path.join(root, '@img');
if (fs.existsSync(imgDir)) {
  for (const name of fs.readdirSync(imgDir)) {
    if (name.startsWith('sharp-') && name !== 'sharp-linux-x64' && name !== 'sharp-libvips-linux-x64') {
      rm(path.join(imgDir, name));
    }
  }
}

console.log(`[slim] removed ${removed} files, ~${(bytes / 1024 / 1024).toFixed(1)} MiB`);
