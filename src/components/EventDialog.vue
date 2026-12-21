<template>
  <div class="event-dialog-overlay" @click.self="$emit('close')">
    <div
      ref="dialogEl"
      class="event-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="isNew ? t('New Event') : t('Edit Event')"
    >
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

      <!-- Organizer: read-only. The app has no calendar-user-address of its own
           (the server exposes none), so it cannot authoritatively set or edit it. -->
      <p v-if="organizer" class="organizer">
        <span class="muted">{{ t('Organizer') }}:</span>
        {{ organizer.cn ?? displayEmail(organizer.email) }}
        <span v-if="organizer.cn" class="muted">&lt;{{ displayEmail(organizer.email) }}&gt;</span>
      </p>

      <!-- Guests / attendees: the list is edited locally. This app implements
           no CalDAV scheduling (RFC 6638), so nothing is ever sent to them,
           whatever the server happens to support. -->
      <div class="attendees">
        <span class="muted">{{ t('Guests') }}</span>
        <div v-for="(att, i) in form.attendees" :key="i" class="attendee-row">
          <input
            v-model="att.email"
            type="text"
            :placeholder="t('Email address')"
            :disabled="attendeesReadonly"
          />
          <span v-if="att.cn" class="attendee-badge">{{ att.cn }}</span>
          <span v-if="att.partstat" class="attendee-badge">{{ partstatLabel(att.partstat) }}</span>
          <span v-if="att.role" class="attendee-badge">{{ roleLabel(att.role) }}</span>
          <span v-if="att.rsvp" class="attendee-badge">RSVP</span>
          <span v-if="att.cutype && att.cutype !== 'INDIVIDUAL'" class="attendee-badge">{{
            att.cutype
          }}</span>
          <button
            v-if="!attendeesReadonly"
            type="button"
            class="btn-attendee-remove"
            :title="t('Remove')"
            @click="removeAttendee(i)"
          >
            ×
          </button>
        </div>
        <button
          v-if="!attendeesReadonly"
          type="button"
          class="btn-add-attendee"
          @click="addAttendee()"
        >
          + {{ t('Add guest') }}
        </button>
        <p v-if="form.attendees.length" class="scheduling-note">
          {{
            t(
              'Guests are saved with the event. No invitation is sent, because this app does not implement calendar scheduling.'
            )
          }}
        </p>
      </div>

      <!-- Repeat - always editable; note shown when editing a recurring series -->
      <p v-if="event?.seriesUid" class="series-note">
        {{ t('This event repeats. Saving asks which events the change applies to.') }}
      </p>

      <p v-if="unmodelledParts.length" class="series-note">
        {{
          t(
            'This repetition rule cannot be shown in full here. It is kept as it is unless you change the repetition below.'
          )
        }}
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
        <input
          v-model.number="form.repeatInterval"
          type="number"
          min="1"
          max="99"
          class="count-input"
          @change="markRecurrenceEdited"
        />
        {{ intervalUnitLabel }}
      </label>

      <div v-if="form.repeatFreq === 'MONTHLY'" class="repeat-monthly">
        <label class="row">
          <input
            v-model="form.monthlyType"
            type="radio"
            value="DAYOFMONTH"
            @change="markRecurrenceEdited"
          />
          {{ t('On day') }} {{ autoMonthDay }}
        </label>
        <label class="row">
          <input
            v-model="form.monthlyType"
            type="radio"
            value="NTHWEEKDAY"
            @change="markRecurrenceEdited"
          />
          {{ t('On the') }} {{ autoNthWeekdayLabel }}
        </label>
      </div>

      <div v-if="form.repeatFreq === 'WEEKLY'" class="repeat-days">
        <label v-for="(label, day) in weekDayLabels" :key="day" class="day-label">
          <input
            v-model="form.repeatDays"
            type="checkbox"
            :value="day"
            @change="markRecurrenceEdited"
          />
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
          <input
            v-model.number="form.repeatCount"
            type="number"
            min="1"
            max="999"
            class="count-input"
            @change="markRecurrenceEdited"
          />
          {{ t('times') }}
        </label>
        <input
          v-if="form.repeatEndType === 'UNTIL'"
          v-model="form.repeatUntil"
          type="date"
          @change="markRecurrenceEdited"
        />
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
          <button v-if="!event?.seriesUid" class="danger" :disabled="saving" @click="handleDelete">
            {{ t('Delete') }}
          </button>
          <button v-else class="danger" :disabled="saving" @click="scopeMode = 'delete'">
            {{ t('Delete') }}
          </button>
        </template>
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
import { reactive, ref, computed, watch } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import { newEventHref, displayEmail, normalizeEmail } from '@/services/caldav'
import ScopeDialog from './ScopeDialog.vue'
import type { Calendar, CalendarEvent, Attendee } from '@/services/caldav'
import { useI18n } from '@/composables/useI18n'
import { useDialogA11y } from '@/composables/useDialogA11y'
import {
  getNthWeekday,
  parseRrule,
  buildRrule as buildRruleUtil,
  resolveRrule,
  unmodelledRruleParts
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
  (
    e: 'save',
    event: Omit<CalendarEvent, 'uid' | 'calendarHref' | 'etag'> & { calendarHref: string }
  ): void
  (e: 'update', event: CalendarEvent): void
  (e: 'update-instance', event: CalendarEvent): void
  (e: 'update-following', event: CalendarEvent): void
  (e: 'delete', event: CalendarEvent): void
  (e: 'delete-occurrence', event: CalendarEvent): void
  (e: 'delete-following', event: CalendarEvent): void
  (e: 'close'): void
}>()

const isNew = computed(() => !props.event)

// Organizer is shown but never edited (see template comment).
const organizer = computed(() => props.event?.organizer ?? null)

const PARTSTAT_LABELS: Record<string, string> = {
  'NEEDS-ACTION': t('Needs action'),
  ACCEPTED: t('Accepted'),
  DECLINED: t('Declined'),
  TENTATIVE: t('Tentative'),
  DELEGATED: t('Delegated')
}
const ROLE_LABELS: Record<string, string> = {
  CHAIR: t('Chair'),
  'REQ-PARTICIPANT': t('Required'),
  'OPT-PARTICIPANT': t('Optional'),
  'NON-PARTICIPANT': t('Non-participant')
}
function partstatLabel(partstat: string): string {
  return PARTSTAT_LABELS[partstat] ?? partstat
}
function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role
}

function addAttendee() {
  form.attendees.push({ email: '' })
}
function removeAttendee(index: number) {
  form.attendees.splice(index, 1)
}

// Bare addresses from the inputs back into CAL-ADDRESS URIs, dropping anything
// left empty. Only the address is user-owned; the remaining fields pass through.
function normalizedAttendees(): Attendee[] {
  return form.attendees
    .map((a) => ({ ...a, email: normalizeEmail(a.email) }))
    .filter((a) => a.email && a.email !== 'mailto:')
}
// Which scope question is open, if any. It is per dialog: opening another
// event must not inherit it.
const scopeMode = ref<'save' | 'delete' | null>(null)
watch(
  () => props.event,
  () => {
    scopeMode.value = null
  }
)

// The hints say what each answer does, so they follow the mode the way the
// title and the question below already do. Deleting a series with a hint that
// says it "changes" never names what is about to happen (#105).
const scopeOptions = computed(() => {
  const deleting = scopeMode.value === 'delete'
  return [
    {
      id: 'this',
      label: t('This event'),
      hint: deleting
        ? t('Only this event is deleted. The rest of the series stays.')
        : t('Only this event changes. The rest of the series stays as it is.')
    },
    {
      id: 'following',
      label: t('This and following events'),
      hint: deleting
        ? t('This event and the ones after it are deleted. The earlier ones stay.')
        : t('This event and the ones after it change. The earlier ones stay.')
    },
    {
      id: 'all',
      label: t('All events'),
      hint: deleting
        ? t('The whole series is deleted, earlier events included.')
        : t('The whole series changes, earlier events included.')
    }
  ]
})
const scopeTitle = computed(() =>
  scopeMode.value === 'delete' ? t('Delete events') : t('Save changes')
)
const scopeQuestion = computed(() =>
  scopeMode.value === 'delete'
    ? t('Which events do you want to delete?')
    : t('Which events should the change apply to?')
)
const scopeConfirm = computed(() => (scopeMode.value === 'delete' ? t('Delete') : t('Save')))

function onScope(id: string) {
  const mode = scopeMode.value
  scopeMode.value = null
  // Narrowed rather than cast: the dialog is generic and emits whatever id it
  // was given, so this is the only place the check can happen. An id that is
  // not on offer used to fall through to the whole series - deleted, in this
  // branch - which is the widest answer by default (#106).
  if (id !== 'this' && id !== 'following' && id !== 'all') return
  if (mode === 'delete') {
    if (id === 'this') handleDeleteOccurrence()
    else if (id === 'following') handleDeleteFollowing()
    else handleDelete()
    return
  }
  saveWithScope(id)
}
// The `!isNew` term cannot change the answer - `isNew` is `!props.event`, so no
// event means the optional chain is undefined anyway - and is kept because it
// states the intent. Measured as an equivalent mutant in #149.
const isSeriesEvent = computed(() => !isNew.value && !!props.event?.seriesUid)

// The attendee list is edited only for single events. Recurring series are
// patched through the series helpers, which own title/description/location and
// leave ATTENDEE alone, so an edited list there would be silently dropped.
const attendeesReadonly = computed(() => isSeriesEvent.value)

const weekDayLabels: Record<string, string> = {
  MO: t('Mo'),
  TU: t('Tu'),
  WE: t('We'),
  TH: t('Th'),
  FR: t('Fr'),
  SA: t('Sa'),
  SU: t('Su')
}

const DAY_LABELS: Record<string, string> = {
  SU: t('Sun'),
  MO: t('Mon'),
  TU: t('Tue'),
  WE: t('Wed'),
  TH: t('Thu'),
  FR: t('Fri'),
  SA: t('Sat')
}
const ORDINALS = [t('1st'), t('2nd'), t('3rd'), t('4th')]

function nthWeekdayLabel(byday: string): string {
  const m = byday.match(/^(-?\d+)([A-Z]{2})$/)
  // Nor can this one, measured (#236): the only caller is autoNthWeekdayLabel,
  // which passes getNthWeekday of startDateForCalc - and startDateForCalc falls
  // back to a real date rather than hand on an Invalid one (#193), so the day is
  // always one of DAY_NAMES and the count always a number. Instrumented across
  // the whole suite: reached 0 times in 1,413 tests, and returning anything else
  // here survives. It stays because `match` is typed `| null` and the narrowing
  // is what lets the lines below read m[1] and m[2] at all.
  if (!m) return byday
  const n = parseInt(m[1], 10)
  // The `?? m[2]` cannot be read: the only caller passes getNthWeekday, which
  // builds its day out of DAY_NAMES, and DAY_LABELS covers all seven of them.
  // If the regex above matched, the lookup hit. Measured as unreachable (#192).
  const day = DAY_LABELS[m[2]] ?? m[2]
  // Nor can the `?? ${n}.`, measured the same way (#236, 0 hits in 1,422 tests):
  // getNthWeekday returns 1 to 4 or -1, the -1 is taken by the arm before, and
  // ORDINALS has exactly those four. It stays as the answer for a count this
  // function has no word for, should the rule ever come from somewhere else.
  const ord = n === -1 ? t('Last') : (ORDINALS[n - 1] ?? `${n}.`)
  return `${ord} ${day}`
}

const saveError = ref<string | null>(null)

function toLocalDateString(d: Date) {
  return d.toLocaleDateString('sv') // 'sv' locale gives YYYY-MM-DD
}
function toLocalDateTimeString(d: Date) {
  // The slice keeps this to HH:MM because that is what datetime-local wants,
  // but nothing observable depends on it and no test can: measured (#192),
  // both the DOM and the parse normalise the seconds away.
  //
  //   seconds included   field value "2026-03-10T09:00", payload unchanged
  //   seconds dropped    field value "2026-03-10T09:00", payload unchanged
  //
  // The input normalises its own value, and `new Date('…T09:00:00')` is the
  // same instant as `new Date('…T09:00')`, so the mutation is equivalent.
  return d.toLocaleDateString('sv') + 'T' + d.toTimeString().slice(0, 5)
}

const defaultStart = props.defaultStart ?? new Date()
const defaultEnd = props.defaultEnd ?? new Date(defaultStart.getTime() + 60 * 60 * 1000)
const defaultCalHref = props.event?.calendarHref
  ? (findCalendarByHref(props.calendars, props.event!.calendarHref)?.href ??
    props.activeCalendarHref ??
    props.calendars[0]?.href ??
    '')
  : (props.activeCalendarHref ?? props.calendars[0]?.href ?? '')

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
    props.event?.allDay ? allDayEndForDisplay(props.event.end) : (props.event?.end ?? defaultEnd)
  ),
  startDateTime: toLocalDateTimeString(props.event?.start ?? defaultStart),
  endDateTime: toLocalDateTimeString(props.event?.end ?? defaultEnd),
  location: props.event?.location ?? '',
  description: props.event?.description ?? '',
  // Editable email list. Addresses are kept bare (mailto: stripped) for the
  // input and re-wrapped on save; the other fields carry over for display and
  // for being written back unchanged.
  attendees:
    props.event?.attendees?.map((a) => ({ ...a, email: displayEmail(a.email) })) ??
    ([] as Attendee[]),
  calendarHref: defaultCalHref,
  repeatFreq: (parsedRrule?.freq ?? 'NONE') as RepeatFreq,
  repeatInterval: parsedRrule?.interval ?? 1,
  repeatDays: parsedRrule?.days ?? ([] as string[]),
  monthlyType: (parsedRrule?.monthlyType ?? 'DAYOFMONTH') as 'DAYOFMONTH' | 'NTHWEEKDAY',
  monthlyByday: parsedRrule?.monthlyByday ?? '',
  repeatEndType: (parsedRrule?.endType ?? 'NEVER') as RepeatEnd,
  repeatCount: parsedRrule?.count ?? 10,
  repeatUntil: parsedRrule?.until ?? '',
  reminder: initialReminder()
})

// Auto-compute Nth weekday from start date (used as default for monthly NTHWEEKDAY)
//
// A field the user has emptied, or is halfway through typing, yields an Invalid
// Date. Read straight, `getDate()` on it is NaN and getNthWeekday builds the
// string "NaNundefined" out of it, and both were printed into the recurrence
// labels exactly as they came: "On day NaN On the NaNundefined" (#193). Until
// the field is a date again, the recurrence is described against the start the
// event actually has - which is what those labels said a keystroke earlier.
const recurrenceFallbackStart = props.event?.start ?? defaultStart
const startDateForCalc = computed(() => {
  const typed = new Date(form.allDay ? form.startDate + 'T00:00:00' : form.startDateTime)
  return Number.isNaN(typed.getTime()) ? recurrenceFallbackStart : typed
})
const autoNthWeekday = computed(() => getNthWeekday(startDateForCalc.value))
const autoNthWeekdayLabel = computed(() => nthWeekdayLabel(autoNthWeekday.value))
const autoMonthDay = computed(() => startDateForCalc.value.getDate())

const INTERVAL_UNITS: Record<string, string> = {
  DAILY: t('day(s)'),
  WEEKLY: t('week(s)'),
  MONTHLY: t('month(s)'),
  YEARLY: t('year(s)')
}
// The `?? ''` cannot be read either: the interval row is behind
// v-if="repeatFreq !== 'NONE'", and INTERVAL_UNITS has the four frequencies
// that leaves. Measured as unreachable (#192).
const intervalUnitLabel = computed(() => INTERVAL_UNITS[form.repeatFreq] ?? '')

// Set by the recurrence controls themselves, not derived from the form state:
// changing the start date legitimately rebuilds a monthly "2nd Tuesday" rule,
// but it must not be read as the user rewriting the recurrence.
const recurrenceEdited = ref(false)
function markRecurrenceEdited() {
  recurrenceEdited.value = true
}

const unmodelledParts = computed(() =>
  props.event?.rrule ? unmodelledRruleParts(props.event.rrule) : []
)

function buildRrule(): string | undefined {
  return buildRruleUtil({
    freq: form.repeatFreq,
    // Redundant with buildRruleUtil, measured (#192): it writes INTERVAL only
    // when the value is > 1, so 0 and a negative one already come out as a
    // plain FREQ. Kept because the model should not carry a number the RFC
    // does not allow. Removing the clamp alone changes nothing; removing it
    // together with the `> 1` there is caught, by the test named "never writes
    // an interval below one".
    interval: form.repeatInterval >= 1 ? form.repeatInterval : 1,
    days: form.repeatDays,
    monthlyType: form.monthlyType,
    monthlyByday: form.monthlyByday,
    endType: form.repeatEndType,
    count: form.repeatCount,
    until: form.repeatUntil,
    startDate: startDateForCalc.value,
    allDay: form.allDay
  })
}

// What actually gets written: the rule as it came from the server when the
// user did not touch the recurrence and the form cannot express it.
function rruleForSave(): string | undefined {
  return resolveRrule({
    original: props.event?.rrule,
    rebuilt: buildRrule(),
    recurrenceEdited: recurrenceEdited.value
  })
}

function parseDates() {
  return parseFormDates(form)
}

function validateForm(): { start: Date; end: Date } | null {
  saveError.value = null
  if (!form.title.trim()) {
    saveError.value = t('Title is required.')
    return null
  }
  const { start, end } = parseDates()
  // Checks validity, not just the order: an empty field yields an Invalid Date,
  // which compares false against everything and used to reach the ICS builder.
  const dateError = validateFormDates(start, end)
  if (dateError) {
    saveError.value = t(dateError)
    return null
  }
  if (!form.calendarHref) {
    saveError.value = t('Please select a calendar.')
    return null
  }
  return { start, end }
}

// Map the select value back to the model fields the CalDAV layer writes.
function reminderMinutesValue(): number | undefined {
  return form.reminder === 'none' || form.reminder === 'foreign' ? undefined : Number(form.reminder)
}

function foreignAlarmValue(): boolean | undefined {
  return form.reminder === 'foreign' ? true : undefined
}

function buildUpdatedEvent(start: Date, end: Date): CalendarEvent | null {
  // Compute the target calendarHref: if the user picked a different calendar,
  // build a new .ics URL in that collection. The file name is a fresh UUID -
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
    attendees: normalizedAttendees()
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
      attendees: normalizedAttendees()
    })
    return
  }

  // An event of a series needs a scope before anything is written.
  if (isSeriesEvent.value) {
    scopeMode.value = 'save'
    return
  }
  const updated = buildUpdatedEvent(dates.start, dates.end)
  // The null arm cannot be reached from here, measured (#236): buildUpdatedEvent
  // returns null only for a calendar change on a series, and a series never gets
  // this far - isSeriesEvent sends it to the scope question above. Instrumented
  // across the whole suite: 0 hits in 1,417 tests. Kept because the function is
  // typed `| null` and saveWithScope, which can reach it, needs the same check.
  if (updated) emit('update', updated)
}

function saveWithScope(scope: 'this' | 'following' | 'all') {
  const dates = validateForm()
  if (!dates) return
  const updated = buildUpdatedEvent(dates.start, dates.end)
  if (!updated) return
  // Explicit rather than an `else`, so widening the union later cannot route a
  // new answer to the whole series by default (#106).
  if (scope === 'this') emit('update-instance', updated)
  else if (scope === 'following') emit('update-following', updated)
  else if (scope === 'all') emit('update', updated)
}

// The three guards below are unreachable and measured as such (#236, 0 hits in
// 1,417 tests): every button that calls them lives behind v-if="!isNew", and
// isNew is `!props.event`. They stay because the prop is optional, so each emit
// needs a non-null event to hand over - the same shape as handleDeleteCalendar
// in the sidebar (#186).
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
   OpenCloud theme - `light dark` here would hand the choice back to the OS. */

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

.organizer {
  margin: 0;
  font-size: 0.85rem;
  color: var(--oc-role-on-surface, #1a1a1a);
}

.muted {
  color: var(--oc-role-on-surface-variant, #666);
  font-size: 0.8rem;
}

.attendees {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.attendee-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.attendee-row input {
  flex: 1;
  min-width: 0;
}

.attendee-row input:disabled {
  opacity: 0.7;
  cursor: not-allowed;
}

.attendee-badge {
  font-size: 0.72rem;
  padding: 0.1rem 0.4rem;
  border-radius: 999px;
  background: var(--oc-role-surface-container-high, #f5f5f5);
  color: var(--oc-role-on-surface-variant, #666);
  white-space: nowrap;
}

.btn-attendee-remove {
  background: none;
  border: none;
  color: var(--oc-role-on-surface-variant, #666);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
  padding: 0 2px;
}

.btn-add-attendee {
  align-self: flex-start;
  background: none;
  border: 1px dashed var(--oc-role-outline-variant, #ccc);
  border-radius: 4px;
  color: var(--oc-role-primary, #0082c9);
  cursor: pointer;
  font-size: 0.8rem;
  padding: 0.25rem 0.5rem;
}

.scheduling-note {
  margin: 0;
  font-size: 0.78rem;
  color: var(--oc-role-on-surface-variant, #666);
}
</style>
