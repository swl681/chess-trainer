import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { assetNames } from './build/engineFiles.ts'
import { serviceWorker } from './build/serviceWorker.ts'

export default defineConfig({
  // Relative asset paths so the build works at a domain root or in a subfolder.
  base: './',
  build: {
    // Safari 15.4 is the oldest iPhone browser the styles are written for. The
    // default is newer and writes media queries as (width <= 30rem), which
    // iOS before 16.4 ignores as a whole.
    target: ['chrome107', 'edge107', 'firefox104', 'safari15.4', 'ios15.4'],
    rolldownOptions: { output: { assetFileNames: assetNames(import.meta.dirname) } },
  },
  // SERVICE_WORKER=remove makes a build that takes the service worker away again, see docs/PLAN.md.
  plugins: [react(), serviceWorker({ remove: process.env.SERVICE_WORKER === 'remove' })],
  test: {
    // The drill tests replay whole games, about 2 s each on an idle machine.
    testTimeout: 20_000,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
  },
})
