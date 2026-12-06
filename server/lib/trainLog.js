function isProgressLine(line) {
  return (
    /\d+\s*%/.test(line) &&
    (/it\/s/i.test(line) || /[━─╸═\-|]{3,}/.test(line) || /\d+\s*\/\s*\d+/.test(line))
  );
}

function progressLineKey(line) {
  const m = String(line).match(/^(.{0,48}?)(?:\s+\d+\s*%|\s+\d+\s*\/\s*\d+)/);
  return (m && m[1] ? m[1] : 'progress').replace(/\s+/g, ' ').trim() || 'progress';
}

/**
 * 清洗 Ultralytics / tqdm 写入 train.log 的噪声：
 * ANSI 色码、\r 行内刷新、连续进度条刷屏。
 */
function sanitizeTrainLog(raw, { maxChars = 48000, maxLines = 0 } = {}) {
  if (raw == null) return '';
  let s = String(raw);
  // CSI / OSC / 残余 ESC
  s = s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  s = s.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
  s = s.replace(/\u001b./g, '');
  // 退格
  s = s.replace(/[\b]/g, '');

  // \r：同一物理行只保留最后一次刷新
  const lines = s.split(/\r?\n/).map((line) => {
    const parts = line.split('\r');
    return parts[parts.length - 1].replace(/\s+$/g, '');
  });

  const out = [];
  let lastProgressKey = null;
  for (const line of lines) {
    if (isProgressLine(line)) {
      const key = progressLineKey(line);
      if (lastProgressKey === key && out.length) {
        out[out.length - 1] = line;
        continue;
      }
      lastProgressKey = key;
      out.push(line);
      continue;
    }
    lastProgressKey = null;
    // 丢掉纯控制/空白
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    out.push(line);
  }

  // 压缩多余空行
  let cleaned = out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (maxChars > 0 && cleaned.length > maxChars) {
    cleaned = cleaned.slice(-maxChars);
    const cut = cleaned.indexOf('\n');
    if (cut > 0 && cut < 200) cleaned = cleaned.slice(cut + 1);
  }
  if (maxLines > 0) {
    const arr = cleaned.split('\n');
    if (arr.length > maxLines) cleaned = arr.slice(-maxLines).join('\n');
  }
  return cleaned;
}

module.exports = { sanitizeTrainLog };
