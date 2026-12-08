// Each speaker's label and the codes that draw it. Scout's green matches the mark.
// Raw codes, not util.styleText: styleText goes plain under NO_COLOR and off a terminal on
// new Node and not on old, and turning that off needs an option Node 22's types do not have.
const BOLD = '\x1b[1m'
const GREEN = '\x1b[32m'
const RESET = '\x1b[0m'
const LABEL_STYLES: Record<string, string> = { 'Scout:': BOLD + GREEN, 'You:': BOLD }
const LABEL = /^(Scout:|You:)/

/**
 * Styles the speaker's label at the start of a line, and leaves the rest as written.
 * A line that does not start with a label comes back unchanged. It styles wherever it is
 * called, so the caller decides when: the CLI calls it only for a terminal that allows colour.
 */
export function styleLabel(line: string): string {
  return line.replace(LABEL, (label) => `${LABEL_STYLES[label]}${label}${RESET}`) // 'Scout: hi' → styled 'Scout:' + ' hi'
}
