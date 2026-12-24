/** How handing a file to the user ended. */
export type SaveOutcome =
  /** Downloaded, or taken by an app from the share sheet. */
  | 'saved'
  /** The user closed the share sheet. */
  | 'cancelled'
  /** The browser opens the share sheet only right after a tap, and this one was too long ago. */
  | 'tap-again'

/**
 * Whether the file should go through the share sheet: on a phone or tablet
 * that can share files. On an iPhone that leads to "Save to Files", while a
 * download from a page is easy to lose there. With a mouse, a download is
 * what people expect.
 */
export function prefersShareSheet(file: File): boolean {
  try {
    return (
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] }) &&
      window.matchMedia('(pointer: coarse)').matches
    )
  } catch {
    return false
  }
}

/** Downloads a file with the name it has. */
export function downloadFile(file: File): void {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  link.click()
  link.remove()
  // The browser may still be reading it, so the address stays valid for a while.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Gives a file to the user: through the share sheet where that is better, otherwise as a download. */
export async function saveFile(file: File): Promise<SaveOutcome> {
  if (prefersShareSheet(file)) {
    if (navigator.userActivation && !navigator.userActivation.isActive) return 'tap-again'
    try {
      await navigator.share({ files: [file] })
      return 'saved'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
      // Some browsers refuse this type of file only now.
    }
  }
  downloadFile(file)
  return 'saved'
}
