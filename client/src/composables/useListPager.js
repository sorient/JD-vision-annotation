import { computed, ref, watch } from 'vue'

/**
 * 前端列表分页（默认每页 20）；total=0 时由调用方不渲染分页条。
 * @param {import('vue').Ref<any[]>} listRef
 * @param {{ pageSize?: number, pageSizes?: number[] }} [opts]
 */
export function useListPager(listRef, opts = {}) {
  const page = ref(1)
  const pageSize = ref(opts.pageSize ?? 20)
  const pageSizes = opts.pageSizes || [20, 50, 100]

  const total = computed(() => (Array.isArray(listRef.value) ? listRef.value.length : 0))

  const paged = computed(() => {
    const list = listRef.value || []
    const start = (page.value - 1) * pageSize.value
    return list.slice(start, start + pageSize.value)
  })

  watch([total, pageSize], () => {
    const maxPage = Math.max(1, Math.ceil(total.value / pageSize.value) || 1)
    if (page.value > maxPage) page.value = maxPage
  })

  function onPageChange(p) {
    page.value = p
  }

  function onSizeChange(s) {
    pageSize.value = s
    page.value = 1
  }

  function resetPage() {
    page.value = 1
  }

  return {
    page,
    pageSize,
    pageSizes,
    total,
    paged,
    onPageChange,
    onSizeChange,
    resetPage,
  }
}
