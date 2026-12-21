<template>
  <div class="task-dialog-overlay" @click.self="$emit('close')">
    <div
      ref="dialogEl"
      class="task-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="isNew ? t('New Task') : t('Edit Task')"
    >
      <h2>{{ isNew ? t('New Task') : t('Edit Task') }}</h2>

      <label>
        {{ t('Title') }}
        <input v-model="form.title" type="text" :placeholder="t('Task title')" autofocus />
      </label>

      <label>
        {{ t('Description') }}
        <textarea v-model="form.description" rows="3" :placeholder="t('Description')" />
      </label>

      <div class="date-row">
        <label>
          {{ t('Due date') }}
          <input v-model="form.due" type="date" />
        </label>
        <label>
          {{ t('Priority') }}
          <select v-model="form.priority">
            <option :value="0">{{ t('None') }}</option>
            <option :value="1">{{ t('High') }}</option>
            <option :value="5">{{ t('Medium') }}</option>
            <option :value="9">{{ t('Low') }}</option>
          </select>
        </label>
      </div>

      <!-- The calendar can only be chosen at creation: moving a task between
           collections is not part of the minimum feature set. -->
      <label v-if="isNew">
        {{ t('Calendar') }}
        <select v-model="form.calendarHref">
          <option v-for="cal in calendars" :key="cal.href" :value="cal.href">
            {{ cal.displayName }}
          </option>
        </select>
      </label>

      <div class="actions">
        <button v-if="!isNew" class="danger" :disabled="saving" @click="handleDelete">
          {{ t('Delete') }}
        </button>
        <span class="spacer" />
        <button :disabled="saving" @click="$emit('close')">{{ t('Cancel') }}</button>
        <button class="primary" :disabled="saving" @click="handleSave">
          {{ saving ? t('Saving…') : t('Save') }}
        </button>
      </div>

      <p v-if="saveError" class="error-msg">{{ saveError }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, computed } from 'vue'
import type { Calendar, CalendarTask } from '@/services/caldav'
import { useI18n } from '@/composables/useI18n'
import { useDialogA11y } from '@/composables/useDialogA11y'

const { t } = useI18n()

const props = defineProps<{
  task?: CalendarTask | null
  calendars: Calendar[]
  activeCalendarHref?: string | null
  /** Parent request in flight: keeps the dialog open and blocks a double submit. */
  saving?: boolean
}>()

const emit = defineEmits<{
  (
    e: 'save',
    task: Omit<CalendarTask, 'uid' | 'calendarHref' | 'etag'> & { calendarHref: string }
  ): void
  (e: 'update', task: CalendarTask): void
  (e: 'delete', task: CalendarTask): void
  (e: 'close'): void
}>()

const isNew = computed(() => !props.task)

// PRIORITY is shown as three buckets (RFC 5545 §3.8.1.9): 1-4 high, 5 medium,
// 6-9 low. The stored value is read back into its bucket on edit, so a task
// with priority 4 edits as "High" and is written back as 1.
function bucketPriority(p: number | undefined): number {
  if (!p || p < 1 || p > 9) return 0
  return p <= 4 ? 1 : p === 5 ? 5 : 9
}

function toLocalDateString(d: Date) {
  return d.toLocaleDateString('sv') // 'sv' locale gives YYYY-MM-DD
}

const form = reactive({
  title: props.task?.title ?? '',
  description: props.task?.description ?? '',
  due: props.task?.due ? toLocalDateString(props.task.due) : '',
  priority: bucketPriority(props.task?.priority),
  // The task's own href only matters while the select is on screen, and the
  // select is `v-if="isNew"`. The update path emits `{ ...props.task, ...fields }`
  // without this field, so an existing task keeps its collection either way.
  // Measured as an equivalent mutant in #151; kept because reading the task
  // first is what the other fields do and the asymmetry would be the surprise.
  calendarHref:
    props.task?.calendarHref ?? props.activeCalendarHref ?? props.calendars[0]?.href ?? ''
})

const saveError = ref<string | null>(null)

function parseDue(): Date | undefined {
  if (!form.due) return undefined
  // A DATE input gives YYYY-MM-DD; parse in local time so it stays the chosen day.
  const [y, m, d] = form.due.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function validate(): boolean {
  saveError.value = null
  if (!form.title.trim()) {
    saveError.value = t('Title is required.')
    return false
  }
  if (isNew.value && !form.calendarHref) {
    saveError.value = t('Please select a calendar.')
    return false
  }
  return true
}

function handleSave() {
  if (!validate()) return
  const fields = {
    title: form.title.trim(),
    description: form.description || undefined,
    due: parseDue(),
    priority: form.priority ? form.priority : undefined
  }
  if (isNew.value) {
    emit('save', {
      ...fields,
      status: 'NEEDS-ACTION',
      percentComplete: 0,
      calendarHref: form.calendarHref
    })
    return
  }
  emit('update', { ...props.task!, ...fields })
}

// Escape, focus trap and focus restore: markup alone cannot express them, and
// this dialog was the only one of the six without them (#245).
const dialogEl = ref<HTMLElement | null>(null)
useDialogA11y(dialogEl, () => emit('close'))

function handleDelete() {
  // The false arm is unreachable: the button that calls this is `v-if="!isNew"`,
  // and `isNew` is `!props.task`. Measured (#244) and kept because the type
  // requires it - `emit('delete', props.task)` with the optional prop is
  // `error TS2769: No overload matches this call`, since the event is declared
  // as taking a CalendarTask and not an undefined.
  if (props.task) emit('delete', props.task)
}
</script>

<style scoped>
.task-dialog-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 1rem;
  overflow-y: auto;
  z-index: 1000;
}

.task-dialog {
  background: var(--oc-role-surface, #fff);
  color: var(--oc-role-on-surface, #1a1a1a);
  border: 1px solid var(--oc-role-outline-variant, #ddd);
  border-radius: 8px;
  padding: 1.5rem;
  width: 480px;
  max-width: 95vw;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  box-shadow: 0 4px 32px rgba(0, 0, 0, 0.35);
  margin: auto;
}

h2 {
  margin: 0;
  font-size: 1.2rem;
  color: inherit;
}

label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--oc-role-on-surface-variant, #666);
}

input[type='text'],
input[type='date'],
select,
textarea {
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  border-radius: 4px;
  font-size: 0.95rem;
  font-family: inherit;
  background: var(--oc-role-surface-container-high, #f5f5f5);
  color: var(--oc-role-on-surface, #1a1a1a);
}

input[type='text']:focus,
input[type='date']:focus,
select:focus,
textarea:focus {
  outline: none;
  border-color: var(--oc-role-primary, #0082c9);
  box-shadow: 0 0 0 2px rgba(0, 130, 201, 0.25);
}

textarea {
  resize: vertical;
}

.date-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-top: 0.5rem;
}

.spacer {
  flex: 1;
}

button {
  padding: 0.4rem 0.8rem;
  border-radius: 4px;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  background: var(--oc-role-surface-container-high, #f5f5f5);
  color: var(--oc-role-on-surface, #1a1a1a);
  cursor: pointer;
}

button.primary {
  background: var(--oc-role-primary, #0082c9);
  color: var(--oc-role-on-primary, #fff);
  border-color: transparent;
}

button.danger {
  color: var(--oc-role-error, #c00);
}

button:disabled {
  opacity: 0.6;
  cursor: default;
}

.error-msg {
  color: var(--oc-role-error, #c00);
  font-size: 0.8rem;
}
</style>
