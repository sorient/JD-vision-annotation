const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { Client } = require('ssh2');
const { SSH_ROOT, TRAIN_BUNDLE_DIR, ensureDir } = require('./paths');
const { sanitizeTrainLog } = require('./trainLog');

const execFileAsync = promisify(execFile);

function privateKeyPath() {
  return path.join(SSH_ROOT, 'id_ed25519');
}

function publicKeyPath() {
  return path.join(SSH_ROOT, 'id_ed25519.pub');
}

async function ensureDeployKey() {
  ensureDir(SSH_ROOT);
  const priv = privateKeyPath();
  const pub = publicKeyPath();
  if (fs.existsSync(priv) && fs.existsSync(pub)) {
    return { privateKey: fs.readFileSync(priv, 'utf8'), publicKey: fs.readFileSync(pub, 'utf8').trim() };
  }
  try {
    await execFileAsync(
      'ssh-keygen',
      ['-t', 'ed25519', '-f', priv, '-N', '', '-C', 'jd-vision-train@control'],
      { timeout: 15000 }
    );
  } catch (e) {
    throw new Error(
      `无法生成 SSH 密钥（需要 openssh-client 的 ssh-keygen）: ${e.message || e}`
    );
  }
  try {
    fs.chmodSync(priv, 0o600);
  } catch {
    /* ignore on unsupported FS */
  }
  return { privateKey: fs.readFileSync(priv, 'utf8'), publicKey: fs.readFileSync(pub, 'utf8').trim() };
}

function connectSsh({ host, port, username, password, privateKey }) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    const timer = setTimeout(() => {
      conn.end();
      reject(new Error('SSH 连接超时'));
    }, 30000);
    conn
      .on('ready', () => {
        clearTimeout(timer);
        resolve(conn);
      })
      .on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      })
      .connect({
        host,
        port: Number(port) || 22,
        username,
        password: password || undefined,
        privateKey: privateKey || undefined,
        readyTimeout: 25000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 8,
        tryKeyboard: false,
      });
  });
}

function execCommand(conn, command, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    conn.exec(command, (err, stream) => {
      if (err) return reject(err);
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {
          stream.close();
        } catch {
          /* ignore */
        }
        reject(new Error(`远端命令超时: ${command.slice(0, 80)}`));
      }, timeoutMs);
      stream
        .on('close', (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? 0, stdout, stderr });
        })
        .on('data', (d) => {
          stdout += d.toString();
          if (stdout.length > 200000) stdout = stdout.slice(-150000);
        });
      stream.stderr.on('data', (d) => {
        stderr += d.toString();
        if (stderr.length > 100000) stderr = stderr.slice(-80000);
      });
    });
  });
}

/**
 * 多行 bash 脚本：经 base64 传递，避免 bash -lc + JSON.stringify 把换行变成字面量 \\n
 * （否则 if/then 会语法错误，且 $PY/$! 在错误解析下变成空）。
 */
function execBashScript(conn, script, opts) {
  const normalized = String(script).replace(/\r\n/g, '\n');
  const b64 = Buffer.from(normalized, 'utf8').toString('base64');
  // base64 仅含安全字符，单引号包裹即可
  return execCommand(conn, `echo '${b64}' | base64 -d | bash -l`, opts);
}

function getSftp(conn) {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)));
  });
}

async function remoteMkdirp(sftp, remotePath) {
  const parts = remotePath.split('/').filter(Boolean);
  let cur = remotePath.startsWith('/') ? '' : '';
  // build absolute or relative
  const isAbs = remotePath.startsWith('/');
  let acc = isAbs ? '' : '';
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : isAbs ? `/${p}` : p;
    await new Promise((resolve) => {
      sftp.mkdir(acc, (err) => {
        // ignore exists
        resolve();
      });
    });
  }
}

function sftpUploadFile(sftp, localPath, remotePath) {
  return new Promise((resolve, reject) => {
    sftp.fastPut(localPath, remotePath, (err) => (err ? reject(err) : resolve()));
  });
}

function sftpStat(sftp, remotePath) {
  return new Promise((resolve, reject) => {
    sftp.stat(remotePath, (err, stats) => (err ? reject(err) : resolve(stats)));
  });
}

function sftpReadFile(sftp, remotePath) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const rs = sftp.createReadStream(remotePath);
    rs.on('data', (c) => chunks.push(c));
    rs.on('error', reject);
    rs.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function sftpDownloadFile(sftp, remotePath, localPath) {
  return new Promise((resolve, reject) => {
    ensureDir(path.dirname(localPath));
    sftp.fastGet(remotePath, localPath, (err) => (err ? reject(err) : resolve()));
  });
}

async function uploadDirRecursive(sftp, localDir, remoteDir, { excludeNames = [] } = {}) {
  await remoteMkdirp(sftp, remoteDir);
  const entries = fs.readdirSync(localDir, { withFileTypes: true });
  for (const ent of entries) {
    if (excludeNames.includes(ent.name)) continue;
    if (ent.name === '.' || ent.name === '..') continue;
    const lp = path.join(localDir, ent.name);
    const rp = `${remoteDir.replace(/\/$/, '')}/${ent.name}`;
    if (ent.isDirectory()) {
      if (['data', 'runs', 'jobs', '.venv', '__pycache__'].includes(ent.name)) continue;
      await uploadDirRecursive(sftp, lp, rp, { excludeNames });
    } else if (ent.isFile()) {
      await sftpUploadFile(sftp, lp, rp);
    }
  }
}

async function withConnection(nodeOrCreds, fn) {
  const keys = await ensureDeployKey();
  const creds = {
    host: nodeOrCreds.host,
    port: nodeOrCreds.port || 22,
    username: nodeOrCreds.username,
    password: nodeOrCreds.password,
    privateKey: nodeOrCreds.password ? undefined : keys.privateKey,
  };
  // Prefer key when available even if password also passed (bootstrap uses password only)
  if (!nodeOrCreds.password) {
    creds.privateKey = keys.privateKey;
  }
  const conn = await connectSsh(creds);
  try {
    return await fn(conn, keys);
  } finally {
    conn.end();
  }
}

/**
 * 用密码开通：写入 authorized_keys，创建 ~/AItrain，同步 train-bundle
 */
async function bootstrapNode({ host, port, username, password, remoteDir = 'AItrain' }) {
  const keys = await ensureDeployKey();
  const conn = await connectSsh({ host, port, username, password });
  try {
    const pub = keys.publicKey.replace(/\n/g, '').trim();
    const setupCmd = [
      'set -e',
      'mkdir -p ~/.ssh',
      'chmod 700 ~/.ssh',
      `touch ~/.ssh/authorized_keys`,
      'chmod 600 ~/.ssh/authorized_keys',
      // append key if missing
      `grep -qxF '${pub.replace(/'/g, `'\\''`)}' ~/.ssh/authorized_keys || echo '${pub.replace(/'/g, `'\\''`)}' >> ~/.ssh/authorized_keys`,
      `mkdir -p ~/${remoteDir}/data ~/${remoteDir}/runs ~/${remoteDir}/jobs`,
      'python3 --version || true',
      'nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader || true',
    ].join(' && ');
    const { code, stdout, stderr } = await execCommand(conn, `bash -lc ${JSON.stringify(setupCmd)}`, {
      timeoutMs: 60000,
    });
    if (code !== 0) {
      throw new Error(`开通失败: ${stderr || stdout || `exit ${code}`}`);
    }
    const sftp = await getSftp(conn);
    const home = await resolveHome(conn);
    const remoteRoot = `${home}/${remoteDir}`;
    if (!fs.existsSync(TRAIN_BUNDLE_DIR)) {
      throw new Error(`本地训练脚本目录不存在: ${TRAIN_BUNDLE_DIR}`);
    }
    await uploadDirRecursive(sftp, TRAIN_BUNDLE_DIR, remoteRoot);
    await execCommand(
      conn,
      `bash -lc ${JSON.stringify(`chmod +x ~/${remoteDir}/train.py 2>/dev/null || true`)}`
    );
    const meta = parseProbeOutput(stdout);
    return { home, remoteRoot, meta, probeRaw: stdout };
  } finally {
    conn.end();
  }
}

async function resolveHome(conn) {
  const { stdout } = await execCommand(conn, 'bash -lc \'printf %s "$HOME"\'');
  return (stdout || '').trim() || '/tmp';
}

function parseProbeOutput(stdout) {
  const lines = String(stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const python = lines.find((l) => /python/i.test(l) && /\d+\.\d+/.test(l)) || null;
  const gpus = [];
  for (const line of lines) {
    if (line.includes(',') && !/python/i.test(line) && !line.startsWith('mkdir')) {
      // name, memory.total, driver
      const parts = line.split(',').map((s) => s.trim());
      if (parts.length >= 2 && /\d/.test(parts[1])) {
        gpus.push({ name: parts[0], memoryTotal: parts[1], driver: parts[2] || '' });
      }
    }
  }
  return { python, gpus };
}

async function syncTrainBundle(node) {
  return withConnection(node, async (conn) => {
    const home = await resolveHome(conn);
    const remoteRoot = `${home}/${node.remoteDir || 'AItrain'}`;
    await execCommand(
      conn,
      `bash -lc ${JSON.stringify(`mkdir -p ${remoteRoot}/data ${remoteRoot}/runs ${remoteRoot}/jobs`)}`
    );
    const sftp = await getSftp(conn);
    await uploadDirRecursive(sftp, TRAIN_BUNDLE_DIR, remoteRoot);
    const probe = await execCommand(
      conn,
      `bash -lc ${JSON.stringify(
        `python3 --version; nvidia-smi --query-gpu=name,memory.total,utilization.gpu,memory.used --format=csv,noheader || true`
      )}`,
      { timeoutMs: 30000 }
    );
    return { remoteRoot, meta: parseProbeOutput(probe.stdout), probeRaw: probe.stdout };
  });
}

async function testNodeConnection(node) {
  return withConnection(node, async (conn) => {
    const { stdout, stderr, code } = await execCommand(
      conn,
      `bash -lc ${JSON.stringify(
        `echo OK; hostname; python3 --version; nvidia-smi --query-gpu=name,memory.total,utilization.gpu,memory.used --format=csv,noheader || echo NO_GPU`
      )}`,
      { timeoutMs: 30000 }
    );
    if (code !== 0) throw new Error(stderr || stdout || '连接测试失败');
    return { ok: true, meta: parseProbeOutput(stdout), raw: stdout };
  });
}

async function fetchNodeMetrics(node) {
  return withConnection(node, async (conn) => {
    const remoteDir = node.remoteDir || 'AItrain';
    const script = [
      'echo __NVIDIA__',
      'nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader || echo NONE',
      'echo __DF__',
      `df -h ~/${remoteDir} 2>/dev/null | tail -1 || df -h "$HOME" | tail -1`,
      'echo __LOAD__',
      'cat /proc/loadavg 2>/dev/null || true',
    ].join('; ');
    const { stdout } = await execCommand(conn, `bash -lc ${JSON.stringify(script)}`, {
      timeoutMs: 25000,
    });
    return parseMetrics(stdout);
  });
}

function parseMetrics(stdout) {
  const text = String(stdout || '');
  const nvidiaBlock = text.split('__NVIDIA__')[1]?.split('__DF__')[0] || '';
  const dfBlock = text.split('__DF__')[1]?.split('__LOAD__')[0] || '';
  const loadBlock = text.split('__LOAD__')[1] || '';
  const gpus = [];
  for (const line of nvidiaBlock.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (line === 'NONE') continue;
    const p = line.split(',').map((s) => s.trim());
    if (p.length >= 5) {
      gpus.push({
        index: p[0],
        name: p[1],
        util: p[2],
        memUsed: p[3],
        memTotal: p[4],
        temp: p[5] || '',
      });
    }
  }
  return {
    gpus,
    disk: dfBlock.trim(),
    loadavg: loadBlock.trim(),
  };
}

async function uploadLocalDir(node, localDir, remoteRelUnderAItrain) {
  return withConnection(node, async (conn) => {
    const home = await resolveHome(conn);
    const remoteRoot = `${home}/${node.remoteDir || 'AItrain'}/${remoteRelUnderAItrain}`.replace(
      /\/+/g,
      '/'
    );
    // clear remote target first
    await execCommand(conn, `bash -lc ${JSON.stringify(`rm -rf ${remoteRoot} && mkdir -p ${remoteRoot}`)}`);
    const sftp = await getSftp(conn);
    await uploadDirAll(sftp, localDir, remoteRoot);
    return remoteRoot;
  });
}

async function uploadDirAll(sftp, localDir, remoteDir) {
  await remoteMkdirp(sftp, remoteDir);
  const entries = fs.readdirSync(localDir, { withFileTypes: true });
  for (const ent of entries) {
    const lp = path.join(localDir, ent.name);
    const rp = `${remoteDir}/${ent.name}`;
    if (ent.isDirectory()) {
      await uploadDirAll(sftp, lp, rp);
    } else if (ent.isFile()) {
      await sftpUploadFile(sftp, lp, rp);
    }
  }
}

/** 开训前强制覆盖远端 train.py / requirements（避免 slim 未更新 train-bundle 时仍用旧脚本） */
async function pushTrainPy(conn, node) {
  const localPy = path.join(TRAIN_BUNDLE_DIR, 'train.py');
  const localReq = path.join(TRAIN_BUNDLE_DIR, 'requirements.txt');
  if (!fs.existsSync(localPy)) {
    throw new Error(`本地缺少训练脚本: ${localPy}`);
  }
  const home = await resolveHome(conn);
  const rd = node.remoteDir || 'AItrain';
  const remoteRoot = `${home}/${rd}`;
  const sftp = await getSftp(conn);
  await remoteMkdirp(sftp, remoteRoot);
  await sftpUploadFile(sftp, localPy, `${remoteRoot}/train.py`);
  if (fs.existsSync(localReq)) {
    await sftpUploadFile(sftp, localReq, `${remoteRoot}/requirements.txt`);
  }
  await execBashScript(
    conn,
    `chmod +x "$HOME/${rd}/train.py" 2>/dev/null || true\n`
  );
}

/**
 * 确保远端 ~/AItrain/.venv 可用且能 import ultralytics。
 * 缺失时自动 pip install -r requirements.txt（首次可能较久）。
 */
async function ensureRemotePythonDeps(node, { force = false } = {}) {
  return withConnection(node, async (conn) => {
    const rd = node.remoteDir || 'AItrain';
    await pushTrainPy(conn, node);
    const inner = `
set -e
cd "$HOME/${rd}"
mkdir -p jobs
LOG="$HOME/${rd}/jobs/deps-install.log"
exec > >(tee -a "$LOG") 2>&1
echo "======== $(date -Iseconds 2>/dev/null || date) ensure-deps start force=${force ? '1' : '0'} ========"
if ! command -v python3 >/dev/null 2>&1; then
  echo "训练机未安装 python3" >&2
  exit 41
fi
if [ ! -x .venv/bin/python ]; then
  echo "[deps] creating venv..."
  python3 -m venv .venv
fi
PY=.venv/bin/python
if [ "${force ? '1' : '0'}" != "1" ] && "$PY" -c "import ultralytics" 2>/dev/null; then
  echo DEPS_OK
  "$PY" -c "import ultralytics; print('ultralytics', getattr(ultralytics, '__version__', '?'))"
  echo "======== $(date -Iseconds 2>/dev/null || date) ensure-deps already ok ========"
  exit 0
fi
echo "[deps] installing requirements (ultralytics/torch)..."
"$PY" -m pip install -U pip setuptools wheel
if [ -f requirements.txt ]; then
  "$PY" -m pip install -r requirements.txt
else
  "$PY" -m pip install "ultralytics>=8.3.0"
fi
if ! "$PY" -c "import ultralytics" 2>/dev/null; then
  echo "安装后仍无法 import ultralytics，请检查网络/pip 源或手动安装 CUDA 版 torch" >&2
  exit 43
fi
# 若装到 CPU 版 torch，训练会极慢；尝试补装常见 CUDA 12.4 轮子（失败不阻断，由 train.py 硬失败提示）
if ! "$PY" -c "import torch; raise SystemExit(0 if torch.cuda.is_available() else 1)" 2>/dev/null; then
  echo "[deps] WARNING: torch.cuda.is_available()=False，尝试安装 CUDA 版 torch (cu124)..."
  "$PY" -m pip install -U torch torchvision --index-url https://download.pytorch.org/whl/cu124 || true
fi
"$PY" -c "import torch; print('torch', torch.__version__, 'cuda_build', getattr(torch.version,'cuda',None), 'cuda_available', torch.cuda.is_available())"
echo DEPS_OK
"$PY" -c "import ultralytics; print('ultralytics', getattr(ultralytics, '__version__', '?'))"
echo "======== $(date -Iseconds 2>/dev/null || date) ensure-deps done ========"
`;
    console.log(
      `[sshTrain] ensure-deps on ${node.host}:${node.port || 22} (~/${rd}) force=${Boolean(force)}`
    );
    const { code, stdout, stderr } = await execBashScript(conn, inner, {
      timeoutMs: 45 * 60 * 1000,
    });
    if (code !== 0) {
      console.error(
        `[sshTrain] ensure-deps failed on ${node.host}:`,
        (stderr || stdout || '').slice(-500)
      );
      throw new Error(
        (stderr || stdout || '远端 Python 依赖安装失败').slice(-1200)
      );
    }
    console.log(`[sshTrain] ensure-deps ok on ${node.host}`);
    return { ok: true, raw: String(stdout || '').trim() };
  });
}

async function startRemoteTrain(node, { jobId, params }) {
  // 缺 ultralytics 时先装依赖（首次可能数分钟～十几分钟）
  await ensureRemotePythonDeps(node);

  return withConnection(node, async (conn) => {
    const rd = node.remoteDir || 'AItrain';
    const model = params.model || 'yolo11n.pt';
    const epochs = Number(params.epochs) || 100;
    const imgsz = Number(params.imgsz) || 640;
    const batch = Number(params.batch) || 16;
    const patience = Number(params.patience ?? 50);
    const workers = Number(params.workers ?? 4);

    await pushTrainPy(conn, node);

    const inner = `
set -e
cd "$HOME/${rd}"
mkdir -p "jobs/${jobId}" "runs/${jobId}" "data/${jobId}"
# 确认脚本已支持 patience（防止旧文件残留）
if ! grep -q -- '--patience' train.py 2>/dev/null; then
  echo "remote train.py missing --patience" >&2
  exit 42
fi
PY=.venv/bin/python
if [ ! -x "$PY" ]; then PY=python3; fi
"$PY" -c "import ultralytics" || { echo "No module named ultralytics (python=$PY)" >&2; exit 43; }
# device 由 train.py 自动选 GPU（--device auto），不由用户指定
nohup "$PY" train.py --job-id "${jobId}" --data-dir "data/${jobId}" --model "${model}" --epochs ${epochs} --imgsz ${imgsz} --batch ${batch} --device auto --patience ${patience} --workers ${workers} > "jobs/${jobId}/train.log" 2>&1 &
echo $! > "jobs/${jobId}/pid"
sleep 0.3
cat "jobs/${jobId}/pid"
`;
    const { code, stdout, stderr } = await execBashScript(conn, inner, { timeoutMs: 60000 });
    if (code !== 0) throw new Error(stderr || stdout || '启动训练失败');
    return { pid: String(stdout || '').trim().split('\n').pop() };
  });
}

async function readRemoteStatus(node, jobId) {
  return withConnection(node, async (conn) => {
    const rd = node.remoteDir || 'AItrain';
    const inner = `
STATUS=""
LOG=""
sf="$HOME/${rd}/jobs/${jobId}/status.json"
lf="$HOME/${rd}/jobs/${jobId}/train.log"
if [ -f "$sf" ]; then STATUS=$(cat "$sf"); fi
if [ -f "$lf" ]; then LOG=$(tail -c 8000 "$lf"); fi
printf '%s\\n__SPLIT__\\n%s' "$STATUS" "$LOG"
`;
    const { stdout } = await execBashScript(conn, inner, { timeoutMs: 20000 });
    const [statusRaw, logTail] = String(stdout || '').split('\n__SPLIT__\n');
    let status = null;
    try {
      status = statusRaw?.trim() ? JSON.parse(statusRaw.trim()) : null;
    } catch {
      status = null;
    }
    return { status, logTail: sanitizeTrainLog(logTail || '', { maxChars: 10000 }) };
  });
}

async function cancelRemoteTrain(node, jobId) {
  return withConnection(node, async (conn) => {
    const rd = node.remoteDir || 'AItrain';
    const cmd = `
pidfile="$HOME/${rd}/jobs/${jobId}/pid"
if [ -f "$pidfile" ]; then
  pid=$(cat "$pidfile")
  kill "$pid" 2>/dev/null || true
  sleep 1
  kill -9 "$pid" 2>/dev/null || true
fi
pkill -f "train.py --job-id ${jobId}" 2>/dev/null || true
echo cancelled
`;
    await execBashScript(conn, cmd, { timeoutMs: 30000 });
  });
}

async function downloadBestWeights(node, jobId, localPath) {
  return withConnection(node, async (conn) => {
    const home = await resolveHome(conn);
    const rd = node.remoteDir || 'AItrain';
    const candidates = [
      `${home}/${rd}/runs/${jobId}/exp/weights/best.pt`,
      `${home}/${rd}/runs/${jobId}/exp/weights/last.pt`,
    ];
    const sftp = await getSftp(conn);
    let lastErr = null;
    for (const remote of candidates) {
      try {
        await sftpStat(sftp, remote);
        await sftpDownloadFile(sftp, remote, localPath);
        return localPath;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('未找到 best.pt / last.pt');
  });
}

async function cleanupRemoteJob(node, jobId) {
  return withConnection(node, async (conn) => {
    const rd = node.remoteDir || 'AItrain';
    const cmd = `rm -rf "$HOME/${rd}/data/${jobId}" "$HOME/${rd}/runs/${jobId}"`;
    await execCommand(conn, `bash -lc ${JSON.stringify(cmd)}`, { timeoutMs: 120000 });
  });
}

module.exports = {
  ensureDeployKey,
  bootstrapNode,
  syncTrainBundle,
  ensureRemotePythonDeps,
  testNodeConnection,
  fetchNodeMetrics,
  uploadLocalDir,
  startRemoteTrain,
  readRemoteStatus,
  cancelRemoteTrain,
  downloadBestWeights,
  cleanupRemoteJob,
};
