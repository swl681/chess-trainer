import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runAppWorker, type AppWorkerOptions } from '../lib/appWorker'
import { canBeAdded } from '../lib/homeScreen'
import { GameStore } from '../lib/store'
import { InstallHint } from './InstallHint'
import { UpdateNotice } from './UpdateNotice'

vi.mock('../lib/appWorker', async (original) => ({ ...(await original<object>()), runAppWorker: vi.fn() }))

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.head.replaceChildren()
})

it('offers a new version quietly, not during a drill, and reloads on request only', () => {
  const update = vi.fn()
  let options!: AppWorkerOptions
  vi.mocked(runAppWorker).mockImplementation((given) => {
    options = given
    return { update, stop: vi.fn() }
  })
  document.head.innerHTML = '<meta name="app-version" content="one">'
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { serviceWorker: {} }))

  const view = render(<UpdateNotice hidden={false} importing={false} analysing={false} />)
  expect(options.version).toBe('one')
  expect(screen.queryByText('A new version is ready.')).not.toBeInTheDocument()
  act(() => options.onUpdate(true))
  expect(screen.getByRole('status')).toHaveTextContent('A new version is ready.')

  view.rerender(<UpdateNotice hidden importing={false} analysing={false} />)
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument()
  view.rerender(<UpdateNotice hidden={false} importing={false} analysing />)
  expect(screen.getByRole('status')).toHaveTextContent('Reloading stops the analysis.')
  view.rerender(<UpdateNotice hidden={false} importing analysing={false} />)
  expect(screen.getByRole('status')).toHaveTextContent('Reloading stops the import.')
  view.rerender(<UpdateNotice hidden={false} importing analysing />)
  expect(screen.getByRole('status')).toHaveTextContent('Reloading stops the import and the analysis.')
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  expect(update).toHaveBeenCalledTimes(1)
  act(() => options.onUpdate(false))
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
})

it('knows an iPhone or iPad whose browser shows the app', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
  expect(canBeAdded({ userAgent: IPHONE, maxTouchPoints: 5, standalone: false })).toBe(true)
  expect(canBeAdded({ userAgent: IPHONE, maxTouchPoints: 5, standalone: true })).toBe(false)
  expect(canBeAdded({ userAgent: mac, maxTouchPoints: 5, standalone: false })).toBe(true)
  expect(canBeAdded({ userAgent: mac, maxTouchPoints: 0, standalone: false })).toBe(false)
  expect(canBeAdded({ userAgent: 'Mozilla/5.0 (Linux; Android 14)', maxTouchPoints: 5 })).toBe(false)
})

it('shows the hint about the home screen on an iPhone until it is closed, for good', async () => {
  vi.stubGlobal('navigator', { userAgent: IPHONE, maxTouchPoints: 5, standalone: false })
  const store = await GameStore.open()
  const first = render(<InstallHint store={store} />)
  expect(await screen.findByText(/tap Share, then Add to Home Screen/)).toHaveTextContent('save a backup first')
  fireEvent.click(screen.getByRole('button', { name: 'Close this hint' }))
  expect(first.container).toBeEmptyDOMElement()
  await vi.waitFor(async () => expect(await store.getSetting('installHintClosed')).toBe('1'))
  first.unmount()

  const second = render(<InstallHint store={store} />)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(second.container).toBeEmptyDOMElement()
  store.close()
})
