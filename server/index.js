require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const fs = require('fs');
const express = require('express');
const cors = require('cors');
const path = require('path');
const { ensureDir, UPLOAD_ROOT, SSH_ROOT } = require('./lib/paths');

const authRoutes = require('./routes/auth');
const projectRoutes = require('./routes/projects');
const labelGroupRoutes = require('./routes/labelGroups');
const datasetRoutes = require('./routes/datasets');
const imageRoutes = require('./routes/images');
const annotationRoutes = require('./routes/annotations');
const exportRoutes = require('./routes/export');
const dashboardRoutes = require('./routes/dashboard');
const trainNodeRoutes = require('./routes/trainNodes');
const trainJobRoutes = require('./routes/trainJobs');
const { startTrainPoller } = require('./lib/trainRunner');

ensureDir(UPLOAD_ROOT);
ensureDir(SSH_ROOT);

const app = express();
const PORT = Number(process.env.PORT || 3000);
const CLIENT_DIST = path.resolve(__dirname, '../client/dist');

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use('/uploads', express.static(UPLOAD_ROOT));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'jd-vision-annotation' });
});

app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/label-groups', labelGroupRoutes);
app.use('/api/datasets', datasetRoutes);
app.use('/api/train/nodes', trainNodeRoutes);
app.use('/api/train/jobs', trainJobRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/projects/:projectId/images', imageRoutes);
app.use('/api/projects/:id/export', (req, _res, next) => {
  req.params.projectId = req.params.id;
  next();
}, exportRoutes);
app.use('/api', annotationRoutes);

if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    return res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || '服务器错误' });
});

app.listen(PORT, () => {
  console.log(`JD-vision-annotation http://0.0.0.0:${PORT}`);
  console.log(`uploads: ${UPLOAD_ROOT}`);
  console.log(`ssh keys: ${SSH_ROOT}`);
  if (fs.existsSync(CLIENT_DIST)) {
    console.log(`static: ${CLIENT_DIST}`);
  }
  try {
    startTrainPoller();
  } catch (e) {
    console.warn('[train] poller not started:', e.message);
  }
});
