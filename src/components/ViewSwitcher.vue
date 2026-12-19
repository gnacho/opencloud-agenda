<template>
  <nav class="view-switcher" :aria-label="t('Views')">
    <router-link
      :to="{ name: `${APP_ID}-month` }"
      class="vs-link"
      :class="{ active: active === 'calendar' }"
    >
      {{ t('Calendar') }}
    </router-link>
    <router-link
      :to="{ name: `${APP_ID}-tasks` }"
      class="vs-link"
      :class="{ active: active === 'tasks' }"
    >
      {{ t('Tasks') }}
    </router-link>
  </nav>
</template>

<script setup lang="ts">
import { APP_ID } from '@/constants'
import { useI18n } from '@/composables/useI18n'

defineProps<{ active: 'calendar' | 'tasks' }>()

const { t } = useI18n()
</script>

<style scoped>
.view-switcher {
  display: flex;
  background: var(--oc-role-surface-container-high);
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
  margin-bottom: 0.25rem;
}

.vs-link {
  flex: 1;
  text-align: center;
  padding: 0.3rem 0.25rem;
  border-radius: 4px;
  font-size: 0.85rem;
  color: var(--oc-role-on-surface-variant);
  text-decoration: none;
  cursor: pointer;
}

.vs-link.active {
  background: var(--oc-role-primary);
  color: var(--oc-role-on-primary, #fff);
}
</style>
