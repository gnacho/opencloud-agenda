<template>
  <div ref="rootEl" class="calendar-view">
    <UpdateBanner />
    <!-- Sidebar: calendar list -->
    <aside class="sidebar">
      <div class="sidebar-header">
        <span class="sidebar-title">{{ t('Calendar') }}</span>
        <button
          class="btn-reload"
          :class="{ spinning: loading }"
          :title="t('Refresh')"
          :aria-label="t('Refresh')"
          @click="reload"
        >
          ↻
        </button>
        <button class="btn-new-event" @click="openNewEvent()">{{ t('+ New') }}</button>
      </div>

      <ViewSwitcher active="calendar" />

      <EventSearch :search="searchEvents" @select="goToEvent" />

      <div class="calendars-header">
        <span class="calendars-label">{{ t('Calendars') }}</span>
        <button
          class="btn-cal-transfer"
          :title="t('Import events from a file')"
          :aria-label="t('Import events from a file')"
          :disabled="!activeCalendarHref || transferBusy"
          @click="pickImportFile"
        >
          &#8595;
        </button>
        <button
          class="btn-cal-transfer"
          :title="t('Export this calendar')"
          :aria-label="t('Export this calendar')"
          :disabled="!activeCalendarHref || transferBusy"
          @click="handleExport"
        >
          &#8593;
        </button>
        <button
          class="btn-new-cal"
          :title="t('New Calendar')"
          :aria-label="t('New Calendar')"
          @click="calendarDialogOpen = true"
        >
          +
        </button>
      </div>

      <input
        ref="importInputRef"
        type="file"
        accept=".ics,text/calendar"
        class="import-input"
        @change="handleImportFile"
      />

      <p v-if="transferMessage" class="transfer-msg" role="status">{{ transferMessage }}</p>

      <ul class="calendar-list">
        <li
          v-for="cal in eventCalendars"
          :key="cal.href"
          :class="{ active: activeCalendarHref === cal.href }"
        >
          <input
            type="checkbox"
            :checked="!hiddenCalendars.has(cal.href)"
            :aria-label="labelFor('Show “%{name}”', cal.displayName)"
            @click.stop="toggleCalendar(cal.href)"
          />
          <span
            class="cal-dot"
            :style="{ backgroundColor: cal.color ?? DEFAULT_CALENDAR_COLOR }"
            aria-hidden="true"
          />
          <input
            v-if="renamingHref === cal.href"
            ref="renameInputRef"
            v-model="renameValue"
            class="cal-rename-input"
            :aria-label="labelFor('Rename “%{name}”', cal.displayName)"
            @keydown.enter.stop="commitRename(cal.href)"
            @keydown.escape.stop="renamingHref = null"
            @blur="commitRename(cal.href)"
            @click.stop
          />
          <!-- A real button, not a span with a click handler: selecting a
               calendar has to work from the keyboard, and F2 is the rename
               shortcut every file manager uses, since a double click is not
               something a keyboard can produce. -->
          <button
            v-else
            type="button"
            class="cal-name"
            :aria-pressed="activeCalendarHref === cal.href"
            @click="activeCalendarHref = cal.href"
            @dblclick.stop="startRename(cal)"
            @keydown.f2.stop.prevent="startRename(cal)"
          >
            {{ cal.displayName }}
          </button>
          <button
            v-if="renamingHref !== cal.href"
            class="btn-cal-edit"
            :title="t('Edit calendar')"
            :aria-label="t('Edit calendar')"
            @click.stop="editingCalendar = cal"
          >
            &#9881;
          </button>
        </li>
      </ul>

      <p v-if="error" class="error-msg">{{ error }}</p>

      <!-- Subscriptions section -->
      <div class="calendars-header">
        <span class="calendars-label">{{ t('Subscriptions') }}</span>
        <button
          class="btn-new-cal"
          :title="t('Add Subscription')"
          :aria-label="t('Add Subscription')"
          @click="subscriptionDialogOpen = true"
        >
          +
        </button>
      </div>

      <ul class="calendar-list">
        <li v-for="sub in subscriptions" :key="sub.id">
          <input
            type="checkbox"
            :checked="sub.enabled"
            :aria-label="labelFor('Show “%{name}”', sub.name)"
            @click.stop="toggleSubscription(sub.id)"
          />
          <span class="cal-dot" :style="{ backgroundColor: sub.color }" aria-hidden="true" />
          <button
            type="button"
            class="cal-name sub-name"
            :title="t('Show URL and QR code')"
            :aria-label="labelFor('Show URL and QR code for “%{name}”', sub.name)"
            @click.stop="sharingSubscription = sub"
          >
            {{ sub.name }}
          </button>
          <FeedStatus
            :name="sub.name"
            :loading="fetchingSubscriptions.has(sub.id)"
            :error="subscriptionErrors[sub.id]"
          />
          <button
            class="btn-sub-remove"
            :title="t('Delete')"
            :aria-label="labelFor('Delete “%{name}”', sub.name)"
            @click.stop="removeSubscription(sub.id)"
          >
            ×
          </button>
        </li>
      </ul>

      <div class="sidebar-footer">
        <button class="help-link" @click="helpOpen = true">? {{ t('Help') }}</button>
      </div>
    </aside>

    <!-- Main calendar area -->
    <main class="calendar-main">
      <!-- Every load — month change, reload, a slow feed — shows the bar; it
           blocks nothing. The centred spinner is only for the empty first load,
           when there is no grid content to look at yet. -->
      <div v-if="busy" class="loading-bar" role="progressbar" :aria-label="t('Loading…')" />
      <div v-if="loading && !events.length" class="loading-overlay">
        <div class="spinner" />
      </div>

      <FullCalendar ref="fcRef" :options="calendarOptions" />
    </main>

    <!-- Help overlay -->
    <HelpView v-if="helpOpen" @close="helpOpen = false" />

    <!-- Failure notice. role="alert" so a screen reader announces it without
         the page being taken over the way alert() takes it over. -->
    <div v-if="failure" class="failure-notice" role="alert">
      <div class="failure-text">
        <strong>{{ failure.message }}</strong>
        <small v-if="failure.detail">{{ failure.detail }}</small>
      </div>
      <button
        type="button"
        class="failure-dismiss"
        :aria-label="t('Dismiss')"
        :title="t('Dismiss')"
        @click="failure = null"
      >
        ×
      </button>
    </div>

    <!-- Calendar dialog: creation, or editing when a calendar is passed -->
    <CalendarDialog
      v-if="calendarDialogOpen || editingCalendar"
      :key="editingCalendar?.href ?? 'new'"
      :calendar="editingCalendar ?? undefined"
      :event-count="editingCalendarEventCount"
      :busy="saving"
      :error="calendarDialogError"
      @create="handleCreateCalendar"
      @save="handleSaveCalendar"
      @delete="handleDeleteCalendar"
      @close="closeCalendarDialog"
    />

    <!-- Subscription URL / QR dialog -->
    <SubscriptionShareDialog
      v-if="sharingSubscription"
      :subscription="sharingSubscription"
      @close="sharingSubscription = null"
    />

    <!-- Subscription dialog -->
    <SubscriptionDialog
      v-if="subscriptionDialogOpen"
      @add="
        (url, name, color) => {
          addSubscription(url, name, color)
          subscriptionDialogOpen = false
        }
      "
      @close="subscriptionDialogOpen = false"
    />

    <!-- Moving or resizing one event of a series needs a scope, like saving -->
    <ScopeDialog
      v-if="movePrompt"
      :title="t('Move event')"
      :question="t('Which events should the change apply to?')"
      :options="moveOptions"
      :confirm-label="t('Apply')"
      :busy="moveBusy"
      :error="moveError"
      @confirm="applyMoveScope"
      @cancel="cancelMoveScope"
    />

    <!-- Event dialog -->
    <EventDialog
      v-if="dialogOpen"
      :event="editingEvent"
      :default-start="pendingStart ?? undefined"
      :default-end="pendingEnd ?? undefined"
      :default-all-day="pendingAllDay ?? undefined"
      :calendars="eventCalendars"
      :active-calendar-href="activeCalendarHref"
      :saving="saving"
      @save="handleCreate"
      @update="handleUpdate"
      @update-instance="handleUpdateInstance"
      @update-following="handleUpdateFollowing"
      @delete="handleDelete"
      @delete-occurrence="handleDeleteOccurrence"
      @delete-following="handleDeleteFollowing"
      @close="dialogOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import UpdateBanner from '@/components/UpdateBanner.vue'
import FullCalendar from '@fullcalendar/vue3'
import type {
  CalendarOptions,
  EventClickArg,
  DateSelectArg,
  DatesSetArg,
  EventDropArg,
  EventMountArg
} from '@fullcalendar/core'
import type { EventResizeDoneArg } from '@fullcalendar/interaction'
import dayGridPlugin from '@fullcalendar/daygrid'
import timeGridPlugin from '@fullcalendar/timegrid'
import listPlugin from '@fullcalendar/list'
import interactionPlugin from '@fullcalendar/interaction'
import deLocale from '@fullcalendar/core/locales/de'
import esLocale from '@fullcalendar/core/locales/es'
import EventDialog from '@/components/EventDialog.vue'
import ViewSwitcher from '@/components/ViewSwitcher.vue'
import ScopeDialog from '@/components/ScopeDialog.vue'
import CalendarDialog from '@/components/CalendarDialog.vue'
import EventSearch from '@/components/EventSearch.vue'
import FeedStatus from '@/components/FeedStatus.vue'
import SubscriptionDialog from '@/components/SubscriptionDialog.vue'
import SubscriptionShareDialog from '@/components/SubscriptionShareDialog.vue'
import HelpView from '@/views/HelpView.vue'
import { useCalendar } from '@/composables/useCalendar'
import { useSubscriptions } from '@/composables/useSubscriptions'
import type { IcsSubscription } from '@/composables/useSubscriptions'
import { useAuth } from '@/composables/useAuth'
import { currentLanguage, useI18n } from '@/composables/useI18n'
import { useMessages } from '@opencloud-eu/web-pkg'
import type { Calendar, CalendarEvent } from '@/services/caldav'
import { DEFAULT_CALENDAR_COLOR } from '@/constants'
import { countEvents, exportFileName } from '@/services/icsTransfer'
import { addDays, formatEventRange } from '@/utils/eventFormat'
import { findCalendarByHref } from '@/utils/calendarMatch'
import { describeError, type DescribedError } from '@/utils/errorMessage'
import { contrastText, isNearWhite, schemeForBackground } from '@/utils/theme'

const { t, isGerman, localeTag } = useI18n()
const helpOpen = ref(false)

const {
  loading,
  error,
  calendars,
  events,
  activeCalendarHref,
  hiddenCalendars,
  toggleCalendar,
  loadCalendars,
  searchEvents,
  invalidateEvents,
  importIcs,
  exportIcs,
  loadEvents,
  createCalendar,
  renameCalendar,
  setCalendarColor,
  deleteCalendar,
  createEvent,
  updateEvent,
  updateInstance,
  updateSeriesFrom,
  moveSeries,
  deleteEvent,
  deleteOccurrence,
  deleteSeriesFrom
} = useCalendar()

// --- subscriptions ---
const { userId, accessToken } = useAuth()
const { showErrorMessage } = useMessages()

const {
  subscriptions,
  subscriptionEvents,
  subscriptionErrors,
  fetchingSubscriptions,
  addSubscription,
  removeSubscription,
  toggleSubscription
} = useSubscriptions(
  () => userId.value,
  () => accessToken.value,
  (name, msg) =>
    showErrorMessage({ title: t('Calendar error: %{name}', { name }), desc: msg, timeout: 10000 }),
  (msg) =>
    showErrorMessage({ title: t('Subscriptions could not be saved'), desc: msg, timeout: 10000 })
)

// Anything still on its way into the grid — CalDAV calendars or any feed.
const busy = computed(() => loading.value || fetchingSubscriptions.value.size > 0)

// The sidebar and the event dialog only offer collections that serve VEVENT;
// a VTODO-only task list has no events to show or create.
const eventCalendars = computed(() => calendars.value.filter((c) => c.supportsEvents !== false))

const subscriptionDialogOpen = ref(false)
const sharingSubscription = ref<IcsSubscription | null>(null)

// --- calendar rename state ---
const renamingHref = ref<string | null>(null)
const renameValue = ref('')
// A template ref declared inside a v-for is filled with an ARRAY, even though
// the v-if on this input means only one can exist at a time. Annotating it as a
// single element was a claim TypeScript never checks against the template, and
// the `?.` below looked like a guard while the array sailed straight through it:
// `.select` is undefined on an array, so every rename threw a TypeError and the
// name was never selected (#82).
const renameInputRef = ref<HTMLInputElement[] | HTMLInputElement | null>(null)

function renameInput(): HTMLInputElement | null {
  const held = renameInputRef.value
  return Array.isArray(held) ? (held[0] ?? null) : held
}

function startRename(cal: { href: string; displayName: string }) {
  renamingHref.value = cal.href
  renameValue.value = cal.displayName
  nextTick(() => renameInput()?.select())
}

async function commitRename(href: string) {
  if (renamingHref.value !== href) return
  renamingHref.value = null
  const name = renameValue.value.trim()
  if (!name) return
  try {
    await renameCalendar(href, name)
  } catch (e: unknown) {
    reportError(e)
  }
}

// --- calendar dialog state ---
/**
 * Jump the grid to a search result and open it.
 *
 * The event is opened from the search result itself rather than looked up in
 * `events`, which only holds what the current view fetched: a result from
 * another month is not in there, and going looking for it would find nothing.
 */
function goToEvent(event: CalendarEvent) {
  fcRef.value?.getApi().gotoDate(event.start)
  openEditEvent(event)
}

// Accessible names that have to carry the item they refer to: a sidebar full of
// buttons all announced as "Delete" tells a screen reader user nothing.
// Interpolated rather than concatenated, so a translation can put the name
// wherever its own grammar needs it.
function labelFor(template: string, name: string): string {
  return t(template).replace('%{name}', name)
}

// --- failure reporting ----------------------------------------------------
// alert() was the only way the app reported a failure: it blocks the page, it
// cannot be styled or translated, and it showed the raw CalDAV string with the
// account path in it.
const failure = ref<DescribedError | null>(null)

function reportError(e: unknown) {
  failure.value = describeError(e, t)
  // Logged in full, with the URL, because that is what makes a bug report
  // useful and the console is not the user's problem.
  console.error(e)
}

const calendarDialogOpen = ref(false)
const editingCalendar = ref<Calendar | null>(null)
const calendarDialogError = ref<string | null>(null)

// Only the events already loaded can be counted, so the delete confirmation
// says "currently holds", not "holds".
const editingCalendarEventCount = computed(() => {
  const href = editingCalendar.value?.href
  if (!href) return 0
  return events.value.filter((e) => e.calendarHref.startsWith(href)).length
})

function closeCalendarDialog() {
  calendarDialogOpen.value = false
  editingCalendar.value = null
  calendarDialogError.value = null
}

// --- ICS import and export -------------------------------------------------
const importInputRef = ref<HTMLInputElement | null>(null)
const transferBusy = ref(false)
const transferMessage = ref<string | null>(null)

function activeCalendar() {
  return findCalendarByHref(calendars.value, activeCalendarHref.value ?? '')
}

function pickImportFile() {
  transferMessage.value = null
  importInputRef.value?.click()
}

async function handleImportFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  // Cleared right away so picking the same file twice fires change again.
  input.value = ''
  const href = activeCalendarHref.value
  if (!file || !href) return

  transferBusy.value = true
  transferMessage.value = t('Importing…')
  try {
    const { imported, failed, skipped } = await importIcs(href, await file.text())
    const parts = [t('Imported %{count} events').replace('%{count}', String(imported))]
    if (failed.length) {
      parts.push(t('%{count} could not be written').replace('%{count}', String(failed.length)))
    }
    if (skipped.length) {
      parts.push(t('%{count} were not importable').replace('%{count}', String(skipped.length)))
    }
    transferMessage.value = parts.join('. ')
    if (imported > 0) await reload()
  } catch (err: unknown) {
    transferMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    transferBusy.value = false
  }
}

async function handleExport() {
  const cal = activeCalendar()
  const href = activeCalendarHref.value
  if (!cal || !href) return

  transferBusy.value = true
  transferMessage.value = t('Exporting…')
  try {
    const ics = await exportIcs(href)
    const count = countEvents(ics)
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = exportFileName(cal.displayName)
    a.click()
    // Revoked on the next tick: revoking synchronously after click() can cancel
    // the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 0)
    transferMessage.value = t('Exported %{count} events').replace('%{count}', String(count))
  } catch (err: unknown) {
    transferMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    transferBusy.value = false
  }
}

async function handleCreateCalendar(name: string, color: string) {
  // Same rule as the event dialog: close on success, not before the request.
  saving.value = true
  calendarDialogError.value = null
  try {
    await createCalendar(name, color)
    closeCalendarDialog()
  } catch (e: unknown) {
    calendarDialogError.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

async function handleSaveCalendar(name: string, color: string) {
  const cal = editingCalendar.value
  if (!cal) return
  saving.value = true
  calendarDialogError.value = null
  try {
    if (name !== cal.displayName) await renameCalendar(cal.href, name)
    if (color !== cal.color) await setCalendarColor(cal.href, color)
    closeCalendarDialog()
  } catch (e: unknown) {
    calendarDialogError.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

async function handleDeleteCalendar() {
  const cal = editingCalendar.value
  if (!cal) return
  saving.value = true
  calendarDialogError.value = null
  try {
    await deleteCalendar(cal.href)
    closeCalendarDialog()
  } catch (e: unknown) {
    calendarDialogError.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

// --- event dialog state ---
const dialogOpen = ref(false)
// True while the parent request runs: keeps the dialog open and blocks a double submit.
const saving = ref(false)
const editingEvent = ref<CalendarEvent | null>(null)
const pendingStart = ref<Date | null>(null)
const pendingEnd = ref<Date | null>(null)
const pendingAllDay = ref<boolean | null>(null)

function openNewEvent(start?: Date, end?: Date, allDay?: boolean) {
  editingEvent.value = null
  pendingStart.value = start ?? null
  pendingEnd.value = end ?? null
  pendingAllDay.value = allDay ?? null
  dialogOpen.value = true
}

function openEditEvent(event: CalendarEvent) {
  editingEvent.value = event
  pendingStart.value = null
  pendingEnd.value = null
  dialogOpen.value = true
}

// --- FullCalendar event mapping ---
const fcEvents = computed(() => {
  const caldavEvents = events.value
    .filter((e) => {
      const cal = findCalendarByHref(calendars.value, e.calendarHref)
      return cal ? !hiddenCalendars.value.has(cal.href) : true
    })
    .map((e) => ({
      id: e.uid,
      title: e.title,
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      // Always the calendar's colour: a per-event COLOR is not a feature this
      // app offers, and stale ones left in .ics files by earlier versions would
      // otherwise override the calendar the event now lives in.
      ...eventColors(activeCalColor(e.calendarHref)),
      extendedProps: { event: e, readonly: false }
    }))

  const subEvents = subscriptionEvents.value.map((e) => ({
    id: e.uid,
    title: e.title,
    start: e.start,
    end: e.end,
    allDay: e.allDay,
    ...eventColors(e.color ?? '#888'),
    editable: false,
    extendedProps: { event: e, readonly: true }
  }))

  return [...caldavEvents, ...subEvents]
})

function activeCalColor(href: string): string {
  return findCalendarByHref(calendars.value, href)?.color ?? DEFAULT_CALENDAR_COLOR
}

// The colour is the user's choice and can be anything, including white. The
// text follows it (black on light, white on dark), and a near-white chip gets
// the outline token as border so it does not dissolve into the day cell — the
// list view's dot and the time-grid block are drawn from borderColor too.
function eventColors(color: string) {
  return {
    backgroundColor: color,
    borderColor: isNearWhite(color) ? 'var(--oc-role-outline, #b0b0b0)' : color,
    textColor: contrastText(color)
  }
}

// --- native control theming ---
// OpenCloud has no theme class to key on, so `color-scheme` — which native date
// pickers and selects obey — is derived from the theme's own surface colour.
// Left at the CSS default it follows the operating system, which is how a dark
// picker ended up inside a light dialog.

const rootEl = ref<HTMLElement | null>(null)
let themeObserver: MutationObserver | null = null

function syncColorScheme() {
  if (!rootEl.value) return
  const surface = getComputedStyle(document.documentElement).getPropertyValue('--oc-role-surface')
  rootEl.value.style.colorScheme = schemeForBackground(surface)
}

onMounted(() => {
  syncColorScheme()
  // OpenCloud rewrites the custom properties in place when the theme changes;
  // that shows up as an attribute change on <html>, not as an event.
  themeObserver = new MutationObserver(syncColorScheme)
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class']
  })
})

onBeforeUnmount(() => {
  themeObserver?.disconnect()
  themeObserver = null
})

// --- hover tooltip ---
// Month view truncates titles, and subscription events are read-only so there is
// no dialog to open. The tooltip is the only way to read the full entry there.

const DESC_LIMIT = 400
// One shared tooltip for the whole grid, so it needs a stable id for the
// aria-describedby of whichever event is pointing at it.
const TOOLTIP_ID = 'calendar-event-tooltip'

let tooltipEl: HTMLDivElement | null = null

function ensureTooltip(): HTMLDivElement {
  if (!tooltipEl) {
    // Appended to <body> rather than the component root: FullCalendar's scroll
    // containers would clip a tooltip rendered inside the grid.
    tooltipEl = document.createElement('div')
    tooltipEl.className = 'calendar-event-tooltip'
    tooltipEl.id = TOOLTIP_ID
    tooltipEl.setAttribute('role', 'tooltip')
    tooltipEl.hidden = true
    document.body.appendChild(tooltipEl)
  }
  return tooltipEl
}

function fillTooltip(ev: CalendarEvent) {
  const el = ensureTooltip()
  el.replaceChildren()
  const addLine = (text: string | undefined, cls: string) => {
    if (!text) return
    const line = document.createElement('div')
    line.className = cls
    // textContent, never innerHTML — subscription feeds are third-party content
    line.textContent = text.length > DESC_LIMIT ? text.slice(0, DESC_LIMIT) + '…' : text
    el.appendChild(line)
  }
  addLine(ev.title, 'tt-title')
  addLine(formatEventRange(ev, localeTag()), 'tt-time')
  addLine(ev.location, 'tt-location')
  addLine(ev.description, 'tt-desc')
}

function positionTooltip(x: number, y: number) {
  const el = ensureTooltip()
  const pad = 12
  const rect = el.getBoundingClientRect()
  let left = x + pad
  let top = y + pad
  // Flip to the other side of the cursor when the tooltip would leave the viewport
  if (left + rect.width > window.innerWidth - pad) left = x - rect.width - pad
  if (top + rect.height > window.innerHeight - pad) top = y - rect.height - pad
  el.style.left = `${Math.max(pad, left)}px`
  el.style.top = `${Math.max(pad, top)}px`
}

/**
 * Place the tooltip against an element rather than the cursor.
 *
 * The keyboard has no cursor, so the focused event's own box is what the
 * tooltip hangs off. Reusing positionTooltip keeps the viewport flipping in
 * one place.
 */
function positionTooltipAt(el: HTMLElement) {
  const rect = el.getBoundingClientRect()
  positionTooltip(rect.left, rect.bottom)
}

function hideTooltip() {
  if (tooltipEl) tooltipEl.hidden = true
}

// A tooltip left visible while the grid scrolls away would float over unrelated
// content, so any scroll dismisses it.
window.addEventListener('scroll', hideTooltip, true)

onBeforeUnmount(() => {
  window.removeEventListener('scroll', hideTooltip, true)
  tooltipEl?.remove()
  tooltipEl = null
})

// --- initial view via URL path ---
function getInitialView(): string {
  const path = window.location.pathname
  if (path.endsWith('/week')) return 'timeGridWeek'
  if (path.endsWith('/day')) return 'timeGridDay'
  if (path.endsWith('/list')) return 'listWeek'
  return 'dayGridMonth'
}

// FullCalendar needs its own locale object; only de and es are translated here.
function getFcLocale() {
  if (isGerman()) return deLocale
  if (currentLanguage().startsWith('es')) return esLocale
  return 'en'
}

// current range being displayed — re-fetch when it changes
let currentRange = { start: new Date(), end: new Date() }

function onDatesSet(info: DatesSetArg) {
  currentRange = { start: info.start, end: info.end }
  loadEvents(info.start, info.end)
}

async function reload() {
  // The refresh button is the user's way out when the server ctag did not move
  // the way it should, so it always discards the cache instead of trusting it.
  invalidateEvents()
  await loadCalendars()
  loadEvents(currentRange.start, currentRange.end)
}

const fcRef = ref<InstanceType<typeof FullCalendar> | null>(null)

const calendarOptions = computed<CalendarOptions>(() => ({
  plugins: [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin],
  initialView: getInitialView(),
  locale: getFcLocale(),
  headerToolbar: {
    left: 'prev,next today',
    center: 'title',
    right: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek'
  },
  views: {
    listWeek: { buttonText: t('list') }
  },
  dayMaxEvents: true,
  selectable: true,
  editable: true,
  eventResizableFromStart: true,
  events: fcEvents.value,
  select(info: DateSelectArg) {
    // FC end is exclusive for all-day selections → shift back one day for the dialog
    const end = info.allDay ? addDays(info.end, -1) : info.end
    openNewEvent(info.start, end, info.allDay)
  },
  eventClick(info: EventClickArg) {
    if (info.event.extendedProps.readonly) return
    const ev = info.event.extendedProps.event as CalendarEvent
    openEditEvent(ev)
  },
  eventDidMount(info: EventMountArg) {
    const ev = info.event.extendedProps.event as CalendarEvent | undefined
    if (!ev) return

    // Which calendar an event belongs to was carried by its colour alone, which
    // is nothing to a screen reader and not much to anyone who cannot tell two
    // of the palette apart. The accessible name carries it as words.
    const calName = findCalendarByHref(calendars.value, ev.calendarHref)?.displayName
    info.el.setAttribute(
      'aria-label',
      [ev.title, formatEventRange(ev, localeTag()), ev.location, calName].filter(Boolean).join(', ')
    )
    // FullCalendar only makes an event focusable when it is clickable, and a
    // read-only subscription event is not, yet its tooltip is the only way to
    // read it in month view.
    if (!info.el.hasAttribute('tabindex')) info.el.setAttribute('tabindex', '0')
    info.el.setAttribute('aria-describedby', TOOLTIP_ID)

    const show = (position: () => void) => {
      fillTooltip(ev)
      ensureTooltip().hidden = false
      position()
    }
    info.el.addEventListener('mouseenter', (e: MouseEvent) =>
      show(() => positionTooltip(e.clientX, e.clientY))
    )
    info.el.addEventListener('mousemove', (e: MouseEvent) => positionTooltip(e.clientX, e.clientY))
    info.el.addEventListener('mouseleave', hideTooltip)
    // The same information for the keyboard, which the mouse-only listeners
    // left with no way to read a truncated title at all.
    info.el.addEventListener('focus', () => show(() => positionTooltipAt(info.el)))
    info.el.addEventListener('blur', hideTooltip)
  },
  eventWillUnmount() {
    // The listeners go away with the element; the shared tooltip does not.
    hideTooltip()
  },
  async eventDrop(info: EventDropArg) {
    const ev = info.event.extendedProps.event as CalendarEvent
    const updated: CalendarEvent = {
      ...ev,
      start: info.event.start!,
      end: info.event.end ?? new Date(info.event.start!.getTime() + 3600 * 1000),
      allDay: info.event.allDay
    }
    if (ev.seriesUid) {
      promptMoveScope(ev, updated, () => info.revert())
      return
    }
    try {
      await updateEvent(updated)
    } catch (e: unknown) {
      info.revert()
      reportError(e)
    }
  },
  async eventResize(info: EventResizeDoneArg) {
    const ev = info.event.extendedProps.event as CalendarEvent
    const updated: CalendarEvent = {
      ...ev,
      start: info.event.start!,
      end: info.event.end!,
      allDay: info.event.allDay
    }
    if (ev.seriesUid) {
      promptMoveScope(ev, updated, () => info.revert())
      return
    }
    try {
      await updateEvent(updated)
    } catch (e: unknown) {
      info.revert()
      reportError(e)
    }
  },
  eventClassNames(arg) {
    const ev = arg.event.extendedProps.event as CalendarEvent
    return ev.seriesUid || ev.rrule ? ['fc-event-recurring'] : []
  },
  datesSet: onDatesSet,
  height: '100%',
  firstDay: 1, // Monday
  nowIndicator: true,
  eventTimeFormat: {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }
}))

// --- move/resize scope ---
// Dragging an event of a series used to rewrite the whole series. Ask first,
// the same way saving and deleting do.
interface MovePrompt {
  /** The event as the calendar had it, before the drag. */
  original: CalendarEvent
  /** The event after the drag. */
  moved: CalendarEvent
  revert: () => void
}

const movePrompt = ref<MovePrompt | null>(null)
const moveBusy = ref(false)
const moveError = ref<string | null>(null)

const moveOptions = computed(() => [
  {
    id: 'this',
    label: t('This event'),
    hint: t('Only this event changes. The rest of the series stays as it is.')
  },
  {
    id: 'following',
    label: t('This and following events'),
    hint: t('This event and the ones after it change. The earlier ones stay.')
  },
  {
    id: 'all',
    label: t('All events'),
    hint: t('The whole series changes, earlier events included.')
  }
])

function promptMoveScope(original: CalendarEvent, moved: CalendarEvent, revert: () => void) {
  moveError.value = null
  movePrompt.value = { original, moved, revert }
}

async function applyMoveScope(scope: string) {
  const pending = movePrompt.value
  if (!pending) return
  moveBusy.value = true
  moveError.value = null
  try {
    if (scope === 'this') await updateInstance(pending.moved)
    else if (scope === 'following') await updateSeriesFrom(pending.moved)
    else await moveSeries(pending.moved, pending.original.start)
    // The server is the truth: reload whatever the operation wrote, so the
    // calendar shows exactly what is stored, not an optimistic guess.
    await loadEvents(currentRange.start, currentRange.end)
    movePrompt.value = null
  } catch (e: unknown) {
    pending.revert()
    moveError.value = e instanceof Error ? e.message : String(e)
  } finally {
    moveBusy.value = false
  }
}

function cancelMoveScope() {
  movePrompt.value?.revert()
  movePrompt.value = null
  moveError.value = null
}

// --- handlers ---
// The dialog stays open until the server confirms: closing it before the await
// discarded what the user had typed whenever the request failed.
async function handleCreate(
  partial: Omit<CalendarEvent, 'uid' | 'calendarHref' | 'etag'> & { calendarHref: string }
) {
  saving.value = true
  try {
    await createEvent(partial, partial.calendarHref)
    dialogOpen.value = false
    if (partial.rrule) {
      // Optimistic update only adds one object — reload to get all expanded occurrences
      loadEvents(currentRange.start, currentRange.end)
    }
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdate(event: CalendarEvent) {
  saving.value = true
  try {
    await updateEvent(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdateInstance(event: CalendarEvent) {
  saving.value = true
  try {
    await updateInstance(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleUpdateFollowing(event: CalendarEvent) {
  saving.value = true
  try {
    await updateSeriesFrom(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleDelete(event: CalendarEvent) {
  saving.value = true
  try {
    await deleteEvent(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleDeleteOccurrence(event: CalendarEvent) {
  saving.value = true
  try {
    await deleteOccurrence(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

async function handleDeleteFollowing(event: CalendarEvent) {
  saving.value = true
  try {
    await deleteSeriesFrom(event)
    dialogOpen.value = false
  } catch (e: unknown) {
    reportError(e)
  } finally {
    saving.value = false
  }
}

// reload events when calendars change
watch(calendars, () => {
  if (calendars.value.length) {
    loadEvents(currentRange.start, currentRange.end)
  }
})
</script>

<style scoped>
.calendar-view {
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

.btn-reload:hover {
  background: var(--oc-role-surface);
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

.btn-cal-edit {
  margin-left: auto;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0 0.15rem;
  font-size: 0.9rem;
  line-height: 1;
  opacity: 0;
  color: var(--oc-role-on-surface-variant, #666);
}

.calendar-list li:hover .btn-cal-edit,
.btn-cal-edit:focus-visible {
  opacity: 1;
}

.btn-cal-transfer {
  background: none;
  border: none;
  cursor: pointer;
  padding: 0 0.2rem;
  font-size: 0.95rem;
  line-height: 1;
  color: var(--oc-role-on-surface-variant, #666);
}

.btn-cal-transfer:hover:not(:disabled) {
  color: var(--oc-role-primary, #0082c9);
}

.btn-cal-transfer:disabled {
  opacity: 0.35;
  cursor: default;
}

/* The file input is driven by the import button, never shown. */
.import-input {
  display: none;
}

.transfer-msg {
  margin: 0 0.75rem 0.5rem;
  font-size: 0.8rem;
  line-height: 1.35;
  color: var(--oc-role-on-surface-variant, #666);
}

.btn-new-cal {
  padding: 0.1rem 0.45rem;
  border-radius: 4px;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  background: transparent;
  color: var(--oc-role-on-surface);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1.2;
}

.btn-new-cal:hover {
  background: var(--oc-role-surface);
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
  /* A hairline in the outline token keeps a white or near-white dot visible on
     the light sidebar; on saturated colours it is barely perceptible. */
  box-shadow: inset 0 0 0 1px var(--oc-role-outline-variant, #d0d0d0);
}

.sub-name {
  cursor: pointer;
}

.sub-name:hover {
  text-decoration: underline;
}

/* A button now, so it is reachable by keyboard. Reset to what the span looked
   like, except for the focus ring, which is the point of the change. */
.failure-notice {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  z-index: 1100;
  max-width: min(32rem, calc(100vw - 2rem));
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.75rem 0.9rem;
  border-radius: 6px;
  background: var(--oc-role-error-container, #fde8e7);
  color: var(--oc-role-on-error-container, #5c1a18);
  border: 1px solid var(--oc-role-error, #e9322d);
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.25);
}

.failure-text {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.9rem;
  line-height: 1.35;
}

.failure-text small {
  opacity: 0.8;
  font-size: 0.78rem;
  word-break: break-word;
}

.failure-dismiss {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1.2rem;
  line-height: 1;
  color: inherit;
  padding: 0 0.1rem;
}

.cal-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.cal-name:focus-visible {
  outline: 2px solid var(--oc-role-primary, #0082c9);
  outline-offset: 1px;
  border-radius: 2px;
}

.cal-rename-input {
  flex: 1;
  font-size: 0.9rem;
  padding: 0 2px;
  border: 1px solid var(--oc-role-primary);
  border-radius: 3px;
  background: var(--oc-role-surface);
  color: var(--oc-role-on-surface);
  outline: none;
  min-width: 0;
}

.btn-sub-remove {
  margin-left: auto;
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

.calendar-list li:hover .btn-sub-remove {
  opacity: 1;
}

/* ---- Main area ---- */
.calendar-main {
  /* Anchor for the loading bar and the overlay — without this they attach to
     whichever ancestor happens to be positioned. */
  position: relative;
  flex: 1;
  min-width: 0;
  padding: 0.75rem;
  overflow: hidden;
}

/* Indeterminate bar along the top edge: a primary-coloured segment sweeping
   over a faint track. Sits above the toolbar, takes no layout space. */
.loading-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  z-index: 11;
  pointer-events: none;
  background: color-mix(in srgb, var(--oc-role-primary, #0082c9) 20%, transparent);
  overflow: hidden;
}
.loading-bar::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 35%;
  background: var(--oc-role-primary, #0082c9);
  border-radius: 2px;
  animation: sweep 1.2s ease-in-out infinite;
}
@keyframes sweep {
  from {
    left: -35%;
  }
  to {
    left: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .loading-bar::after {
    animation: none;
    width: 100%;
    left: 0;
    opacity: 0.6;
  }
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

.error-msg {
  color: var(--oc-role-error);
  font-size: 0.8rem;
}

.sidebar-footer {
  margin-top: auto;
  padding-top: 0.5rem;
}

.help-link {
  font-size: 0.8rem;
  color: var(--oc-role-on-surface-variant);
  opacity: 0.7;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  font-family: inherit;
}

.help-link:hover {
  opacity: 1;
  text-decoration: underline;
}

/* ---- FullCalendar theming, driven by the OpenCloud role tokens ---- */
:deep(.fc) {
  --fc-border-color: var(--oc-role-outline-variant, #d0d0d0);
  --fc-page-bg-color: var(--oc-role-surface);
  --fc-neutral-bg-color: var(--oc-role-surface-container-high);
  --fc-neutral-text-color: var(--oc-role-on-surface-variant);
  --fc-today-bg-color: color-mix(in srgb, var(--oc-role-primary) 14%, transparent);
  --fc-button-bg-color: var(--oc-role-surface-container-high);
  --fc-button-border-color: var(--oc-role-outline-variant, #d0d0d0);
  --fc-button-hover-bg-color: var(--oc-role-surface);
  --fc-button-hover-border-color: var(--oc-role-outline, #b0b0b0);
  --fc-button-active-bg-color: var(--oc-role-primary);
  --fc-button-active-border-color: var(--oc-role-primary);
  --fc-button-text-color: var(--oc-role-on-surface);
  --fc-list-event-hover-bg-color: var(--oc-role-surface-container-high);
  color: var(--oc-role-on-surface);
}

:deep(.fc .fc-button-primary:not(:disabled).fc-button-active),
:deep(.fc .fc-button-primary:not(:disabled):active) {
  color: var(--oc-role-on-primary, #fff);
}

:deep(.fc .fc-col-header-cell-cushion),
:deep(.fc .fc-daygrid-day-number),
:deep(.fc .fc-list-day-cushion),
:deep(.fc a) {
  color: var(--oc-role-on-surface);
}

:deep(.fc .fc-toolbar-title) {
  color: var(--oc-role-on-surface);
  font-size: 1.1rem;
}

:deep(.fc .fc-list-empty) {
  background: var(--oc-role-surface);
  color: var(--oc-role-on-surface-variant);
}

/* Day cell backgrounds — light mode */
:deep(.fc-daygrid-day) {
  background: var(--oc-role-surface-container, #f9f9f9);
}
:deep(.fc-daygrid-day:hover) {
  background: var(--oc-role-surface-container-high, #f0f0f0);
}
:deep(.fc-day-other) {
  background: var(--oc-role-surface-container-high, #f3f3f3);
  opacity: 0.6;
}
:deep(.fc-day-today.fc-daygrid-day) {
  /* !important is needed to beat FullCalendar's own rule, which is why this
     cannot simply rely on --fc-today-bg-color set above. */
  background: color-mix(in srgb, var(--oc-role-primary, #0082c9) 14%, transparent) !important;
}

/* A wash of primary over the cell is all the tint can be — any stronger and the
   event chips sitting on it lose contrast — and that is too little to pick out
   of a 42-cell grid at a glance, in either theme. The date itself therefore
   carries the marker: a filled pill in primary, paired with
   --oc-role-on-primary because the dark theme's primary is a light blue that
   white digits vanish into. */
:deep(.fc .fc-daygrid-day-number) {
  min-width: 1.7em;
  padding: 0.1em 0.4em;
  border-radius: 999px;
  text-align: center;
}
:deep(.fc .fc-day-today .fc-daygrid-day-number) {
  background: var(--oc-role-primary, #0082c9);
  color: var(--oc-role-on-primary, #fff);
  font-weight: 700;
}

/* Recurring event indicator */
:deep(.fc-event-recurring .fc-event-title::after),
:deep(.fc-event-recurring .fc-list-event-title::after) {
  content: ' ↻';
  font-size: 0.8em;
  opacity: 0.75;
}

/* timeGrid (week/day): bar at bottom of timed events */
:deep(.fc-timegrid-event .fc-event-resizer-end::after) {
  content: '';
  display: block;
  width: 24px;
  height: 4px;
  background: rgba(255, 255, 255, 0.6);
  border-radius: 2px;
  margin: 0 auto;
  margin-top: 2px;
}

/* dayGrid (month): vertical bars at left and right edges of multi-day events.
   FC already sets position:absolute on these — do NOT override it. */
:deep(.fc-daygrid-event .fc-event-resizer-start),
:deep(.fc-daygrid-event .fc-event-resizer-end) {
  width: 14px;
  cursor: ew-resize;
}
/* Show the bar only on real events, not on the drag mirror clone */
:deep(.fc-daygrid-event:not(.fc-event-mirror) .fc-event-resizer-start::after),
:deep(.fc-daygrid-event:not(.fc-event-mirror) .fc-event-resizer-end::after) {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 4px;
  height: 14px;
  background: rgba(255, 255, 255, 0.65);
  border-radius: 2px;
  pointer-events: none;
}

/* Replace icon font (blocked by CSP font-src) with unicode characters */
:deep(.fc-icon) {
  font-family: inherit !important;
  font-size: 1rem !important;
}
:deep(.fc-icon-chevron-left::before) {
  content: '‹' !important;
}
:deep(.fc-icon-chevron-right::before) {
  content: '›' !important;
}
:deep(.fc-icon-chevrons-left::before) {
  content: '«' !important;
}
:deep(.fc-icon-chevrons-right::before) {
  content: '»' !important;
}
:deep(.fc-icon-minus::before) {
  content: '−' !important;
}
:deep(.fc-icon-plus::before) {
  content: '+' !important;
}
:deep(.fc-icon-x::before) {
  content: '×' !important;
}
</style>

<!-- Not scoped: the tooltip is mounted on <body>, outside this component's subtree. -->
<style>
.calendar-event-tooltip {
  position: fixed;
  /* Above FullCalendar's "+N more" popover, which injects z-index: 9999 at
     runtime — the tooltip is useless if it renders behind the very list the
     user opened to read the entries. */
  z-index: 10000;
  max-width: 320px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--oc-role-outline-variant, #ddd);
  background: var(--oc-role-surface, #fff);
  color: var(--oc-role-on-surface, #222);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.22);
  font-size: 0.82rem;
  line-height: 1.35;
  pointer-events: none;
  overflow-wrap: anywhere;
}

.calendar-event-tooltip[hidden] {
  display: none;
}

.calendar-event-tooltip .tt-title {
  font-weight: 600;
  margin-bottom: 2px;
}

.calendar-event-tooltip .tt-time {
  opacity: 0.75;
}

.calendar-event-tooltip .tt-location {
  margin-top: 4px;
}

.calendar-event-tooltip .tt-location::before {
  content: '📍 ';
}

.calendar-event-tooltip .tt-desc {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--oc-role-outline-variant, #e5e5e5);
  white-space: pre-wrap;
  opacity: 0.9;
}
</style>
