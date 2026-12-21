<template>
  <div class="cal-dialog-overlay" @click.self="$emit('close')">
    <div ref="dialogEl" class="cal-dialog" role="dialog" aria-modal="true" :aria-label="heading">
      <h2>{{ heading }}</h2>

      <template v-if="!confirmingDelete">
        <label>
          {{ t('Calendar name') }}
          <input v-model="name" type="text" :placeholder="t('Calendar name')" autofocus />
        </label>

        <label>
          {{ t('Color') }}
          <input v-model="color" type="color" />
        </label>

        <div class="actions">
          <button v-if="calendar" class="danger" :disabled="busy" @click="confirmingDelete = true">
            {{ t('Delete calendar') }}
          </button>
          <span class="spacer" />
          <button :disabled="busy" @click="$emit('close')">{{ t('Cancel') }}</button>
          <button class="primary" :disabled="busy" @click="handleSubmit">
            {{ calendar ? t('Save') : t('Create') }}
          </button>
        </div>
      </template>

      <template v-else>
        <!-- Naming the calendar and its event count is the whole point of the
             confirmation: a calendar DELETE takes every event with it and
             nothing in this app can undo it. -->
        <p class="confirm-text">{{ deleteQuestion }}</p>
        <div class="actions">
          <span class="spacer" />
          <button :disabled="busy" @click="confirmingDelete = false">{{ t('Cancel') }}</button>
          <button class="danger primary" :disabled="busy" @click="$emit('delete')">
            {{ t('Delete calendar') }}
          </button>
        </div>
      </template>

      <p v-if="error" class="error-msg">{{ error }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useDialogA11y } from '@/composables/useDialogA11y'
import type { Calendar } from '@/services/caldav'
import { DEFAULT_CALENDAR_COLOR } from '@/constants'

const { t } = useI18n()

const props = defineProps<{
  /** Omitted when creating; the calendar being edited otherwise. */
  calendar?: Calendar
  /** How many loaded events belong to it, shown in the delete confirmation. */
  eventCount?: number
  busy?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  (e: 'create', name: string, color: string): void
  (e: 'save', name: string, color: string): void
  (e: 'delete'): void
  (e: 'close'): void
}>()

const name = ref(props.calendar?.displayName ?? '')
const color = ref(props.calendar?.color ?? DEFAULT_CALENDAR_COLOR)
const confirmingDelete = ref(false)
const localError = ref<string | null>(null)

const heading = computed(() => (props.calendar ? t('Edit calendar') : t('New Calendar')))
const error = computed(() => props.error ?? localError.value)

const deleteQuestion = computed(() => {
  const n = props.eventCount ?? 0
  // Built from two whole sentences instead of concatenating fragments, so each
  // one can be translated with its own word order.
  // The empty arm is unreachable: this question is only asked while deleting,
  // which needs a calendar to delete, and `Calendar.displayName` is a required
  // string. Measured (#244) and kept because the type requires it - the `?.`
  // makes the expression `string | undefined` and `replace` takes neither an
  // undefined nor a nullish second argument: `error TS2769: No overload matches
  // this call`.
  const head = t('Delete the calendar "%{name}" and everything in it?').replace(
    '%{name}',
    props.calendar?.displayName ?? ''
  )
  const tail =
    n === 1
      ? t('It currently holds 1 event. This cannot be undone.')
      : t('It currently holds %{count} events. This cannot be undone.').replace(
          '%{count}',
          String(n)
        )
  return `${head} ${tail}`
})

function handleSubmit() {
  localError.value = null
  if (!name.value.trim()) {
    localError.value = t('A calendar name is required.')
    return
  }
  if (props.calendar) emit('save', name.value.trim(), color.value)
  else emit('create', name.value.trim(), color.value)
}

// Escape, focus trap and focus restore: markup alone cannot express them.
const dialogEl = ref<HTMLElement | null>(null)
useDialogA11y(dialogEl, () => emit('close'))
</script>

<style scoped>
.cal-dialog-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.cal-dialog {
  background: var(--oc-role-surface, #fff);
  color: var(--oc-role-on-surface, #1a1a1a);
  border: 1px solid var(--oc-role-outline-variant, #ddd);
  border-radius: 8px;
  padding: 1.5rem;
  width: 360px;
  max-width: 95vw;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  box-shadow: 0 4px 32px rgba(0, 0, 0, 0.35);
}

h2 {
  margin: 0;
  font-size: 1.2rem;
}

label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--oc-role-on-surface-variant, #666);
}

input[type='text'] {
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  border-radius: 4px;
  font-size: 0.95rem;
  font-family: inherit;
  background: var(--oc-role-surface-container-high, #f5f5f5);
  color: var(--oc-role-on-surface, #1a1a1a);
}

input[type='text']:focus {
  outline: none;
  border-color: var(--oc-role-primary, #0082c9);
  box-shadow: 0 0 0 2px rgba(0, 130, 201, 0.25);
}

input[type='color'] {
  width: 48px;
  height: 32px;
  padding: 2px;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  border-radius: 4px;
  cursor: pointer;
  background: none;
}

.confirm-text {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.4;
}

.actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-top: 0.25rem;
}

.spacer {
  flex: 1;
}

button {
  padding: 0.4rem 1rem;
  border-radius: 4px;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  cursor: pointer;
  font-size: 0.9rem;
  font-family: inherit;
  background: var(--oc-role-surface-container-high, #f0f0f0);
  color: var(--oc-role-on-surface, #1a1a1a);
}

button:hover {
  background: var(--oc-role-surface-container-highest, #e0e0e0);
}

button:disabled {
  opacity: 0.6;
  cursor: default;
}

button.primary {
  background: var(--oc-role-primary, #0082c9);
  color: var(--oc-role-on-primary, #fff);
  border-color: transparent;
}

button.primary:hover {
  opacity: 0.9;
}

button.danger {
  color: var(--oc-role-error, #e9322d);
}

button.danger.primary {
  background: var(--oc-role-error, #e9322d);
  color: var(--oc-role-on-error, #fff);
}

.error-msg {
  color: var(--oc-role-error, #e9322d);
  font-size: 0.85rem;
  margin: 0;
}
</style>
