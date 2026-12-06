const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const sharp = require('sharp');
const { UPLOAD_ROOT } = require('./paths');

function parseGeometry(raw) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw || {};
  } catch {
    return {};
  }
}

function ensureDirFs(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function isBackgroundAnn(ann) {
  return ann?.type === 'background';
}

function hasInstanceAnns(annotations, kinds) {
  return (annotations || []).some((a) => kinds.includes(a.type) && a.labelId != null);
}

/**
 * 从画笔 PNG（透明底）提取外轮廓，返回归一化前的像素点数组 [x1,y1,...]。
 * 失败返回 null。
 */
async function brushMaskToPolygonPoints(maskAbs) {
  try {
    const { data, info } = await sharp(maskAbs)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const w = info.width;
    const h = info.height;
    const channels = info.channels || 4;
    const alphaAt = (x, y) => data[(y * w + x) * channels + (channels - 1)];
    const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && alphaAt(x, y) > 12;

    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    let start = null;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!solid(x, y)) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (!start) start = { x, y };
      }
    }
    if (!start || maxX < minX) return null;

    // Moore 邻域轮廓追踪；失败则退回包围盒四边形
    const dirs = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1],
    ];
    const pts = [];
    let x = start.x;
    let y = start.y;
    let dir = 0;
    const limit = w * h * 2;
    for (let step = 0; step < limit; step++) {
      pts.push(x, y);
      let found = false;
      for (let i = 0; i < 8; i++) {
        const nd = (dir + 6 + i) % 8; // 逆时针优先
        const nx = x + dirs[nd][0];
        const ny = y + dirs[nd][1];
        if (solid(nx, ny)) {
          x = nx;
          y = ny;
          dir = nd;
          found = true;
          break;
        }
      }
      if (!found) break;
      if (x === start.x && y === start.y && pts.length >= 8) break;
    }

    if (pts.length >= 6) {
      // 降采样，最多约 120 点
      const n = pts.length / 2;
      const stride = Math.max(1, Math.floor(n / 120));
      const out = [];
      for (let i = 0; i < n; i += stride) {
        out.push(pts[i * 2], pts[i * 2 + 1]);
      }
      if (out.length >= 6) return out;
    }

    // 包围盒
    return [minX, minY, maxX, minY, maxX, maxY, minX, maxY];
  } catch {
    return null;
  }
}

function shuffleWithSeed(list, seed) {
  const shuffled = [...list];
  let s = Number(seed) || 42;
  for (let i = shuffled.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function splitTrainVal(prepared, valRatio, seed) {
  const ratio = Math.max(0, Math.min(0.5, Number(valRatio) || 0));
  const shuffled = shuffleWithSeed(prepared, seed);
  let valList = [];
  let trainList = shuffled;
  if (ratio > 0 && shuffled.length >= 2) {
    let valN = Math.round(shuffled.length * ratio);
    valN = Math.max(1, Math.min(shuffled.length - 1, valN));
    valList = shuffled.slice(0, valN);
    trainList = shuffled.slice(valN);
  } else {
    valList = shuffled;
    trainList = shuffled;
  }
  return { shuffled, trainList, valList, ratio, useSplitDirs: ratio > 0 && prepared.length >= 2 };
}

function writeDetectSegSplits(outDir, { trainList, valList, shuffled, useSplitDirs }) {
  function writeSplit(splitName, list, { sharedFlat }) {
    if (sharedFlat) {
      const imagesDir = path.join(outDir, 'images');
      const labelsDir = path.join(outDir, 'labels');
      ensureDirFs(imagesDir);
      ensureDirFs(labelsDir);
      for (const item of list) {
        fs.copyFileSync(item.abs, path.join(imagesDir, item.filename));
        const stem = path.parse(item.filename).name;
        fs.writeFileSync(
          path.join(labelsDir, `${stem}.txt`),
          item.lines.join('\n') + (item.lines.length ? '\n' : '')
        );
      }
      return;
    }
    const imagesDir = path.join(outDir, 'images', splitName);
    const labelsDir = path.join(outDir, 'labels', splitName);
    ensureDirFs(imagesDir);
    ensureDirFs(labelsDir);
    for (const item of list) {
      fs.copyFileSync(item.abs, path.join(imagesDir, item.filename));
      const stem = path.parse(item.filename).name;
      fs.writeFileSync(
        path.join(labelsDir, `${stem}.txt`),
        item.lines.join('\n') + (item.lines.length ? '\n' : '')
      );
    }
  }

  if (useSplitDirs) {
    writeSplit('train', trainList, { sharedFlat: false });
    writeSplit('val', valList, { sharedFlat: false });
  } else {
    writeSplit('all', shuffled, { sharedFlat: true });
  }

  const trainPath = useSplitDirs ? 'images/train' : 'images';
  const valPath = useSplitDirs ? 'images/val' : 'images';
  return { trainPath, valPath };
}

function writeDataYaml(outDir, { trainPath, valPath, names }) {
  const yamlLines = [
    `path: .`,
    `train: ${trainPath}`,
    `val: ${valPath}`,
    `nc: ${names.length || 1}`,
    'names:',
  ];
  if (names.length) names.forEach((n, i) => yamlLines.push(`  ${i}: ${n}`));
  else yamlLines.push('  0: object');
  fs.writeFileSync(path.join(outDir, 'data.yaml'), yamlLines.join('\n') + '\n');
}

/**
 * @param {object} opts
 * @param {Array<{id:number,name:string}>} opts.labels
 * @param {Array<{id:number,filename:string,originalName:string,width:number,height:number,path:string,status?:string,annotations:Array}>} opts.images
 * @param {string} opts.format coco|yolo|classification
 * @param {string} opts.title
 * @param {import('express').Response} opts.res
 * @param {string} opts.downloadBase filename stem
 */
async function streamExport({ labels, images, format, title, res, downloadBase }) {
  const fmt = String(format || 'coco').toLowerCase();

  if (fmt === 'classification') {
    const rows = images.map((img) => {
      const cls = (img.annotations || []).find((a) => a.type === 'classification');
      const label = cls ? labels.find((l) => l.id === cls.labelId) : null;
      return {
        image: img.originalName,
        filename: img.filename,
        label: label?.name || '',
        status: img.status || 'approved',
      };
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadBase}-cls.json"`);
    return res.send(JSON.stringify(rows, null, 2));
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${downloadBase}-${fmt}.zip"`);
  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err) => {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  });
  archive.pipe(res);

  if (fmt === 'yolo') {
    const names = labels.map((l) => l.name);
    archive.append(names.join('\n') + '\n', { name: 'classes.txt' });
    const labelIndex = Object.fromEntries(labels.map((l, i) => [l.id, i]));
    for (const img of images) {
      const abs = path.join(UPLOAD_ROOT, img.path);
      if (fs.existsSync(abs)) {
        archive.file(abs, { name: `images/${img.filename}` });
      }
      const w = img.width || 1;
      const h = img.height || 1;
      const lines = [];
      for (const ann of img.annotations || []) {
        if (ann.type !== 'bbox' || ann.labelId == null) continue;
        const g = parseGeometry(ann.geometry);
        const cx = (g.x + g.w / 2) / w;
        const cy = (g.y + g.h / 2) / h;
        const nw = g.w / w;
        const nh = g.h / h;
        lines.push(
          `${labelIndex[ann.labelId]} ${cx.toFixed(6)} ${cy.toFixed(6)} ${nw.toFixed(6)} ${nh.toFixed(6)}`
        );
      }
      const stem = path.parse(img.filename).name;
      archive.append(lines.join('\n') + (lines.length ? '\n' : ''), { name: `labels/${stem}.txt` });
    }
  } else {
    const categories = labels.map((l) => ({
      id: l.id,
      name: l.name,
      supercategory: 'object',
    }));
    const cocoImages = [];
    const cocoAnns = [];
    let annId = 1;
    for (const img of images) {
      cocoImages.push({
        id: img.id,
        file_name: img.filename,
        width: img.width,
        height: img.height,
      });
      const abs = path.join(UPLOAD_ROOT, img.path);
      if (fs.existsSync(abs)) {
        archive.file(abs, { name: `images/${img.filename}` });
      }
      for (const ann of img.annotations || []) {
        if (ann.type === 'classification' || ann.type === 'background') continue;
        const g = parseGeometry(ann.geometry);
        let bbox = null;
        let segmentation = [];
        let area = 0;
        if (ann.type === 'bbox') {
          bbox = [g.x, g.y, g.w, g.h];
          area = (g.w || 0) * (g.h || 0);
          segmentation = [[g.x, g.y, g.x + g.w, g.y, g.x + g.w, g.y + g.h, g.x, g.y + g.h]];
        } else if (ann.type === 'polygon') {
          const pts = g.points || [];
          segmentation = [pts];
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (let i = 0; i < pts.length; i += 2) {
            minX = Math.min(minX, pts[i]);
            maxX = Math.max(maxX, pts[i]);
            minY = Math.min(minY, pts[i + 1]);
            maxY = Math.max(maxY, pts[i + 1]);
          }
          bbox = [minX, minY, maxX - minX, maxY - minY];
          area = Math.max(0, (maxX - minX) * (maxY - minY));
        } else if (ann.type === 'brush' && ann.maskPath) {
          const maskAbs = path.join(UPLOAD_ROOT, ann.maskPath);
          if (fs.existsSync(maskAbs)) {
            archive.file(maskAbs, { name: `masks/${path.basename(ann.maskPath)}` });
          }
          bbox = [0, 0, img.width, img.height];
          area = img.width * img.height;
          segmentation = {
            counts: ann.maskPath,
            size: [img.height, img.width],
          };
        } else {
          continue;
        }
        cocoAnns.push({
          id: annId++,
          image_id: img.id,
          category_id: ann.labelId,
          bbox,
          area,
          segmentation,
          iscrowd: 0,
          attributes: { type: ann.type, mask_path: ann.maskPath || null },
        });
      }
    }
    const coco = {
      info: { description: title || 'export', version: '1.0' },
      licenses: [],
      categories,
      images: cocoImages,
      annotations: cocoAnns,
    };
    archive.append(JSON.stringify(coco, null, 2), { name: 'annotations/instances.json' });
  }

  await archive.finalize();
}

/**
 * YOLO 检测导出。无 bbox 的图仍写出空 labels（负样本）。
 * @returns {{ outDir, imageCount, boxCount, negCount, trainCount, valCount }}
 */
function writeYoloDatasetToDir({ labels, images, outDir, valRatio = 0.2, seed = 42 }) {
  ensureDirFs(outDir);

  const names = (labels || []).map((l) => l.name);
  fs.writeFileSync(path.join(outDir, 'classes.txt'), names.join('\n') + (names.length ? '\n' : ''));
  const labelIndex = Object.fromEntries((labels || []).map((l, i) => [l.id, i]));

  const prepared = [];
  let boxCount = 0;
  let negCount = 0;
  for (const img of images || []) {
    const abs = path.join(UPLOAD_ROOT, img.path);
    if (!fs.existsSync(abs)) continue;
    const w = img.width || 1;
    const h = img.height || 1;
    const lines = [];
    for (const ann of img.annotations || []) {
      if (isBackgroundAnn(ann)) continue;
      if (ann.type !== 'bbox' || ann.labelId == null) continue;
      const g = parseGeometry(ann.geometry);
      const cx = (g.x + g.w / 2) / w;
      const cy = (g.y + g.h / 2) / h;
      const nw = g.w / w;
      const nh = g.h / h;
      const idx = labelIndex[ann.labelId];
      if (idx == null) continue;
      lines.push(
        `${idx} ${cx.toFixed(6)} ${cy.toFixed(6)} ${nw.toFixed(6)} ${nh.toFixed(6)}`
      );
      boxCount += 1;
    }
    if (!lines.length) negCount += 1;
    prepared.push({ abs, filename: img.filename, lines });
  }

  const { shuffled, trainList, valList, useSplitDirs } = splitTrainVal(prepared, valRatio, seed);
  const { trainPath, valPath } = writeDetectSegSplits(outDir, {
    trainList,
    valList,
    shuffled,
    useSplitDirs,
  });
  writeDataYaml(outDir, { trainPath, valPath, names });

  return {
    outDir,
    imageCount: prepared.length,
    boxCount,
    negCount,
    trainCount: trainList.length,
    valCount: valList.length,
  };
}

/**
 * YOLO 实例分割导出。polygon 直转；brush 提轮廓；无实例写空 labels。
 */
async function writeYoloSegDatasetToDir({ labels, images, outDir, valRatio = 0.2, seed = 42 }) {
  ensureDirFs(outDir);

  const names = (labels || []).map((l) => l.name);
  fs.writeFileSync(path.join(outDir, 'classes.txt'), names.join('\n') + (names.length ? '\n' : ''));
  const labelIndex = Object.fromEntries((labels || []).map((l, i) => [l.id, i]));

  const prepared = [];
  let segCount = 0;
  let negCount = 0;

  for (const img of images || []) {
    const abs = path.join(UPLOAD_ROOT, img.path);
    if (!fs.existsSync(abs)) continue;
    const w = img.width || 1;
    const h = img.height || 1;
    const lines = [];

    for (const ann of img.annotations || []) {
      if (isBackgroundAnn(ann) || ann.labelId == null) continue;
      const idx = labelIndex[ann.labelId];
      if (idx == null) continue;

      let pts = null;
      if (ann.type === 'polygon') {
        const g = parseGeometry(ann.geometry);
        pts = g.points || null;
      } else if (ann.type === 'brush' && ann.maskPath) {
        const maskAbs = path.join(UPLOAD_ROOT, ann.maskPath);
        if (fs.existsSync(maskAbs)) {
          pts = await brushMaskToPolygonPoints(maskAbs);
        }
      }
      if (!pts || pts.length < 6) continue;

      const norm = [];
      for (let i = 0; i < pts.length; i += 2) {
        norm.push((pts[i] / w).toFixed(6), (pts[i + 1] / h).toFixed(6));
      }
      lines.push(`${idx} ${norm.join(' ')}`);
      segCount += 1;
    }

    if (!lines.length) negCount += 1;
    prepared.push({ abs, filename: img.filename, lines });
  }

  const { shuffled, trainList, valList, useSplitDirs } = splitTrainVal(prepared, valRatio, seed);
  const { trainPath, valPath } = writeDetectSegSplits(outDir, {
    trainList,
    valList,
    shuffled,
    useSplitDirs,
  });
  writeDataYaml(outDir, { trainPath, valPath, names });

  return {
    outDir,
    imageCount: prepared.length,
    segCount,
    negCount,
    trainCount: trainList.length,
    valCount: valList.length,
  };
}

/**
 * YOLO 分类：train|val/<className>/file
 */
function writeYoloClsDatasetToDir({ labels, images, outDir, valRatio = 0.2, seed = 42 }) {
  ensureDirFs(outDir);
  const nameById = Object.fromEntries((labels || []).map((l) => [l.id, l.name]));

  const prepared = [];
  for (const img of images || []) {
    const abs = path.join(UPLOAD_ROOT, img.path);
    if (!fs.existsSync(abs)) continue;
    const cls = (img.annotations || []).find((a) => a.type === 'classification' && a.labelId != null);
    if (!cls) continue;
    const className = nameById[cls.labelId];
    if (!className) continue;
    // 目录名安全化
    const safe = String(className).replace(/[\\/:*?"<>|]/g, '_').trim() || `class_${cls.labelId}`;
    prepared.push({ abs, filename: img.filename, className: safe });
  }

  const { trainList, valList, useSplitDirs } = splitTrainVal(prepared, valRatio, seed);

  function writeClsSplit(splitName, list) {
    for (const item of list) {
      const dir = path.join(outDir, splitName, item.className);
      ensureDirFs(dir);
      fs.copyFileSync(item.abs, path.join(dir, item.filename));
    }
  }

  if (useSplitDirs) {
    writeClsSplit('train', trainList);
    writeClsSplit('val', valList);
  } else {
    // Ultralytics classify 仍要 train/val；无划分时两边拷同一批
    writeClsSplit('train', prepared);
    writeClsSplit('val', prepared);
  }

  return {
    outDir,
    imageCount: prepared.length,
    clsCount: prepared.length,
    trainCount: useSplitDirs ? trainList.length : prepared.length,
    valCount: useSplitDirs ? valList.length : prepared.length,
  };
}

module.exports = {
  parseGeometry,
  streamExport,
  writeYoloDatasetToDir,
  writeYoloSegDatasetToDir,
  writeYoloClsDatasetToDir,
  brushMaskToPolygonPoints,
  hasInstanceAnns,
};
