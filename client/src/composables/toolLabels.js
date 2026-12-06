/** 标注工具：接口值 → 中文 */
export const TOOL_LABELS = {
  classification: '图像分类',
  bbox: '矩形框',
  polygon: '多边形',
  brush: '画笔',
  background: '无目标',
}

export function toolLabel(type) {
  return TOOL_LABELS[type] || type || ''
}

export function formatTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return '—'
  return tools.map((t) => toolLabel(t)).join(' · ')
}
