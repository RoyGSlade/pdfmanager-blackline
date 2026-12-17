export { lexicon, isKnownWord, isRoman } from './lexicon';
export { normalizeChars, curlyQuotes, balanceQuotes, repairOcrWord, repairOcrLine, CONFUSIONS } from './normalize';
export { decideHyphen, dehyphenateLines, measureOov, countLineEndHyphens } from './hyphen';
export type { HyphenDecision, DehyphenResult, OovStats } from './hyphen';
