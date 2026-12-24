/** The setting that holds that the user has closed the hint about the home screen. */
export const HINT_SETTING = 'installHintClosed'

/** The parts of `navigator` that are used here. `standalone` exists on Apple devices only. */
export interface Device {
  userAgent: string
  maxTouchPoints: number
  standalone?: boolean
}

/**
 * Whether the app runs in a browser of an iPhone or iPad and not from the
 * home screen. `standalone` is there on those devices only, and false in the browser.
 */
export function canBeAdded(device: Device): boolean {
  if (device.standalone !== false) return false
  // An iPad says that it is a Mac, but no Mac has a touch screen.
  return /iPhone|iPad|iPod/.test(device.userAgent) || (device.userAgent.includes('Macintosh') && device.maxTouchPoints > 1)
}
