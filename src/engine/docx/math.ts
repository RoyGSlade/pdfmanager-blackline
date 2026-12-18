/**
 * Math text helpers: which characters mean "this is mathematics", Greek and
 * operators to LaTeX, sub/superscripts to Unicode. Used to keep equations
 * from the text layer as Unicode or LaTeX instead of mangling them.
 */

const GREEK_LOWER: Record<string, string> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'varepsilon', ϵ: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta', ϑ: 'vartheta',
  ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', ο: 'omicron', π: 'pi', ϖ: 'varpi', ρ: 'rho', ϱ: 'varrho',
  σ: 'sigma', ς: 'varsigma', τ: 'tau', υ: 'upsilon', φ: 'varphi', ϕ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega',
};
const GREEK_UPPER: Record<string, string> = {
  Γ: 'Gamma', Δ: 'Delta', Θ: 'Theta', Λ: 'Lambda', Ξ: 'Xi', Π: 'Pi', Σ: 'Sigma', Υ: 'Upsilon', Φ: 'Phi', Ψ: 'Psi', Ω: 'Omega',
};
const OPERATORS: Record<string, string> = {
  '±': '\\pm', '∓': '\\mp', '×': '\\times', '÷': '\\div', '·': '\\cdot', '∙': '\\cdot', '∑': '\\sum', '∏': '\\prod', '∫': '\\int',
  '∂': '\\partial', '∇': '\\nabla', '√': '\\sqrt', '∞': '\\infty', '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx', '≡': '\\equiv',
  '∼': '\\sim', '∝': '\\propto', '→': '\\to', '←': '\\leftarrow', '⇒': '\\Rightarrow', '⇔': '\\Leftrightarrow', '∈': '\\in', '∉': '\\notin',
  '⊂': '\\subset', '⊆': '\\subseteq', '∪': '\\cup', '∩': '\\cap', '∀': '\\forall', '∃': '\\exists', '°': '^{\\circ}', '′': "'", '″': "''",
  '−': '-', '–': '-', '⋅': '\\cdot', '∗': '*', '≪': '\\ll', '≫': '\\gg', '⟨': '\\langle', '⟩': '\\rangle', 'ℓ': '\\ell', 'ℏ': '\\hbar',
};
const MATH_CHARS = new RegExp(`[${Object.keys(GREEK_LOWER).join('')}${Object.keys(GREEK_UPPER).join('')}${Object.keys(OPERATORS).filter(k => k.length === 1 && !'′″−–·°∗'.includes(k)).join('')}]`, 'u');

/** True when the text holds Greek letters or mathematical operators. */
export function hasMathSymbols(text: string): boolean {
  return MATH_CHARS.test(text);
}

/** Private-use or replacement characters: a symbol font that did not map to Unicode. */
export function hasUnmappedGlyphs(text: string): boolean {
  return /[-�]/.test(text);
}

/** LaTeX for one piece of text (Greek and operators spelled as commands). */
const COMBINING_TO_LATEX: Record<string, string> = { '\u0302': 'hat', '\u0303': 'tilde', '\u0304': 'bar', '\u0307': 'dot', '\u0308': 'ddot', '\u030C': 'check', '\u0301': 'acute', '\u0306': 'breve', '\u20D7': 'vec' };

export function toLatex(text: string): string {
  const one = (ch: string): string => {
    if (GREEK_LOWER[ch]) return `\\${GREEK_LOWER[ch]} `;
    if (GREEK_UPPER[ch]) return `\\${GREEK_UPPER[ch]} `;
    if (OPERATORS[ch]) return OPERATORS[ch] + (OPERATORS[ch].startsWith('\\') ? ' ' : '');
    if ('%$&#_{}'.includes(ch)) return `\\${ch}`;
    return ch;
  };
  // a letter with a combining mark (ĉ, ȳ) is written \hat{c}, \bar{y}
  const chars = [...text].flatMap(c => (/\p{L}/u.test(c) ? [...c.normalize('NFD')] : [c]));
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    let t = one(chars[i]);
    let j = i + 1;
    while (j < chars.length && /[\u0300-\u036F\u20D7]/.test(chars[j])) {
      const cmd = COMBINING_TO_LATEX[chars[j]];
      if (cmd) t = `\\${cmd}{${t.trim()}}`;
      j++;
    }
    out += t;
    i = j - 1;
  }
  return out.replace(/\s+/g, ' ').replace(/ ([,.)\]}])/g, '$1').trim();
}

const SUB: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ' };
const SUP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', T: 'ᵀ', a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ', g: 'ᵍ', h: 'ʰ', j: 'ʲ', k: 'ᵏ', l: 'ˡ', m: 'ᵐ', o: 'ᵒ', p: 'ᵖ', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ', z: 'ᶻ' };

/** Unicode subscript/superscript for `text`, or undefined if some character has none. */
export function toUnicodeScript(text: string, kind: 'sub' | 'sup'): string | undefined {
  const map = kind === 'sub' ? SUB : SUP;
  let out = '';
  for (const ch of text) {
    const m = map[ch];
    if (!m) return undefined;
    out += m;
  }
  return out;
}

/** Characters that suggest a line is an equation rather than prose. */
export function mathDensity(text: string): number {
  const compact = text.replace(/\s+/g, '');
  if (!compact.length) return 0;
  let n = 0;
  for (const ch of compact) if (MATH_CHARS.test(ch) || '=+<>^|[]{}'.includes(ch)) n++;
  return n / compact.length;
}
