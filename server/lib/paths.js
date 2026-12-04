const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '../..');
const UPLOAD_ROOT = path.resolve(ROOT, process.env.UPLOAD_ROOT || './uploads');
/** 部署 SSH 密钥目录（Docker: /data/ssh） */
const SSH_ROOT = path.resolve(
  process.env.SSH_ROOT || path.join(path.dirname(UPLOAD_ROOT), 'ssh')
);
const TRAIN_BUNDLE_DIR = path.resolve(ROOT, process.env.TRAIN_BUNDLE_DIR || 'train-bundle');

function projectImageDir(projectId) {
  return path.join(UPLOAD_ROOT, 'projects', String(projectId), 'images');
}

function projectMaskDir(projectId) {
  return path.join(UPLOAD_ROOT, 'projects', String(projectId), 'masks');
}

function datasetImageDir(datasetId) {
  return path.join(UPLOAD_ROOT, 'datasets', String(datasetId), 'images');
}

function datasetMaskDir(datasetId) {
  return path.join(UPLOAD_ROOT, 'datasets', String(datasetId), 'masks');
}

function trainArtifactDir(jobId) {
  return path.join(UPLOAD_ROOT, 'train-artifacts', String(jobId));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  ROOT,
  UPLOAD_ROOT,
  SSH_ROOT,
  TRAIN_BUNDLE_DIR,
  projectImageDir,
  projectMaskDir,
  datasetImageDir,
  datasetMaskDir,
  trainArtifactDir,
  ensureDir,
};
