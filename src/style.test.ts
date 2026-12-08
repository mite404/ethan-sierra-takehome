import { styleLabel } from './style'

// The speaker's label at the start of a line is styled, so the two sides of the chat are easy
// to tell apart. Only a terminal gets it: the CLI does not call this for piped output.

const ESC = '\x1b'
const ESCAPE_CODES = new RegExp(`${ESC}\\[[0-9;]*m`, 'g') // colour and weight codes
const plain = (text: string) => text.replace(ESCAPE_CODES, '')

describe('styling the label at the start of a line', () => {
  it("styles Scout's label and leaves the reply after it exactly as written", () => {
    const styled = styleLabel('Scout: Delivered! Scout: says so.')

    expect(styled.startsWith(ESC)).toBe(true)
    expect(styled.endsWith(' Delivered! Scout: says so.')).toBe(true) // a label inside the reply is not one
    expect(plain(styled)).toBe('Scout: Delivered! Scout: says so.')
  })

  it("styles the customer's prompt, with the space after it left plain", () => {
    const styled = styleLabel('You: ')

    expect(styled.startsWith(ESC)).toBe(true)
    expect(styled.endsWith(' ')).toBe(true)
    expect(plain(styled)).toBe('You: ')
  })

  it('gives the two speakers different styles', () => {
    const codes = (line: string) => line.match(ESCAPE_CODES)?.join('')

    expect(codes(styleLabel('Scout: hi'))).not.toBe(codes(styleLabel('You: ')))
  })

  it('leaves a line with no label alone', () => {
    expect(styleLabel('Happy trails!')).toBe('Happy trails!')
    expect(styleLabel('Then Scout: said hi')).toBe('Then Scout: said hi')
  })

  // The orb and some terminals set NO_COLOR. The CLI decides whether to style, so the
  // function itself must not go quiet depending on where the tests run.
  it('styles whatever NO_COLOR says, because the CLI decides when to call it', () => {
    const before = process.env.NO_COLOR
    process.env.NO_COLOR = '1'
    try {
      expect(styleLabel('You: ')).toContain(ESC)
    } finally {
      if (before === undefined) delete process.env.NO_COLOR
      else process.env.NO_COLOR = before
    }
  })
})
