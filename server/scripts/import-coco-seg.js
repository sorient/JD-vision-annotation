/**
 * 将 COCO 2017 实例分割导入本标注平台：
 * 标签组 + 项目(polygon) + 图片/标注(approved) + 数据集（可直接 YOLO-seg 训练）
 *
 * 需要：
 *   - annotations/instances_{val|train}2017.json
 *   - 对应图片目录 val2017/ 或 train2017/
 *
 * 用法（仓库根或容器 /app）：
 *   node server/scripts/import-coco-seg.js /path/to/coco2017 --split val
 *   node server/scripts/import-coco-seg.js /path/to/coco2017 --split val --limit 200
 *
 * Docker 示例见文末注释 / SOP。
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const sharp = require('sharp');
const { PrismaClient } = require('@prisma/client');
const {
  UPLOAD_ROOT,
  ensureDir,
  projectImageDir,
  datasetImageDir,
} = require('../lib/paths');

const prisma = new PrismaClient();

const CLASS_COLORS = [
  '#e6194b',
  '#3cb44b',
  '#ffe119',
  '#4363d8',
  '#f58231',
  '#911eb4',
  '#46f0f0',
  '#f032e6',
  '#bcf60c',
  '#fabebe',
  '#008080',
  '#e6beff',
  '#9a6324',
  '#fffac8',
  '#800000',
  '#aaffc3',
  '#808000',
  '#ffd8b1',
  '#000075',
  '#808080',
];

function usage(code = 1) {
  console.log(`用法:
  node server/scripts/import-coco-seg.js <COCO根目录> [选项]

目录需含:
  annotations/instances_val2017.json（或 instances_train2017.json）
  val2017/*.jpg（或 train2017/*.jpg）

选项:
  --split <val|train>   默认 val
  --limit <n>           最多导入 n 张（冒烟）
  --project-name <s>    默认 "COCO 2017 Seg (val)"
  --dataset-name <s>    默认同项目名
  --skip-dataset        只建项目/标注，不入数据集
  --min-points <n>      多边形最少点数（默认 3，即 6 个坐标）
`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = {
    root: null,
    split: 'val',
    limit: 0,
    projectName: null,
    datasetName: null,
    skipDataset: false,
    minPoints: 3,
  };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') usage(0);
    else if (a === '--split') args.split = String(argv[++i] || 'val').toLowerCase();
    else if (a === '--limit') args.limit = Number(argv[++i]) || 0;
    else if (a === '--project-name') args.projectName = argv[++i];
    else if (a === '--dataset-name') args.datasetName = argv[++i];
    else if (a === '--skip-dataset') args.skipDataset = true;
    else if (a === '--min-points') args.minPoints = Math.max(3, Number(argv[++i]) || 3);
    else if (a.startsWith('-')) {
      console.error('未知参数:', a);
      usage(1);
    } else pos.push(a);
  }
  args.root = pos[0] || null;
  if (!['val', 'train'].includes(args.split)) {
    console.error('--split 仅支持 val 或 train');
    usage(1);
  }
  if (!args.projectName) {
    args.projectName = `COCO 2017 Seg (${args.split})`;
  }
  if (!args.datasetName) args.datasetName = args.projectName;
  return args;
}

function resolveCocoRoot(input) {
  const abs = path.resolve(input);
  const candidates = [abs, path.join(abs, 'coco'), path.join(abs, 'coco2017')];
  for (const c of candidates) {
    const annVal = path.join(c, 'annotations', 'instances_val2017.json');
    const annTrain = path.join(c, 'annotations', 'instances_train2017.json');
    const imgVal = path.join(c, 'val2017');
    const imgTrain = path.join(c, 'train2017');
    if (
      (fs.existsSync(annVal) || fs.existsSync(annTrain)) &&
      (fs.existsSync(imgVal) || fs.existsSync(imgTrain))
    ) {
      return c;
    }
  }
  throw new Error(
    `找不到 COCO 结构（需 annotations/instances_*2017.json + val2017|train2017/）。已试: ${candidates.join(
      ', '
    )}`
  );
}

/** COCO segmentation → 平台 polygon points[]；跳过 RLE / crowd */
function cocoSegToPolygons(segmentation, minPoints) {
  if (!segmentation) return [];
  // RLE: { counts, size }
  if (!Array.isArray(segmentation)) return [];
  const out = [];
  for (const ring of segmentation) {
    if (!Array.isArray(ring) || ring.length < minPoints * 2) continue;
    // 偶数字段 x,y
    if (ring.length % 2 !== 0) continue;
    const points = ring.map((v) => Number(v));
    if (!points.every(Number.isFinite)) continue;
    out.push(points);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.root) usage(1);

  const cocoRoot = resolveCocoRoot(args.root);
  const annPath = path.join(cocoRoot, 'annotations', `instances_${args.split}2017.json`);
  const imgDir = path.join(cocoRoot, `${args.split}2017`);
  if (!fs.existsSync(annPath)) {
    throw new Error(`缺少标注文件: ${annPath}`);
  }
  if (!fs.existsSync(imgDir)) {
    throw new Error(`缺少图片目录: ${imgDir}`);
  }

  console.log(`读取 ${annPath} …`);
  const raw = JSON.parse(fs.readFileSync(annPath, 'utf8'));
  const categories = raw.categories || [];
  const images = raw.images || [];
  const annotations = raw.annotations || [];

  if (!categories.length) throw new Error('标注中无 categories');

  const existing = await prisma.project.findFirst({ where: { name: args.projectName } });
  if (existing) {
    throw new Error(
      `项目「${args.projectName}」已存在 (id=${existing.id})。请换 --project-name 或先在后台删除。`
    );
  }

  // 按 category id 排序，稳定类名顺序
  const catsSorted = [...categories].sort((a, b) => a.id - b.id);
  const group = await prisma.labelGroup.create({
    data: {
      name: `${args.projectName} 标签`,
      description: `从 COCO 2017 instances_${args.split}2017 导入的实例分割标签`,
      labels: {
        create: catsSorted.map((c, i) => ({
          name: c.name,
          color: CLASS_COLORS[i % CLASS_COLORS.length],
        })),
      },
    },
    include: { labels: true },
  });
  const labelByCocoId = {};
  for (const c of catsSorted) {
    const lab = group.labels.find((l) => l.name === c.name);
    if (lab) labelByCocoId[c.id] = lab;
  }

  const project = await prisma.project.create({
    data: {
      name: args.projectName,
      description: `COCO 2017 实例分割（${args.split}）导入`,
      tools: JSON.stringify(['polygon', 'bbox']),
      labelGroupId: group.id,
    },
  });
  ensureDir(projectImageDir(project.id));

  // image_id → anns
  const annsByImage = new Map();
  for (const ann of annotations) {
    if (ann.iscrowd) continue;
    const list = annsByImage.get(ann.image_id) || [];
    list.push(ann);
    annsByImage.set(ann.image_id, list);
  }

  let list = [...images];
  // 优先有标注的图
  list.sort((a, b) => {
    const na = (annsByImage.get(a.id) || []).length;
    const nb = (annsByImage.get(b.id) || []).length;
    return nb - na;
  });
  if (args.limit > 0) list = list.slice(0, args.limit);

  console.log(
    `COCO 根: ${cocoRoot}  split=${args.split}  计划 ${list.length} 张 → UPLOAD_ROOT=${UPLOAD_ROOT}`
  );

  let imported = 0;
  let polyCount = 0;
  let skipped = 0;
  let skippedNoFile = 0;

  for (const imgMeta of list) {
    const fileName = imgMeta.file_name;
    const src = path.join(imgDir, fileName);
    if (!fs.existsSync(src)) {
      skippedNoFile += 1;
      skipped += 1;
      continue;
    }

    let width = imgMeta.width || 0;
    let height = imgMeta.height || 0;
    try {
      const meta = await sharp(src).metadata();
      width = meta.width || width;
      height = meta.height || height;
    } catch {
      /* keep json size */
    }

    const ext = path.extname(fileName) || '.jpg';
    const filename = `${randomUUID()}${ext}`;
    const rel = path.posix.join('projects', String(project.id), 'images', filename);
    fs.copyFileSync(src, path.join(UPLOAD_ROOT, rel));

    const image = await prisma.image.create({
      data: {
        projectId: project.id,
        filename,
        originalName: fileName,
        path: rel,
        width,
        height,
        status: 'approved',
      },
    });

    const annRows = [];
    for (const ann of annsByImage.get(imgMeta.id) || []) {
      const label = labelByCocoId[ann.category_id];
      if (!label) continue;
      const polys = cocoSegToPolygons(ann.segmentation, args.minPoints);
      for (const points of polys) {
        annRows.push({
          imageId: image.id,
          labelId: label.id,
          type: 'polygon',
          geometry: JSON.stringify({ points }),
        });
      }
    }
    if (annRows.length) {
      await prisma.annotation.createMany({ data: annRows });
      polyCount += annRows.length;
    }
    imported += 1;
    if (imported % 100 === 0) {
      console.log(`  …已导入 ${imported}/${list.length}（多边形 ${polyCount}）`);
    }
  }

  let dataset = null;
  let datasetItems = 0;
  if (!args.skipDataset) {
    dataset = await prisma.dataset.create({
      data: {
        name: args.datasetName,
        description: `从项目「${args.projectName}」导入的 COCO 实例分割集`,
        labelGroupId: group.id,
      },
    });
    ensureDir(datasetImageDir(dataset.id));

    const dbImages = await prisma.image.findMany({
      where: { projectId: project.id, status: 'approved' },
      include: { annotations: true },
    });

    for (const img of dbImages) {
      const ext = path.extname(img.filename) || '.jpg';
      const newFilename = `${randomUUID()}${ext}`;
      const relImagePath = path.posix.join(
        'datasets',
        String(dataset.id),
        'images',
        newFilename
      );
      const absSrc = path.join(UPLOAD_ROOT, img.path);
      if (!fs.existsSync(absSrc)) continue;
      fs.copyFileSync(absSrc, path.join(UPLOAD_ROOT, relImagePath));

      const snapAnns = img.annotations.map((ann) => ({
        type: ann.type,
        labelId: ann.labelId,
        geometry: JSON.parse(ann.geometry),
        maskPath: null,
      }));

      await prisma.datasetItem.create({
        data: {
          datasetId: dataset.id,
          sourceImageId: img.id,
          sourceProjectId: project.id,
          imagePath: relImagePath,
          filename: newFilename,
          originalName: img.originalName,
          width: img.width,
          height: img.height,
          annotationsJson: JSON.stringify(snapAnns),
        },
      });
      datasetItems += 1;
    }
  }

  console.log('\n导入完成:');
  console.log(`  标签组  #${group.id}  ${group.name}（${group.labels.length} 类）`);
  console.log(`  项目    #${project.id}  ${project.name}`);
  console.log(
    `  图片    ${imported} 张（跳过 ${skipped}，其中缺文件 ${skippedNoFile}），多边形 ${polyCount}，均为 approved`
  );
  if (dataset) {
    console.log(`  数据集  #${dataset.id}  ${dataset.name}（${datasetItems} 条）`);
    console.log(
      '\n下一步: 「训练」→ 新建 YOLO 训练 → 任务类型选「实例分割」→ 选该数据集与 *-seg.pt → 开始训练'
    );
  }
}

main()
  .catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
