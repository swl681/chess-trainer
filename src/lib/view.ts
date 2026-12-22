/** The screens of the app. */
export type View = 'games' | 'train' | 'progress'

/** The view that a location hash stands for: "#train" is Train, "#progress" is Progress, anything else is Games. */
export function viewFromHash(hash: string): View {
  return hash === '#train' ? 'train' : hash === '#progress' ? 'progress' : 'games'
}
