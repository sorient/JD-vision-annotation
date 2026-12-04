const express = require('express');
const { prisma } = require('../lib/prisma');
const { authRequired } = require('../middleware/auth');

const router = express.Router();

router.use(authRequired);

router.get('/', async (req, res) => {
  const [projectCount, imageGroups, myPending, myReview, recentProjects, userCount] =
    await Promise.all([
      prisma.project.count(),
      prisma.image.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      prisma.image.count({
        where: {
          status: { in: ['pending', 'in_progress', 'rejected'] },
          OR: [{ assignedToId: null }, { assignedToId: req.user.id }],
        },
      }),
      prisma.image.count({ where: { status: 'submitted' } }),
      prisma.project.findMany({
        orderBy: { updatedAt: 'desc' },
        take: 5,
        include: { _count: { select: { images: true } } },
      }),
      prisma.user.count(),
    ]);

  const byStatus = {
    pending: 0,
    in_progress: 0,
    submitted: 0,
    approved: 0,
    rejected: 0,
  };
  let imageTotal = 0;
  for (const g of imageGroups) {
    byStatus[g.status] = g._count._all;
    imageTotal += g._count._all;
  }

  const approved = byStatus.approved;
  return res.json({
    product: 'JD Vision Annotation',
    productZh: '视觉数据标注平台',
    version: '0.1.0',
    role: req.user.role,
    username: req.user.username,
    counts: {
      projects: projectCount,
      users: userCount,
      images: imageTotal,
      myPending,
      myReview,
      approved,
      completionRate: imageTotal ? Number(((approved / imageTotal) * 100).toFixed(1)) : 0,
    },
    byStatus,
    recentProjects: recentProjects.map((p) => ({
      ...p,
      tools: (() => {
        try {
          return JSON.parse(p.tools);
        } catch {
          return [];
        }
      })(),
    })),
    tips: [
      '先在「标签」页维护标签组与标签，建项目时选择标签组。',
      '标注完成后请提交审核；打回后可修改再提。',
      '检测任务请在「训练」页选用数据集一键调度 YOLO。',
      '生产环境请及时修改默认账号密码与 JWT 密钥。',
    ],
  });
});

module.exports = router;
