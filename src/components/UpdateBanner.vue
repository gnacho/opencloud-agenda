<template>
  <div v-if="updateAvailable" class="ub-banner" role="status">
    <span class="ub-text">{{ t('A new version of Calendar has been deployed.') }}</span>
    <button type="button" class="ub-button" @click="reload">
      {{ t('Update') }}
    </button>
  </div>
</template>

<script setup lang="ts">
/**
 * Tells the user a deploy has happened, and reloads when they say so.
 *
 * Deliberately not an automatic reload. Reloading this extension reloads the
 * whole of OpenCloud, so doing it unprompted would throw away an event somebody
 * was in the middle of editing; the point of noticing early is to let them pick
 * the moment, not to pick it for them.
 *
 * It renders inside each view rather than once in a layout because an extension
 * has no layout of its own: the host owns the app root and the `<router-view>`,
 * and every view mounts its own root element. Only one view is mounted at a
 * time, so this appears once even though it is written twice.
 */
import { useI18n } from '@/composables/useI18n'
import { useUpdateAvailable } from '@/composables/useUpdateAvailable'

const { t } = useI18n()
const { updateAvailable, reload } = useUpdateAvailable()
</script>

<style scoped>
.ub-banner {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--oc-color-border, #ddd);
  border-radius: 0.375rem;
}

.ub-text {
  flex: 1 1 12rem;
}

.ub-button {
  padding: 0.3rem 0.9rem;
  cursor: pointer;
}
</style>
