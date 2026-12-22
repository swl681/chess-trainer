/** The screens of the app. */
export type View = 'games' | 'train'

/** The view that a location hash stands for: "#train" is Train, anything else is Games. */
export function viewFromHash(hash: string): View {
  return hash === '#train' ? 'train' : 'games'
}
