import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Relative asset paths so the build works at a domain root or in a subfolder.
  base: './',
  build: {
    // Safari 15.4 is the oldest iPhone browser the styles are written for. The
    // default is newer and writes media queries as (width <= 30rem), which
    // iOS before 16.4 ignores as a whole.
    target: ['chrome107', 'edge107', 'firefox104', 'safari15.4', 'ios15.4'],
  },
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
  },
})
