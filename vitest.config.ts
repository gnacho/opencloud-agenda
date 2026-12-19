import { defineConfig } from 'vitest/config'
import path from 'path'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // Component specs mount real .vue files, which have to be compiled first.
  plugins: [vue()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    include: ['src/**/*.{test,spec}.ts'],
    environment: 'happy-dom',
    // Pinned so the all-day/DST cases in eventFormat.test.ts exercise a zone that
    // actually has a spring-forward change — under UTC they would pass vacuously.
    env: { TZ: 'Europe/Berlin' },
  },
})
