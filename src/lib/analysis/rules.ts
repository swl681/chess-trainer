/**
 * Number of the rules by which games are analysed. Raise it when a change
 * makes earlier analyses worth redoing: every stored game is then analysed
 * again the next time the analysis runs. Until its turn comes, a game keeps
 * its earlier analysis, mistakes and review cards.
 *
 * 1: Everything before the number was recorded.
 * 2: Each game is searched independently of the others, and a missed mate in
 *    one is flagged even when a slower mate remains.
 */
export const ANALYSIS_RULES = 2
