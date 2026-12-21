<template>
  <div class="scope-overlay" @click.self="$emit('cancel')">
    <div ref="dialogEl" class="scope-card" role="dialog" aria-modal="true" :aria-label="title">
      <h3>{{ title }}</h3>
      <p class="scope-question">{{ question }}</p>

      <label v-for="option in options" :key="option.id" class="scope-option">
        <input v-model="choice" type="radio" :value="option.id" :disabled="busy" />
        <span class="scope-option-text">
          <strong>{{ option.label }}</strong>
          <small v-if="option.hint">{{ option.hint }}</small>
        </span>
      </label>

      <p v-if="error" class="scope-error">{{ error }}</p>

      <div class="scope-actions">
        <button type="button" :disabled="busy" @click="$emit('cancel')">{{ t('Cancel') }}</button>
        <button type="button" class="primary" :disabled="busy || !choice" @click="confirm">
          {{ busy ? t('Applying…') : confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useDialogA11y } from '@/composables/useDialogA11y'

export interface ScopeOption {
  id: string
  label: string
  hint?: string
}

const props = defineProps<{
  title: string
  question: string
  options: ScopeOption[]
  confirmLabel: string
  busy?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  (e: 'confirm', id: string): void
  (e: 'cancel'): void
}>()

const { t } = useI18n()
// Every question starts on the first option, and the callers list them
// narrowest first - one occurrence before the whole series. Carrying the
// previous answer over was described here and never worked (#98); it was
// removed rather than fixed, because it would make the widest answer the
// default for the next event on the strength of one earlier choice.
const choice = ref<string>(props.options[0]?.id ?? '')

// New options (another event) must not keep a stale choice.
//
// The `?? ''` arm needs an empty option set, which no caller produces: both
// parents pass a three-item list - `scopeOptions` in EventDialog and
// `moveOptions` in useMoveScope - and neither mounts this dialog without one.
// Unlike the guards in the other dialogs the type does not ask for it either,
// because `opts[0]` is typed as the element rather than possibly-undefined, so
// removing it passes `type-check` with exit 0 (measured, #244). It is kept as
// the runtime half of that promise: without it an empty list writes `undefined`
// into a `ref<string>`.
//
// No test is added for it on purpose. With no options the confirm button is
// disabled whatever `choice` holds, so '' and undefined cannot be told apart
// from outside the component: a test would cover the line without being able to
// fail on it, which is worth less than this comment.
watch(
  () => props.options,
  (opts) => {
    if (!opts.some((o) => o.id === choice.value)) choice.value = opts[0]?.id ?? ''
  }
)

function confirm() {
  // Unreachable through the UI - with no options the button is disabled - and
  // kept as defence in depth, since answering with no id asks the parent to do
  // something it never offered.
  if (!choice.value) return
  emit('confirm', choice.value)
}

// Escape, focus trap and focus restore: markup alone cannot express them.
const dialogEl = ref<HTMLElement | null>(null)
useDialogA11y(dialogEl, () => emit('cancel'))
</script>

<style scoped>
.scope-overlay {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.5);
}

.scope-card {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  width: 420px;
  max-width: 95vw;
  max-height: 90vh;
  overflow-y: auto;
  padding: 1.25rem;
  border-radius: 8px;
  background: var(--oc-role-surface, #fff);
  color: var(--oc-role-on-surface, #1a1a1a);
  box-shadow: 0 4px 32px rgba(0, 0, 0, 0.35);
}

.scope-card h3 {
  margin: 0;
  font-size: 1.1rem;
}

.scope-question {
  margin: 0;
}

.scope-option {
  display: flex;
  gap: 0.6rem;
  align-items: flex-start;
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--oc-role-outline-variant, #ddd);
  border-radius: 6px;
  cursor: pointer;
}

.scope-option:has(input:checked) {
  border-color: var(--oc-role-primary, #0d6efd);
  background: var(--oc-role-surface-container, #f3f6fb);
}

.scope-option input {
  margin-top: 0.15rem;
}

.scope-option-text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.scope-option-text small {
  opacity: 0.75;
}

.scope-error {
  margin: 0;
  color: var(--oc-role-error, #b00020);
}

.scope-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.25rem;
}

.scope-actions button {
  padding: 0.45rem 1rem;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  border-radius: 6px;
  background: var(--oc-role-surface, #fff);
  color: inherit;
  cursor: pointer;
}

.scope-actions button.primary {
  border-color: var(--oc-role-primary, #0d6efd);
  background: var(--oc-role-primary, #0d6efd);
  color: var(--oc-role-on-primary, #fff);
}

.scope-actions button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
