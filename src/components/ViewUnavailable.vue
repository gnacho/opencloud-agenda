<template>
  <div class="vu-view">
    <div class="vu-card" role="alert">
      <h2 class="vu-title">{{ t('This view could not be loaded') }}</h2>
      <p class="vu-text">
        {{
          t(
            'The app was updated while this tab was open, so part of it is no longer where the tab expects. Reloading fixes it.'
          )
        }}
      </p>
      <button type="button" class="vu-button" @click="reload">
        {{ t('Reload') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * What a route resolves to when its component cannot be fetched.
 *
 * Reached only after `lazyView` has already spent its one reload, so this is
 * the second failure in a row: either the deploy is still in flight or
 * something upstream is wrong. Hence a button the user presses rather than
 * another automatic reload, which would be the loop that flag exists to stop.
 *
 * Plain HTML, like every other dialog in this app - there is no `oc-*` design
 * system registered here. That also suits what this is for: it has to render in
 * the situation where the rest of the app's chunks cannot be fetched.
 */
import { useI18n } from '@/composables/useI18n'
import { reloadPage as reload } from '@/utils/reload'

const { t } = useI18n()
</script>

<style scoped>
.vu-view {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  height: 100%;
}

.vu-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
  max-width: 30rem;
  padding: 2rem;
  text-align: center;
  border: 1px solid var(--oc-color-border, #ddd);
  border-radius: 0.5rem;
}

.vu-title {
  margin: 0;
  font-size: 1.1rem;
}

.vu-text {
  margin: 0;
}

.vu-button {
  padding: 0.4rem 1rem;
  cursor: pointer;
}
</style>
