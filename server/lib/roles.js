/** 可分配角色（三级） */
const ASSIGNABLE_ROLES = ['admin', 'annotator', 'viewer'];

/** 库内仍可能存在的旧角色，权限并入管理侧 */
function isAdminLike(role) {
  return role === 'admin' || role === 'manager' || role === 'reviewer';
}

function canManage(role) {
  return role === 'admin' || role === 'manager';
}

function canAnnotate(role) {
  return role === 'admin' || role === 'manager' || role === 'annotator';
}

function canReview(role) {
  return role === 'admin' || role === 'manager' || role === 'reviewer';
}

module.exports = {
  ASSIGNABLE_ROLES,
  isAdminLike,
  canManage,
  canAnnotate,
  canReview,
};
