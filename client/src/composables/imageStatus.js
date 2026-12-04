/** 图片状态：接口值 → 中文 */
export const IMAGE_STATUS_LABELS = {
  pending: '待标注',
  in_progress: '进行中',
  submitted: '待审核',
  approved: '已通过',
  rejected: '已打回',
}

export const IMAGE_STATUS_OPTIONS = [
  { value: 'pending', label: '待标注' },
  { value: 'in_progress', label: '进行中' },
  { value: 'submitted', label: '待审核' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已打回' },
]

export function statusLabel(status) {
  return IMAGE_STATUS_LABELS[status] || status || ''
}
