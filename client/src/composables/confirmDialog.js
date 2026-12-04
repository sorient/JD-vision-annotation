import { reactive } from 'vue'

/**
 * 与新建类 el-dialog 同风格的确认框状态（由 ConfirmDialog 渲染）。
 * @param {{
 *   title?: string,
 *   message?: string,
 *   confirmText?: string,
 *   cancelText?: string,
 *   danger?: boolean,
 *   prompt?: boolean,
 *   promptPlaceholder?: string,
 *   promptDefault?: string,
 * }} opts
 * @returns {Promise<boolean|string|null>} confirm→boolean；prompt→string|null(取消)
 */

const state = reactive({
  open: false,
  title: '确认',
  message: '',
  confirmText: '确认',
  cancelText: '取消',
  danger: false,
  prompt: false,
  promptPlaceholder: '',
  promptDefault: '',
  promptValue: '',
})

let resolver = null

function settle(result) {
  const r = resolver
  resolver = null
  state.open = false
  if (r) r(result)
}

export function useConfirmState() {
  return state
}

export function resolveConfirm(result) {
  if (state.prompt) {
    settle(result == null ? null : String(result))
    return
  }
  settle(!!result)
}

export async function openConfirm(opts = {}) {
  if (resolver) {
    settle(opts.prompt ? null : false)
  }
  return new Promise((resolve) => {
    resolver = resolve
    state.title = opts.title || '确认'
    state.message = opts.message || ''
    state.confirmText = opts.confirmText || '确认'
    state.cancelText = opts.cancelText || '取消'
    state.danger = !!opts.danger
    state.prompt = !!opts.prompt
    state.promptPlaceholder = opts.promptPlaceholder || ''
    state.promptDefault = opts.promptDefault || ''
    state.promptValue = opts.promptDefault || ''
    state.open = true
  })
}
