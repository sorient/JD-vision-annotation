const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const { UPLOAD_ROOT } = require('./paths');

function parseGeometry(raw) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw || {};
  } catch {
    return {};
  }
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
        if (ann.type === 'classification') continue;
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
 * 将 YOLO 检测导出写到本地目录（供训练下发），含 classes.txt / images/{train,val} / labels/{train,val} / data.yaml
 * @param {object} opts
 * @param {number} [opts.valRatio=0.2] 验证集比例 0~0.5；0 表示 train/val 共用全集（旧行为）
 * @param {number} [opts.seed=42] 划分随机种子
 * @returns {{ outDir: string, imageCount: number, boxCount: number, trainCount: number, valCount: number }}
 */
function writeYoloDatasetToDir({ labels, images, outDir, valRatio = 0.2, seed = 42 }) {
  ensureDirFs(outDir);

  const names = (labels || []).map((l) => l.name);
  fs.writeFileSync(path.join(outDir, 'classes.txt'), names.join('\n') + (names.length ? '\n' : ''));
  const labelIndex = Object.fromEntries((labels || []).map((l, i) => [l.id, i]));

  const prepared = [];
  let boxCount = 0;
  for (const img of images || []) {
    const abs = path.join(UPLOAD_ROOT, img.path);
    if (!fs.existsSync(abs)) continue;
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
      const idx = labelIndex[ann.labelId];
      if (idx == null) continue;
      lines.push(
        `${idx} ${cx.toFixed(6)} ${cy.toFixed(6)} ${nw.toFixed(6)} ${nh.toFixed(6)}`
      );
      boxCount += 1;
    }
    prepared.push({ abs, filename: img.filename, lines });
  }

  const ratio = Math.max(0, Math.min(0.5, Number(valRatio) || 0));
  const shuffled = [...prepared];
  // 简单可复现乱序
  let s = Number(seed) || 42;
  for (let i = shuffled.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  let valList = [];
  let trainList = shuffled;
  if (ratio > 0 && shuffled.length >= 2) {
    let valN = Math.round(shuffled.length * ratio);
    valN = Math.max(1, Math.min(shuffled.length - 1, valN));
    valList = shuffled.slice(0, valN);
    trainList = shuffled.slice(valN);
  } else {
    // 无划分或样本过少：train/val 指向同一批
    valList = shuffled;
    trainList = shuffled;
  }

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

  const useSplitDirs = ratio > 0 && prepared.length >= 2;
  if (useSplitDirs) {
    writeSplit('train', trainList, { sharedFlat: false });
    writeSplit('val', valList, { sharedFlat: false });
  } else {
    writeSplit('all', shuffled, { sharedFlat: true });
  }

  const trainPath = useSplitDirs ? 'images/train' : 'images';
  const valPath = useSplitDirs ? 'images/val' : 'images';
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

  return {
    outDir,
    imageCount: prepared.length,
    boxCount,
    trainCount: trainList.length,
    valCount: valList.length,
  };
}

function ensureDirFs(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

module.exports = { parseGeometry, streamExport, writeYoloDatasetToDir };
