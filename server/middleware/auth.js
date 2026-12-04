const jwt = require('jsonwebtoken');

function readBearerOrQueryToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  // 供 <a download> 直链（无法带 Authorization 头）
  const q = req.query?.token;
  if (typeof q === 'string' && q.trim()) return q.trim();
  return null;
}

function authRequired(req, res, next) {
  const token = readBearerOrQueryToken(req);
  if (!token) {
    return res.status(401).json({ error: '未登录' });
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || 'dev-secret');
    req.user = payload;
    return next();
  } catch {
    return res.status(401).json({ error: '登录已失效' });
  }
}

function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: '无权限' });
    }
    return next();
  };
}

module.exports = { authRequired, requireRoles };
