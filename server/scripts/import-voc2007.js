/**
 * 将 PASCAL VOC 2007（目标检测）导入本标注平台：
 * 标签组 + 项目(bbox) + 图片/标注(approved) + 数据集（可直接训练）
 *
 * 用法（在仓库根目录）：
 *   node server/scripts/import-voc2007.js /path/to/VOCdevkit/VOC2007
 *   node server/scripts/import-voc2007.js /path/to/VOCdevkit --limit 200
 *
 * 环境：读取仓库根 .env 的 DATABASE_URL / UPLOAD_ROOT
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

/** VOC 20 类（检测） */
const VOC_CLASSES = [
  'aeroplane',
  'bicycle',
  'bird',
  'boat',
  'bottle',
  'bus',
  'car',
  'cat',
  'chair',
  'cow',
  'diningtable',
  'dog',
  'horse',
  'motorbike',
  'person',
  'pottedplant',
  'sheep',
  'sofa',
  'train',
  'tvmonitor',
];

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
  node server/scripts/import-voc2007.js <VOC2007目录或VOCdevkit目录> [选项]

选项:
  --split <name>     ImageSets/Main 列表名，默认 trainval（可选 train / val / test）
  --limit <n>        最多导入 n 张（冒烟测试）
  --include-difficult  包含 difficult=1 的目标（默认跳过）
  --project-name <s> 项目名，默认 "PASCAL VOC 2007"
  --dataset-name <s> 数据集名，默认同项目名
  --skip-dataset     只建项目/标注，不入数据集
`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = {
    root: null,
    split: 'trainval',
    limit: 0,
    includeDifficult: false,
    projectName: 'PASCAL VOC 2007',
    datasetName: null,
    skipDataset: false,
  };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') usage(0);
    else if (a === '--split') args.split = argv[++i];
    else if (a === '--limit') args.limit = Number(argv[++i]) || 0;
    else if (a === '--include-difficult') args.includeDifficult = true;
    else if (a === '--project-name') args.projectName = argv[++i];
    else if (a === '--dataset-name') args.datasetName = argv[++i];
    else if (a === '--skip-dataset') args.skipDataset = true;
    else if (a.startsWith('-')) {
      console.error('未知参数:', a);
      usage(1);
    } else pos.push(a);
  }
  args.root = pos[0] || null;
  if (!args.datasetName) args.datasetName = args.projectName;
  return args;
}

function resolveVoc2007(input) {
  const abs = path.resolve(input);
  const candidates = [
    abs,
    path.join(abs, 'VOC2007'),
    path.join(abs, 'VOCdevkit', 'VOC2007'),
  ];
  for (const c of candidates) {
    if (
      fs.existsSync(path.join(c, 'JPEGImages')) &&
      fs.existsSync(path.join(c, 'Annotations')) &&
      fs.existsSync(path.join(c, 'ImageSets', 'Main'))
    ) {
      return c;
    }
  }
  throw new Error(
    `找不到 VOC2007 结构（需 JPEGImages / Annotations / ImageSets/Main）。已试: ${candidates.join(', ')}`
  );
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}>\\s*([^<]*)\\s*</${name}>`, 'i'));
  return m ? m[1].trim() : '';
}

function parseVocXml(xml, includeDifficult) {
  const width = Number(tag(xml, 'width')) || 0;
  const height = Number(tag(xml, 'height')) || 0;
  const objects = [];
  const re = /<object>([\s\S]*?)<\/object>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const name = tag(block, 'name');
    const difficult = tag(block, 'difficult') === '1';
    if (!name) continue;
    if (difficult && !includeDifficult) continue;
    const xmin = Number(tag(block, 'xmin'));
    const ymin = Number(tag(block, 'ymin'));
    const xmax = Number(tag(block, 'xmax'));
    const ymax = Number(tag(block, 'ymax'));
    if (![xmin, ymin, xmax, ymax].every(Number.isFinite)) continue;
    const x = Math.min(xmin, xmax);
    const y = Math.min(ymin, ymax);
    const w = Math.abs(xmax - xmin);
    const h = Math.abs(ymax - ymin);
    if (w <= 0 || h <= 0) continue;
    objects.push({ name, geometry: { x, y, w, h } });
  }
  return { width, height, objects };
}

function readSplitIds(vocRoot, split) {
  const listPath = path.join(vocRoot, 'ImageSets', 'Main', `${split}.txt`);
  if (!fs.existsSync(listPath)) {
    throw new Error(`缺少列表文件: ${listPath}`);
  }
  return fs
    .readFileSync(listPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/)[0])
    .filter(Boolean);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.root) usage(1);

  const vocRoot = resolveVoc2007(args.root);
  let ids = readSplitIds(vocRoot, args.split);
  if (args.limit > 0) ids = ids.slice(0, args.limit);

  console.log(`VOC 根目录: ${vocRoot}`);
  console.log(`split=${args.split} 共 ${ids.length} 张 → UPLOAD_ROOT=${UPLOAD_ROOT}`);

  const existing = await prisma.project.findFirst({ where: { name: args.projectName } });
  if (existing) {
    throw new Error(
      `项目「${args.projectName}」已存在 (id=${existing.id})。请换 --project-name 或先在后台删除。`
    );
  }

  const group = await prisma.labelGroup.create({
    data: {
      name: `${args.projectName} 标签`,
      description: '从 PASCAL VOC 2007 导入的 20 类检测标签',
      labels: {
        create: VOC_CLASSES.map((name, i) => ({
          name,
          color: CLASS_COLORS[i % CLASS_COLORS.length],
        })),
      },
    },
    include: { labels: true },
  });
  const labelByName = Object.fromEntries(group.labels.map((l) => [l.name, l]));

  const project = await prisma.project.create({
    data: {
      name: args.projectName,
      description: `PASCAL VOC 2007 目标检测（${args.split}）导入`,
      tools: JSON.stringify(['bbox']),
      labelGroupId: group.id,
    },
  });

  ensureDir(projectImageDir(project.id));

  let imported = 0;
  let boxCount = 0;
  let skipped = 0;

  for (const id of ids) {
    const jpg = path.join(vocRoot, 'JPEGImages', `${id}.jpg`);
    const xmlPath = path.join(vocRoot, 'Annotations', `${id}.xml`);
    if (!fs.existsSync(jpg) || !fs.existsSync(xmlPath)) {
      skipped += 1;
      continue;
    }

    const xml = fs.readFileSync(xmlPath, 'utf8');
    const parsed = parseVocXml(xml, args.includeDifficult);

    let width = parsed.width;
    let height = parsed.height;
    try {
      const meta = await sharp(jpg).metadata();
      width = meta.width || width;
      height = meta.height || height;
    } catch {
      /* keep xml size */
    }

    const filename = `${randomUUID()}.jpg`;
    const rel = path.posix.join('projects', String(project.id), 'images', filename);
    fs.copyFileSync(jpg, path.join(UPLOAD_ROOT, rel));

    const image = await prisma.image.create({
      data: {
        projectId: project.id,
        filename,
        originalName: `${id}.jpg`,
        path: rel,
        width,
        height,
        status: 'approved',
      },
    });

    const annRows = [];
    for (const obj of parsed.objects) {
      const label = labelByName[obj.name];
      if (!label) continue;
      annRows.push({
        imageId: image.id,
        labelId: label.id,
        type: 'bbox',
        geometry: JSON.stringify(obj.geometry),
      });
    }
    if (annRows.length) {
      await prisma.annotation.createMany({ data: annRows });
      boxCount += annRows.length;
    }
    imported += 1;
    if (imported % 200 === 0) {
      console.log(`  …已导入 ${imported}/${ids.length}`);
    }
  }

  let dataset = null;
  let datasetItems = 0;
  if (!args.skipDataset) {
    dataset = await prisma.dataset.create({
      data: {
        name: args.datasetName,
        description: `从项目「${args.projectName}」导入的 VOC 检测集`,
        labelGroupId: group.id,
      },
    });
    ensureDir(datasetImageDir(dataset.id));

    const images = await prisma.image.findMany({
      where: { projectId: project.id, status: 'approved' },
      include: { annotations: true },
    });

    for (const img of images) {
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
  console.log(`  图片    ${imported} 张（跳过 ${skipped}），框 ${boxCount} 个，状态均为 approved`);
  if (dataset) {
    console.log(`  数据集  #${dataset.id}  ${dataset.name}（${datasetItems} 条）`);
    console.log('\n下一步: 打开「训练」页 → 选该数据集 → 选训练机 → 开始训练');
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
