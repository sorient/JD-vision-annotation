<script setup>
import { useConfirmState, resolveConfirm } from '../composables/confirmDialog'

const state = useConfirmState()

function onCancel() {
  resolveConfirm(state.prompt ? null : false)
}

function onConfirm() {
  if (state.prompt) {
    resolveConfirm(state.promptValue ?? '')
    return
  }
  resolveConfirm(true)
}

function onUpdateOpen(v) {
  if (!v) onCancel()
}
</script>

<template>
  <el-dialog
    :model-value="state.open"
    :title="state.title"
    width="440px"
    align-center
    destroy-on-close
    append-to-body
    class="app-confirm-dialog"
    @update:model-value="onUpdateOpen"
  >
    <p class="confirm-msg">{{ state.message }}</p>
    <el-input
      v-if="state.prompt"
      v-model="state.promptValue"
      :placeholder="state.promptPlaceholder"
      class="confirm-prompt"
      @keyup.enter="onConfirm"
    />
    <template #footer>
      <el-button @click="onCancel">{{ state.cancelText }}</el-button>
      <el-button :type="state.danger ? 'danger' : 'primary'" @click="onConfirm">
        {{ state.confirmText }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.confirm-msg {
  margin: 0;
  color: var(--text);
  font-size: 0.92rem;
  line-height: 1.55;
  white-space: pre-wrap;
}
.confirm-prompt {
  margin-top: 0.85rem;
}
</style>
