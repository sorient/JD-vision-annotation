const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const { ASSIGNABLE_ROLES } = require('../lib/roles');

const router = express.Router();

const ROLES = ASSIGNABLE_ROLES;

router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: '请输入用户名和密码' });
  }
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    process.env.JWT_SECRET || 'dev-secret',
    { expiresIn: '7d' }
  );
  return res.json({
    token,
    user: { id: user.id, username: user.username, role: user.role },
  });
});

router.get('/me', authRequired, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { id: true, username: true, role: true, createdAt: true },
  });
  if (!user) return res.status(404).json({ error: '用户不存在' });
  return res.json(user);
});

router.post('/change-password', authRequired, async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: '请填写原密码和新密码' });
  }
  if (String(newPassword).length < 6) {
    return res.status(400).json({ error: '新密码至少 6 位' });
  }
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (!(await bcrypt.compare(oldPassword, user.passwordHash))) {
    return res.status(400).json({ error: '原密码不正确' });
  }
  const passwordHash = await bcrypt.hash(String(newPassword), 10);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash },
  });
  return res.json({ ok: true });
});

router.get('/users', authRequired, requireRoles('admin'), async (_req, res) => {
  const users = await prisma.user.findMany({
    select: { id: true, username: true, role: true, createdAt: true },
    orderBy: { id: 'asc' },
  });
  return res.json(users);
});

router.post('/users', authRequired, requireRoles('admin'), async (req, res) => {
  const { username, password, role } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码必填' });
  }
  if (!ROLES.includes(role)) {
    return res.status(400).json({ error: '角色无效' });
  }
  const exists = await prisma.user.findUnique({ where: { username } });
  if (exists) return res.status(409).json({ error: '用户名已存在' });
  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: { username, passwordHash, role },
    select: { id: true, username: true, role: true, createdAt: true },
  });
  return res.status(201).json(user);
});

router.patch('/users/:id', authRequired, requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: '无效 ID' });

  const { role, password } = req.body || {};
  const data = {};
  if (role != null) {
    if (!ROLES.includes(role)) return res.status(400).json({ error: '角色无效' });
    data.role = role;
  }
  if (password != null && String(password).length > 0) {
    if (String(password).length < 6) {
      return res.status(400).json({ error: '密码至少 6 位' });
    }
    data.passwordHash = await bcrypt.hash(String(password), 10);
  }
  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: '无更新内容' });
  }

  try {
    const user = await prisma.user.update({
      where: { id },
      data,
      select: { id: true, username: true, role: true, createdAt: true },
    });
    return res.json(user);
  } catch {
    return res.status(404).json({ error: '用户不存在' });
  }
});

router.delete('/users/:id', authRequired, requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ error: '无效 ID' });
  if (id === req.user.id) {
    return res.status(400).json({ error: '不能删除当前登录账号' });
  }
  try {
    await prisma.user.delete({ where: { id } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: '用户不存在' });
  }
});

module.exports = router;
