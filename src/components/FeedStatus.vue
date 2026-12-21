<template>
  <span
    v-if="loading"
    class="mini-spinner"
    role="status"
    :aria-label="t('Loading…')"
    :title="t('Loading…')"
  />
  <span
    v-else-if="error"
    class="sub-error"
    role="img"
    :aria-label="description"
    :title="description"
  >
    ⚠
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '@/composables/useI18n'

/**
 * The status slot of a subscription row: a spinner while the feed is being
 * fetched, a warning while its last fetch is still failing, nothing otherwise.
 *
 * The two states share one slot because they are mutually exclusive: a feed
 * that is being retried right now is better described as loading, and the
 * warning comes back by itself if the retry fails too.
 *
 * The warning is the persistent half of the report. A failed fetch already
 * raises a toast, but that disappears after ten seconds, so a feed that has
 * been stale since yesterday looked identical to an empty one.
 */
const props = defineProps<{
  /** Name of the feed, so the message identifies the row it belongs to. */
  name: string
  loading?: boolean
  /** Message of the last failed fetch, absent once a fetch succeeds. */
  error?: string
}>()

const { t } = useI18n()

// Both the tooltip and the accessible name, since a pointer user hovers the
// marker and a screen reader user cannot.
//
// The `?? ''` is unreachable today and measured as such (#280): the only thing
// that reads `description` is the span above, behind `v-else-if="error"`, and a
// computed is lazy, so it is never evaluated with the prop absent. Removing it
// compiles and breaks no test - the type does not require it either, since t()
// takes unknown values.
//
// It stays because what it prevents is literally the string "undefined" in an
// accessible name, which is the kind of thing a screen reader reads out loud
// and nobody sees in review. The day this component grows a second consumer of
// `description`, that is what the alternative looks like.
const description = computed(() =>
  t('“%{name}” could not be refreshed: %{message}', {
    name: props.name,
    message: props.error ?? ''
  })
)
</script>

<style scoped>
.mini-spinner {
  width: 10px;
  height: 10px;
  flex-shrink: 0;
  border: 2px solid var(--oc-role-outline-variant, #d0d0d0);
  border-top-color: var(--oc-role-primary, #0082c9);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

/* Scoped styles rename the animation, so the keyframes have to travel with the
   component rather than stay behind in the view. */
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.sub-error {
  flex-shrink: 0;
  font-size: 0.78rem;
  line-height: 1;
  padding: 0 0.15rem;
  color: var(--oc-role-error, #c0392b);
  cursor: help;
}

/* The spin reads as "working" without the movement; the warning never moved. */
@media (prefers-reduced-motion: reduce) {
  .mini-spinner {
    animation-duration: 2.5s;
  }
}
</style>
