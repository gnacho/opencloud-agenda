<template>
  <div class="event-dialog-overlay" @click.self="$emit('close')">
    <div ref="dialogEl" class="event-dialog" role="dialog" aria-modal="true" :aria-label="isNew ? t('New Event') : t('Edit Event')">
      <h2>{{ isNew ? t('New Event') : t('Edit Event') }}</h2>

      <label>
        {{ t('Title') }}
        <input v-model="form.title" type="text" :placeholder="t('Event title')" autofocus />
      </label>

      <label class="row">
        <input v-model="form.allDay" type="checkbox" />
        {{ t('All day') }}
      </label>

      <div class="date-row">
        <label>
          {{ t('Start') }}
          <input v-if="form.allDay" v-model="form.startDate" type="date" />
          <input v-else v-model="form.startDateTime" type="datetime-local" />
        </label>
        <label>
          {{ t('End') }}
          <input v-if="form.allDay" v-model="form.endDate" type="date" />
          <input v-else v-model="form.endDateTime" type="datetime-local" />
        </label>
      </div>

      <label>
        {{ t('Location') }}
        <input v-model="form.location" type="text" :placeholder="t('Location')" />
      </label>

      <label>
        {{ t('Description') }}
        <textarea v-model="form.description" rows="3" :placeholder="t('Description')" />
      </label>

      <!-- Repeat — always editable; note shown when editing a recurring series -->
      <p v-if="event?.seriesUid" class="series-note">{{ t('This event repeats. Saving asks which events the change applies to.') }}</p>

      <p v-if="unmodelledParts.length" class="series-note">
        {{ t('This repetition rule cannot be shown in full here. It is kept as it is unless you change the repetition below.') }}
      </p>

      <label>
        {{ t('Repeat') }}
        <select v-model="form.repeatFreq" @change="markRecurrenceEdited">
          <option value="NONE">{{ t('None') }}</option>
          <option value="DAILY">{{ t('Daily') }}</option>
          <option value="WEEKLY">{{ t('Weekly') }}</option>
          <option value="MONTHLY">{{ t('Monthly') }}</option>
          <option value="YEARLY">{{ t('Yearly') }}</option>
        </select>
      </label>

      <label v-if="form.repeatFreq !== 'NONE'" class="row repeat-interval">
        {{ t('Every') }}
        <input type="number" v-model.number="form.repeatInterval" min="1" max="99" class="count-input" @change="markRecurrenceEdited" />
        {{ intervalUnitLabel }}
      </label>

      <div v-if="form.repeatFreq === 'MONTHLY'" class="repeat-monthly">
        <label class="row">
          <input type="radio" v-model="form.monthlyType" value="DAYOFMONTH" @change="markRecurrenceEdited" />
          {{ t('On day') }} {{ autoMonthDay }}
        </label>
        <label class="row">
          <input type="radio" v-model="form.monthlyType" value="NTHWEEKDAY" @change="markRecurrenceEdited" />
          {{ t('On the') }} {{ autoNthWeekdayLabel }}
        </label>
      </div>

      <div v-if="form.repeatFreq === 'WEEKLY'" class="repeat-days">
        <label v-for="(label, day) in weekDayLabels" :key="day" class="day-label">
          <input type="checkbox" :value="day" v-model="form.repeatDays" @change="markRecurrenceEdited" />
          {{ label }}
        </label>
      </div>

      <div v-if="form.repeatFreq !== 'NONE'" class="repeat-end">
        <label>
          {{ t('End') }}
          <select v-model="form.repeatEndType" @change="markRecurrenceEdited">
            <option value="NEVER">{{ t('Never') }}</option>
            <option value="COUNT">{{ t('After') }}</option>
            <option value="UNTIL">{{ t('Until') }}</option>
          </select>
        </label>
        <label v-if="form.repeatEndType === 'COUNT'" class="row">
          <input type="number" v-model.number="form.repeatCount" min="1" max="999" class="count-input" @change="markRecurrenceEdited" />
          {{ t('times') }}
        </label>
        <input v-if="form.repeatEndType === 'UNTIL'" type="date" v-model="form.repeatUntil" @change="markRecurrenceEdited" />
      </div>

      <!-- Reminder - hidden when editing a recurring series: the series edit
           paths do not carry a reminder field, so a change here would be
           silently dropped. -->
      <label v-if="!isSeriesEvent">
        {{ t('Reminder') }}
        <select v-model="form.reminder">
          <option value="none">{{ t('No reminder') }}</option>
          <option value="0">{{ t('At event time') }}</option>
          <option value="10">{{ t('10 minutes before') }}</option>
          <option value="60">{{ t('1 hour before') }}</option>
          <option value="1440">{{ t('1 day before') }}</option>
          <!-- The stored alarm does not match a preset: show it as present but
               not editable here, instead of falsely offering "No reminder". -->
          <option v-if="form.reminder === 'foreign'" value="foreign" disabled>
            {{ t('Reminder not editable here') }}
          </option>
        </select>
      </label>

      <label>
        {{ t('Calendar') }}
        <select v-model="form.calendarHref">
          <option v-for="cal in calendars" :key="cal.href" :value="cal.href">
            {{ cal.displayName }}
          </option>
        </select>
      </label>

      <ScopeDialog
        v-if="scopeMode"
        :title="scopeTitle"
        :question="scopeQuestion"
        :options="scopeOptions"
        :confirm-label="scopeConfirm"
        :busy="saving"
        @confirm="onScope"
        @cancel="scopeMode = null"
      />

      <div v-if="!scopeMode" class="actions">
        <template v-if="!isNew">
          <button
            v-if="!event?.seriesUid"
            class="danger"
            :disabled="saving"
            @click="handleDelete"
          >{{ t('Delete') }}</button>
          <button
            v-else
            class="danger"
            :disabled="saving"
            @click="scopeMode = 'delete'"
          >{{ t('Delete') }}</button>
        </template>
        <span class="spacer" />
        <button :disabled="saving" @click="$emit('close')">{{ t('Cancel') }}</button>
        <button class="primary" :disabled="saving" @click="handleSave">{{ saving ? t('Saving…') : t('Save') }}</button>
      </div>

      <p v-if="saveError" class="error-msg">{{ saveError }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, computed, watch } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import { newEventHref } from '@/services/caldav'
import ScopeDialog from './ScopeDialog.vue'
import type { Calendar, CalendarEvent } from '@/services/caldav'
import { useI18n } from '@/composables/useI18n'
import { useDialogA11y } from '@/composables/useDialogA11y'
import {
  DAY_NAMES,
  getNthWeekday,
  parseRrule,
  buildRrule as buildRruleUtil,
  resolveRrule,
  unmodelledRruleParts,
} from '@/utils/rrule'
import { findCalendarByHref } from '@/utils/calendarMatch'
import type { RepeatFreq, RepeatEnd } from '@/utils/rrule'
import { addDays } from '@/utils/eventFormat'
import { parseFormDates, validateFormDates } from '@/utils/eventForm'

const { t } = useI18n()

const props = defineProps<{
  event?: CalendarEvent | null
  defaultStart?: Date
  defaultEnd?: Date
  defaultAllDay?: boolean
  calendars: Calendar[]
  activeCalendarHref?: string | null
  /** Parent request in flight: keeps the dialog open and blocks a double submit. */
  saving?: boolean
}>()

const emit = defineEmits<{
  (e: 'save', event: Omit<CalendarEvent, 'uid' | 'calendarHref' | 'etag'> & { calendarHref: string }): void
  (e: 'update', event: CalendarEvent): void
  (e: 'update-instance', event: CalendarEvent): void
  (e: 'update-following', event: CalendarEvent): void
  (e: 'delete', event: CalendarEvent): void
  (e: 'delete-occurrence', event: CalendarEvent): void
  (e: 'delete-following', event: CalendarEvent): void
  (e: 'close'): void
}>()

const isNew = computed(() => !props.event)
// Which scope question is open, if any. It is per dialog: opening another
// event must not inherit it.
const scopeMode = ref<'save' | 'delete' | null>(null)
watch(() => props.event, () => { scopeMode.value = null })

const scopeOptions = computed(() => [
  { id: 'this', label: t('This event'), hint: t('Only this event changes. The rest of the series stays as it is.') },
  { id: 'following', label: t('This and following events'), hint: t('This event and the ones after it change. The earlier ones stay.') },
  { id: 'all', label: t('All events'), hint: t('The whole series changes, earlier events included.') },
])
const scopeTitle = computed(() => scopeMode.value === 'delete' ? t('Delete events') : t('Save changes'))
const scopeQuestion = computed(() => scopeMode.value === 'delete'
  ? t('Which events do you want to delete?')
  : t('Which events should the change apply to?'))
const scopeConfirm = computed(() => scopeMode.value === 'delete' ? t('Delete') : t('Save'))

function onScope(id: string) {
  const mode = scopeMode.value
  scopeMode.value = null
  if (mode === 'delete') {
    if (id === 'this') handleDeleteOccurrence()
    else if (id === 'following') handleDeleteFollowing()
    else handleDelete()
    return
  }
  saveWithScope(id as 'this' | 'following' | 'all')
}
const isSeriesEvent = computed(() => !isNew.value && !!props.event?.seriesUid)

const weekDayLabels: Record<string, string> = {
  MO: t('Mo'), TU: t('Tu'), WE: t('We'), TH: t('Th'),
  FR: t('Fr'), SA: t('Sa'), SU: t('Su'),
}

const DAY_LABELS: Record<string, string> = {
  SU: t('Sun'), MO: t('Mon'), TU: t('Tue'), WE: t('Wed'),
  TH: t('Thu'), FR: t('Fri'), SA: t('Sat'),
}
const ORDINALS = [t('1st'), t('2nd'), t('3rd'), t('4th')]

function nthWeekdayLabel(byday: string): string {
  const m = byday.match(/^(-?\d+)([A-Z]{2})$/)
  if (!m) return byday
  const n = parseInt(m[1])
  const day = DAY_LABELS[m[2]] ?? m[2]
  const ord = n === -1 ? t('Last') : (ORDINALS[n - 1] ?? `${n}.`)
  return `${ord} ${day}`
}

const saveError = ref<string | null>(null)

function toLocalDateString(d: Date) {
  return d.toLocaleDateString('sv') // 'sv' locale gives YYYY-MM-DD
}
function toLocalDateTimeString(d: Date) {
  return d.toLocaleDateString('sv') + 'T' + d.toTimeString().slice(0, 5)
}

const defaultStart = props.defaultStart ?? new Date()
const defaultEnd = props.defaultEnd ?? new Date(defaultStart.getTime() + 60 * 60 * 1000)
const defaultCalHref =
  props.event?.calendarHref
    ? findCalendarByHref(props.calendars, props.event!.calendarHref)?.href ?? props.activeCalendarHref ?? props.calendars[0]?.href ?? ''
    : props.activeCalendarHref ?? props.calendars[0]?.href ?? ''

// For all-day events, iCal DTEND is exclusive (= last day + 1).
// Show the inclusive last day in the dialog; add 1 day back when saving.
function allDayEndForDisplay(d: Date): Date {
  return addDays(d, -1)
}

const parsedRrule = props.event?.rrule ? parseRrule(props.event.rrule) : null

// The reminder select value: a preset offset in minutes, 'none' for no
// reminder, or 'foreign' when the stored alarm is not editable here.
function initialReminder(): string {
  if (props.event?.reminderMinutes !== undefined) return String(props.event.reminderMinutes)
  if (props.event?.foreignAlarm) return 'foreign'
  return 'none'
}

const form = reactive({
  title: props.event?.title ?? '',
  allDay: props.event?.allDay ?? props.defaultAllDay ?? false,
  startDate: toLocalDateString(props.event?.start ?? defaultStart),
  endDate: toLocalDateString(
    props.event?.allDay
      ? allDayEndForDisplay(props.event.end)
      : (props.event?.end ?? defaultEnd),
  ),
  startDateTime: toLocalDateTimeString(props.event?.start ?? defaultStart),
  endDateTime: toLocalDateTimeString(props.event?.end ?? defaultEnd),
  location: props.event?.location ?? '',
  description: props.event?.description ?? '',
  calendarHref: defaultCalHref,
  repeatFreq: (parsedRrule?.freq ?? 'NONE') as RepeatFreq,
  repeatInterval: parsedRrule?.interval ?? 1,
  repeatDays: parsedRrule?.days ?? [] as string[],
  monthlyType: (parsedRrule?.monthlyType ?? 'DAYOFMONTH') as 'DAYOFMONTH' | 'NTHWEEKDAY',
  monthlyByday: parsedRrule?.monthlyByday ?? '',
  repeatEndType: (parsedRrule?.endType ?? 'NEVER') as RepeatEnd,
  repeatCount: parsedRrule?.count ?? 10,
  repeatUntil: parsedRrule?.until ?? '',
  reminder: initialReminder(),
})

// Auto-compute Nth weekday from start date (used as default for monthly NTHWEEKDAY)
const startDateForCalc = computed(() =>
  new Date(form.allDay ? form.startDate + 'T00:00:00' : form.startDateTime)
)
const autoNthWeekday = computed(() => getNthWeekday(startDateForCalc.value))
const autoNthWeekdayLabel = computed(() => nthWeekdayLabel(autoNthWeekday.value))
const autoMonthDay = computed(() => startDateForCalc.value.getDate())

const INTERVAL_UNITS: Record<string, string> = {
  DAILY: t('day(s)'), WEEKLY: t('week(s)'), MONTHLY: t('month(s)'), YEARLY: t('year(s)'),
}
const intervalUnitLabel = computed(() => INTERVAL_UNITS[form.repeatFreq] ?? '')

// Set by the recurrence controls themselves, not derived from the form state:
// changing the start date legitimately rebuilds a monthly "2nd Tuesday" rule,
// but it must not be read as the user rewriting the recurrence.
const recurrenceEdited = ref(false)
function markRecurrenceEdited() {
  recurrenceEdited.value = true
}

const unmodelledParts = computed(() =>
  props.event?.rrule ? unmodelledRruleParts(props.event.rrule) : [],
)

function buildRrule(): string | undefined {
  return buildRruleUtil({
    freq: form.repeatFreq,
    interval: form.repeatInterval >= 1 ? form.repeatInterval : 1,
    days: form.repeatDays,
    monthlyType: form.monthlyType,
    monthlyByday: form.monthlyByday,
    endType: form.repeatEndType,
    count: form.repeatCount,
    until: form.repeatUntil,
    startDate: startDateForCalc.value,
    allDay: form.allDay,
  })
}

// What actually gets written: the rule as it came from the server when the
// user did not touch the recurrence and the form cannot express it.
function rruleForSave(): string | undefined {
  return resolveRrule({
    original: props.event?.rrule,
    rebuilt: buildRrule(),
    recurrenceEdited: recurrenceEdited.value,
  })
}

function parseDates() {
  return parseFormDates(form)
}

function validateForm(): { start: Date; end: Date } | null {
  saveError.value = null
  if (!form.title.trim()) { saveError.value = t('Title is required.'); return null }
  const { start, end } = parseDates()
  // Checks validity, not just the order: an empty field yields an Invalid Date,
  // which compares false against everything and used to reach the ICS builder.
  const dateError = validateFormDates(start, end)
  if (dateError) { saveError.value = t(dateError); return null }
  if (!form.calendarHref) { saveError.value = t('Please select a calendar.'); return null }
  return { start, end }
}

// Map the select value back to the model fields the CalDAV layer writes.
function reminderMinutesValue(): number | undefined {
  return form.reminder === 'none' || form.reminder === 'foreign'
    ? undefined
    : Number(form.reminder)
}

function foreignAlarmValue(): boolean | undefined {
  return form.reminder === 'foreign' ? true : undefined
}

function buildUpdatedEvent(start: Date, end: Date): CalendarEvent | null {
  // Compute the target calendarHref: if the user picked a different calendar,
  // build a new .ics URL in that collection. The file name is a fresh UUID —
  // the UID comes from the stored ICS and must not end up in the path.
  const currentCal = findCalendarByHref(props.calendars, props.event!.calendarHref)
  const calendarChanged = form.calendarHref !== currentCal?.href

  if (calendarChanged && props.event!.seriesUid) {
    saveError.value = t('Moving recurring events between calendars is not supported.')
    return null
  }

  const newCalendarHref = calendarChanged
    ? newEventHref(form.calendarHref, uuidv4())
    : props.event!.calendarHref

  return {
    ...props.event!,
    title: form.title.trim(),
    start,
    end,
    allDay: form.allDay,
    location: form.location || undefined,
    description: form.description || undefined,
    calendarHref: newCalendarHref,
    rrule: rruleForSave(),
    reminderMinutes: reminderMinutesValue(),
    foreignAlarm: foreignAlarmValue(),
  }
}

function handleSave() {
  const dates = validateForm()
  if (!dates) return

  if (isNew.value) {
    emit('save', {
      title: form.title.trim(),
      start: dates.start,
      end: dates.end,
      allDay: form.allDay,
      location: form.location || undefined,
      description: form.description || undefined,
      calendarHref: form.calendarHref,
      rrule: rruleForSave(),
      reminderMinutes: reminderMinutesValue(),
    })
    return
  }

  // An event of a series needs a scope before anything is written.
  if (isSeriesEvent.value) {
    scopeMode.value = 'save'
    return
  }
  const updated = buildUpdatedEvent(dates.start, dates.end)
  if (updated) emit('update', updated)
}

function saveWithScope(scope: 'this' | 'following' | 'all') {
  const dates = validateForm()
  if (!dates) return
  const updated = buildUpdatedEvent(dates.start, dates.end)
  if (!updated) return
  if (scope === 'this') emit('update-instance', updated)
  else if (scope === 'following') emit('update-following', updated)
  else emit('update', updated)
}

function handleDelete() {
  if (props.event) emit('delete', props.event)
}

function handleDeleteOccurrence() {
  if (props.event) emit('delete-occurrence', props.event)
}

function handleDeleteFollowing() {
  if (props.event) emit('delete-following', props.event)
}

// Escape, focus trap and focus restore: markup alone cannot express them.
const dialogEl = ref<HTMLElement | null>(null)
useDialogA11y(dialogEl, () => emit('close'))
</script>

<style scoped>
.event-dialog-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  /* flex-start plus margin:auto on the dialog: centred when it fits, scrollable
     from the top when it does not, instead of being cut at both ends. */
  align-items: flex-start;
  justify-content: center;
  padding: 1rem;
  overflow-y: auto;
  z-index: 1000;
}

.event-dialog {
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

label.row {
  flex-direction: row;
  align-items: center;
  gap: 0.5rem;
}

input[type='text'],
input[type='date'],
input[type='datetime-local'],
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
input[type='datetime-local']:focus,
select:focus,
textarea:focus {
  outline: none;
  border-color: var(--oc-role-primary, #0082c9);
  box-shadow: 0 0 0 2px rgba(0, 130, 201, 0.25);
}

/* color-scheme is inherited from .calendar-view, where it is derived from the
   OpenCloud theme — `light dark` here would hand the choice back to the OS. */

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

.event-dialog {
  margin: auto;
}
</style>
