<template>
  <div class="tasks-view">
    <UpdateBanner />
    <aside class="sidebar">
      <div class="sidebar-header">
        <span class="sidebar-title">{{ t('Tasks') }}</span>
        <button
          class="btn-reload"
          :class="{ spinning: busy }"
          :title="t('Refresh')"
          @click="reload"
        >
          ↻
        </button>
        <button class="btn-new-event" :disabled="!activeTaskCalendarHref" @click="openNewTask()">
          {{ t('+ New') }}
        </button>
      </div>

      <ViewSwitcher active="tasks" />

      <div class="calendars-header">
        <span class="calendars-label">{{ t('Calendars') }}</span>
      </div>

      <ul class="calendar-list">
        <li
          v-for="cal in taskCalendars"
          :key="cal.href"
          :class="{ active: activeTaskCalendarHref === cal.href }"
          @click="activeTaskCalendarHref = cal.href"
        >
          <input
            type="checkbox"
            :checked="!hiddenCalendars.has(cal.href)"
            @click.stop="toggleCalendar(cal.href)"
          />
          <span class="cal-dot" :style="{ backgroundColor: cal.color ?? '#0082c9' }" />
          <span class="cal-name">{{ cal.displayName }}</span>
        </li>
      </ul>

      <p v-if="error" class="error-msg">{{ error }}</p>
    </aside>

    <main class="tasks-main">
      <p v-if="failure" class="failure" role="alert">
        {{ failure }}
        <button type="button" class="failure-dismiss" :title="t('Close')" @click="failure = null">
          ×
        </button>
      </p>
      <div
        v-if="tasksLoading && !tasks.length"
        class="loading-overlay"
        role="progressbar"
        :aria-label="t('Loading…')"
      >
        <div class="spinner" />
      </div>

      <p v-if="!taskCalendars.length && !tasksLoading" class="empty-state">
        {{ t('No task calendars') }}
      </p>
      <p v-else-if="!tasksLoading && !visibleTasks.length" class="empty-state">
        {{ t('No tasks') }}
      </p>

      <ul v-else class="task-list">
        <li
          v-for="task in visibleTasks"
          :key="task.uid"
          :class="{ done: task.status === 'COMPLETED' }"
        >
          <input
            type="checkbox"
            :checked="task.status === 'COMPLETED'"
            :title="
              task.status === 'COMPLETED' ? t('Mark as not completed') : t('Mark as completed')
            "
            @change="onToggle(task)"
          />
          <span class="task-title">{{ task.title }}</span>
          <span v-if="task.priority" class="task-priority">{{ priorityLabel(task.priority) }}</span>
          <span v-if="task.due" class="task-due">{{ formatDue(task.due) }}</span>
          <button class="task-btn" :title="t('Edit Task')" @click="openEditTask(task)">✎</button>
          <button class="task-btn danger" :title="t('Delete')" @click="removeTask(task)">×</button>
        </li>
      </ul>
    </main>

    <TaskDialog
      v-if="dialogOpen"
      :task="editingTask"
      :calendars="taskCalendars"
      :active-calendar-href="activeTaskCalendarHref"
      :saving="saving"
      @save="handleCreate"
      @update="handleUpdate"
      @delete="handleDelete"
      @close="dialogOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import UpdateBanner from '@/components/UpdateBanner.vue'
import TaskDialog from '@/components/TaskDialog.vue'
import ViewSwitcher from '@/components/ViewSwitcher.vue'
import { useCalendar } from '@/composables/useCalendar'
import { useI18n } from '@/composables/useI18n'
import { findCalendarByHref } from '@/utils/calendarMatch'
import type { CalendarTask } from '@/services/caldav'

const { t, localeTag } = useI18n()

const {
  loading,
  tasksLoading,
  error,
  calendars,
  tasks,
  activeTaskCalendarHref,
  hiddenCalendars,
  toggleCalendar,
  loadCalendars,
  loadTasks,
  createTask,
  updateTask,
  toggleTaskCompletion,
  deleteTask
} = useCalendar()

const busy = computed(() => loading.value || tasksLoading.value)

// Only collections that announce VTODO are listed here; a plain events calendar
// has no task list to show.
const taskCalendars = computed(() => calendars.value.filter((c) => c.supportsTasks === true))

const visibleTasks = computed(() => {
  return [...tasks.value]
    .filter((task) => {
      const cal = findCalendarByHref(taskCalendars.value, task.calendarHref)
      return cal ? !hiddenCalendars.value.has(cal.href) : true
    })
    .sort((a, b) => {
      const aDone = a.status === 'COMPLETED'
      const bDone = b.status === 'COMPLETED'
      // Incomplete first, then by due date (none last), then by title.
      if (aDone !== bDone) return aDone ? 1 : -1
      const ad = a.due?.getTime() ?? Number.POSITIVE_INFINITY
      const bd = b.due?.getTime() ?? Number.POSITIVE_INFINITY
      return ad - bd || a.title.localeCompare(b.title)
    })
})

function formatDue(d: Date): string {
  return new Intl.DateTimeFormat(localeTag(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(d)
}

function priorityLabel(p: number): string {
  if (p <= 4) return t('High')
  if (p === 5) return t('Medium')
  return t('Low')
}

const dialogOpen = ref(false)
const saving = ref(false)

/**
 * The last failure, shown in the page instead of thrown at a native alert().
 * An alert() cannot be read by a screen reader without stealing the focus, it
 * cannot be styled, and it cannot be dismissed with the keyboard on every
 * platform; a live region says the same thing where the user is already
 * looking. Same reasoning as the event view.
 */
const failure = ref<string | null>(null)

function reportFailure(e: unknown) {
  failure.value = e instanceof Error ? e.message : String(e)
}
const editingTask = ref<CalendarTask | null>(null)

function openNewTask() {
  editingTask.value = null
  dialogOpen.value = true
}

function openEditTask(task: CalendarTask) {
  editingTask.value = task
  dialogOpen.value = true
}

async function handleCreate(
  partial: Omit<CalendarTask, 'uid' | 'calendarHref' | 'etag'> & { calendarHref: string }
) {
  failure.value = null
  saving.value = true
  try {
    await createTask(partial, partial.calendarHref)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportFailure(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdate(task: CalendarTask) {
  failure.value = null
  saving.value = true
  try {
    await updateTask(task)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportFailure(e)
  } finally {
    saving.value = false
  }
}

async function handleDelete(task: CalendarTask) {
  failure.value = null
  saving.value = true
  try {
    await deleteTask(task)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportFailure(e)
  } finally {
    saving.value = false
  }
}

async function onToggle(task: CalendarTask) {
  failure.value = null
  try {
    await toggleTaskCompletion(task)
  } catch (e: unknown) {
    reportFailure(e)
  }
}

async function removeTask(task: CalendarTask) {
  await handleDelete(task)
}

async function reload() {
  await loadCalendars()
  await loadTasks()
}

// Reload tasks when the calendar list changes (reload, or a new collection).
watch(calendars, () => {
  loadTasks()
})
</script>

<style scoped>
.tasks-view {
  display: flex;
  height: 100%;
  overflow: hidden;
}

/* ---- Sidebar ---- */
.sidebar {
  width: 220px;
  min-width: 180px;
  border-right: 1px solid var(--oc-role-outline-variant);
  display: flex;
  flex-direction: column;
  padding: 1rem 0.75rem;
  gap: 0.5rem;
  background: var(--oc-role-surface-container-high);
}

.sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.5rem;
}

.sidebar-title {
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--oc-role-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.btn-reload {
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--oc-role-on-surface-variant);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}

.btn-reload.spinning {
  animation: spin 0.7s linear infinite;
}

.btn-new-event {
  padding: 0.25rem 0.6rem;
  border-radius: 4px;
  border: none;
  background: var(--oc-role-primary);
  color: var(--oc-role-on-primary, #fff);
  cursor: pointer;
  font-size: 0.85rem;
}

.btn-new-event:disabled {
  opacity: 0.5;
  cursor: default;
}

.calendars-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 0.75rem;
}

.calendars-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--oc-role-on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.calendar-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.calendar-list li {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.9rem;
  color: var(--oc-role-on-surface);
}

.calendar-list li:hover,
.calendar-list li.active {
  background: var(--oc-role-surface);
}

.cal-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: inset 0 0 0 1px var(--oc-role-outline-variant, #d0d0d0);
}

.cal-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.error-msg {
  color: var(--oc-role-error);
  font-size: 0.8rem;
}

/* ---- Main area ---- */
.failure {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0 0 0.75rem;
  padding: 0.5rem 0.75rem;
  border-radius: 6px;
  background: var(--oc-color-swatch-danger-muted, #fdecea);
  color: var(--oc-color-swatch-danger-default, #a4252c);
}

.failure-dismiss {
  margin-left: auto;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
  font-size: 1.1rem;
  line-height: 1;
}

.tasks-main {
  position: relative;
  flex: 1;
  min-width: 0;
  padding: 1rem;
  overflow-y: auto;
}

.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  pointer-events: none;
}

.spinner {
  width: 40px;
  height: 40px;
  border: 3px solid var(--oc-role-outline-variant, #d0d0d0);
  border-top-color: var(--oc-role-primary, #0082c9);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.empty-state {
  color: var(--oc-role-on-surface-variant);
  font-size: 0.9rem;
  padding: 1rem 0.25rem;
}

/* ---- Task list ---- */
.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-width: 720px;
}

.task-list li {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--oc-role-outline-variant, #e0e0e0);
  background: var(--oc-role-surface, #fff);
}

.task-list li:hover {
  background: var(--oc-role-surface-container-high, #f5f5f5);
}

.task-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--oc-role-on-surface);
}

.task-list li.done .task-title {
  text-decoration: line-through;
  opacity: 0.6;
}

.task-priority {
  font-size: 0.72rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--oc-role-primary, #0082c9);
}

.task-due {
  font-size: 0.8rem;
  color: var(--oc-role-on-surface-variant);
  white-space: nowrap;
}

.task-btn {
  background: none;
  border: none;
  color: var(--oc-role-on-surface-variant);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
  padding: 0 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.task-list li:hover .task-btn {
  opacity: 1;
}

.task-btn.danger:hover {
  color: var(--oc-role-error, #c00);
}
</style>
