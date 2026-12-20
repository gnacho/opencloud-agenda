<template>
  <div class="event-search">
    <label class="visually-hidden" :for="inputId">{{ t('Search events') }}</label>
    <input
      :id="inputId"
      v-model="query"
      type="search"
      class="search-input"
      :placeholder="t('Search events')"
      autocomplete="off"
      @keydown.escape.stop="clear"
    />

    <div v-if="query.trim()" class="search-results" role="region" :aria-label="t('Search results')">
      <p class="search-status" role="status">{{ status }}</p>

      <p v-if="failed.length" class="search-failed">
        {{
          t('These calendars could not be searched: %{names}').replace(
            '%{names}',
            failed.join(', ')
          )
        }}
      </p>

      <!-- An expansion guard dropped occurrences that match, so the count above
           is a floor rather than the answer. Same wording as the grid's notice,
           and the same reason for role="status" over "alert": the results that
           are here are usable (#127). -->
      <p v-if="truncated" class="search-truncated" role="status">
        {{ t('Some repeating events are not shown: there were too many to expand.') }}
      </p>

      <ul v-if="results.length" class="result-list">
        <li v-for="ev in results" :key="`${ev.calendarHref}|${ev.uid}|${ev.start.getTime()}`">
          <button type="button" class="result" @click="$emit('select', ev)">
            <span class="result-title">{{ ev.title }}</span>
            <span class="result-meta">{{ formatEventRange(ev, localeTag()) }}</span>
            <span v-if="ev.location" class="result-meta">{{ ev.location }}</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, useId } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { formatEventRange } from '@/utils/eventFormat'
import type { CalendarEvent } from '@/services/caldav'

const props = defineProps<{
  /** Runs the query. Injected so this component knows nothing about CalDAV. */
  search: (
    query: string,
    signal?: AbortSignal
  ) => Promise<{ events: CalendarEvent[]; failed: string[]; truncated: boolean }>
}>()

defineEmits<{ (e: 'select', event: CalendarEvent): void }>()

const { t, localeTag } = useI18n()
const inputId = useId()

const query = ref('')
const results = ref<CalendarEvent[]>([])
const failed = ref<string[]>([])
const truncated = ref(false)
const searching = ref(false)
/** Distinguishes "nothing typed yet" from "searched and found nothing". */
const searched = ref(false)

// A keystroke is not a query: three REPORTs per visible calendar per character
// would hammer the server and the answers would arrive out of order.
const DEBOUNCE_MS = 300
let timer: ReturnType<typeof setTimeout> | undefined
let inflight: AbortController | undefined

const status = computed(() => {
  if (searching.value) return t('Searching…')
  if (!searched.value) return ''
  if (results.value.length === 0) return t('No events match.')
  return results.value.length === 1
    ? t('1 event found')
    : t('%{count} events found').replace('%{count}', String(results.value.length))
})

function clear() {
  query.value = ''
}

async function run(q: string) {
  // The previous request is abandoned rather than awaited: its answer is for a
  // query the user has already changed.
  inflight?.abort()
  const controller = new AbortController()
  inflight = controller
  searching.value = true
  try {
    const res = await props.search(q, controller.signal)
    if (controller.signal.aborted) return
    results.value = res.events
    failed.value = res.failed
    truncated.value = res.truncated
    searched.value = true
  } catch {
    if (controller.signal.aborted) return
    results.value = []
    truncated.value = false
    // A total failure is reported as "every calendar", because the per-calendar
    // detail only exists when the composable got far enough to produce it.
    failed.value = [t('all calendars')]
    searched.value = true
  } finally {
    if (!controller.signal.aborted) searching.value = false
  }
}

watch(query, (q) => {
  clearTimeout(timer)
  const trimmed = q.trim()
  if (!trimmed) {
    inflight?.abort()
    results.value = []
    failed.value = []
    truncated.value = false
    searching.value = false
    searched.value = false
    return
  }
  timer = setTimeout(() => void run(trimmed), DEBOUNCE_MS)
})

onBeforeUnmount(() => {
  clearTimeout(timer)
  inflight?.abort()
})
</script>

<style scoped>
.event-search {
  padding: 0 0.75rem 0.5rem;
}

/* Visible to a screen reader, not on screen: the placeholder is not a label,
   it disappears as soon as anything is typed. */
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.search-input {
  width: 100%;
  padding: 0.35rem 0.5rem;
  font: inherit;
  font-size: 0.85rem;
  border: 1px solid var(--oc-role-outline-variant, #ccc);
  border-radius: 4px;
  background: var(--oc-role-surface-container-high, #f5f5f5);
  color: var(--oc-role-on-surface, #1a1a1a);
}

.search-input:focus {
  outline: none;
  border-color: var(--oc-role-primary, #0082c9);
  box-shadow: 0 0 0 2px rgba(0, 130, 201, 0.25);
}

.search-status,
.search-failed,
.search-truncated {
  margin: 0.4rem 0 0;
  font-size: 0.78rem;
  color: var(--oc-role-on-surface-variant, #666);
}

/* Warning rather than error, as in the grid: the results shown are real, there
   are just more of them than the expansion would produce. */
.search-truncated {
  color: var(--oc-role-on-warning-container, #5c3d00);
}

.search-failed {
  color: var(--oc-role-error, #e9322d);
}

.result-list {
  list-style: none;
  margin: 0.35rem 0 0;
  padding: 0;
  max-height: 40vh;
  overflow-y: auto;
}

.result {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  border-radius: 4px;
  padding: 0.3rem 0.4rem;
  cursor: pointer;
  font: inherit;
  color: inherit;
}

.result:hover {
  background: var(--oc-role-surface-container-high, #ededed);
}

.result:focus-visible {
  outline: 2px solid var(--oc-role-primary, #0082c9);
  outline-offset: -2px;
}

.result-title {
  font-size: 0.85rem;
  font-weight: 500;
}

.result-meta {
  font-size: 0.75rem;
  color: var(--oc-role-on-surface-variant, #666);
}
</style>
