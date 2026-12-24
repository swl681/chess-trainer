/**
 * The part of the build that makes the app installable: it lists the finished
 * files in the service worker (src/pwa/sw.js) and marks the page with the
 * version of the build.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Plugin } from 'vite'

/** What a service worker has to know about its build. See src/pwa/sw.js. */
export interface BuildFiles {
  version: string
  /** The files the app needs to start: path and SHA-256. */
  shell: Record<string, string>
  /** The files of the chess engine, which are kept later than the others. */
  engine: Record<string, string>
}

const read = (name: string) => readFileSync(new URL(`../src/pwa/${name}`, import.meta.url), 'utf8')
const sha256 = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex')

/** The text of the service worker for these files. */
export function workerSource(files: BuildFiles): string {
  return read('sw.js').replace('= __BUILD__', () => `= ${JSON.stringify(files)}`)
}

/** Marks the page in `dir` with the version of its build and writes the service worker next to it. */
export function writeServiceWorker(dir: string): BuildFiles {
  const paths = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll('\\', '/'))
    .filter((path) => path !== 'sw.js' && !path.endsWith('.map'))
    .sort()
  const hash = (path: string) => sha256(readFileSync(join(dir, path)))
  // The version covers every file and the worker itself.
  const version = sha256([read('sw.js'), ...paths.map((path) => `${path} ${hash(path)}`)].join('\n')).slice(0, 12)
  const page = join(dir, 'index.html')
  const html = readFileSync(page, 'utf8')
  if (!html.includes('</head>')) throw new Error('index.html has no </head> to put the version before')
  writeFileSync(page, html.replace('</head>', () => `  <meta name="app-version" content="${version}" />\n  </head>`))

  const files: BuildFiles = { version, shell: {}, engine: {} }
  for (const path of paths) {
    const group = path.includes('stockfish') ? files.engine : files.shell
    group[path === 'index.html' ? './' : path] = hash(path)
  }
  writeFileSync(join(dir, 'sw.js'), workerSource(files))
  return files
}

/**
 * Adds the service worker to a build. With `remove` the build gets the worker
 * that removes itself instead, and its page does not register one.
 */
export function serviceWorker({ remove = false } = {}): Plugin {
  let dir = ''
  return {
    name: 'chess-trainer:service-worker',
    apply: 'build',
    configResolved(config) {
      dir = resolve(config.root, config.build.outDir)
    },
    // After every file is on the disk, the ones from public/ included.
    closeBundle() {
      if (remove) writeFileSync(join(dir, 'sw.js'), read('sw-remove.js'))
      else writeServiceWorker(dir)
    },
  }
}
