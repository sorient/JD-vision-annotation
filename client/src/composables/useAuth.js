import { computed, ref } from 'vue'

/** 当前开放三级角色（库内仍兼容旧 manager/reviewer） */
export const ROLES = [
  { value: 'admin', label: '系统管理员' },
  { value: 'annotator', label: '标注员' },
  { value: 'viewer', label: '只读用户' },
]

export const ROLE_VALUES = ROLES.map((r) => r.value)

const LEGACY_LABEL = {
  manager: '系统管理员',
  reviewer: '系统管理员',
}

const user = ref(null)

export function roleLabel(role) {
  return ROLES.find((r) => r.value === role)?.label || LEGACY_LABEL[role] || role || ''
}

/** 管理侧：项目/标签/数据集/审核（含旧 manager、reviewer） */
export function isAdminRole(role) {
  return role === 'admin' || role === 'manager' || role === 'reviewer'
}

export function canManageRole(role) {
  return role === 'admin' || role === 'manager'
}

export function canAnnotateRole(role) {
  return role === 'admin' || role === 'manager' || role === 'annotator'
}

export function canReviewRole(role) {
  return role === 'admin' || role === 'manager' || role === 'reviewer'
}

export function loadUserFromStorage() {
  try {
    user.value = JSON.parse(localStorage.getItem('user') || 'null')
  } catch {
    user.value = null
  }
  return user.value
}

export function setSession(token, userObj) {
  localStorage.setItem('token', token)
  localStorage.setItem('user', JSON.stringify(userObj))
  user.value = userObj
}

export function clearSession() {
  localStorage.removeItem('token')
  localStorage.removeItem('user')
  user.value = null
}

loadUserFromStorage()

export function useAuth() {
  const role = computed(() => user.value?.role)
  return {
    user,
    roleLabel: computed(() => roleLabel(user.value?.role)),
    setSession,
    clearSession,
    loadUserFromStorage,
    isAdmin: computed(() => isAdminRole(role.value)),
    /** 严格系统管理员（不含旧 manager/reviewer）——删除类高危操作 */
    isSystemAdmin: computed(() => role.value === 'admin'),
    canManageProjects: computed(() => canManageRole(role.value)),
    canAnnotate: computed(() => canAnnotateRole(role.value)),
    canReview: computed(() => canReviewRole(role.value)),
    isViewer: computed(() => role.value === 'viewer'),
  }
}
