import { showLogo } from './logo'

// How the logo looks was checked by eye, once. These two cases guard what can still break
// without anyone seeing it: codes leaking into piped output, and a cursor left hidden.

const ESC = '\x1b'
const WORDMARK = 'S I E R R A   O U T F I T T E R S'
const HIDE_CURSOR = `${ESC}[?25l`
const SHOW_CURSOR = `${ESC}[?25h`

// Shows the logo as a terminal would see it (`animate`) or as a pipe would.
async function setup(animate: boolean) {
  const writes: string[] = [] // every chunk written, in order
  const waits: number[] = []
  await showLogo({
    animate,
    write: (text) => writes.push(text),
    wait: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
  })
  return { output: writes.join(''), waits }
}

describe('the logo when output is piped', () => {
  it('prints the mark and the name with no escape codes, and does not wait', async () => {
    const { output, waits } = await setup(false)

    expect(output).not.toContain(ESC)
    expect(output.trimEnd().endsWith(WORDMARK)).toBe(true)
    expect(waits).toEqual([]) // nothing to animate, so nothing to wait for
  })
})

describe('the logo in a terminal', () => {
  it('hides the cursor while it blooms and always shows it again', async () => {
    const { output } = await setup(true)

    expect(output.indexOf(HIDE_CURSOR)).toBeGreaterThanOrEqual(0)
    expect(output.lastIndexOf(SHOW_CURSOR)).toBeGreaterThan(output.lastIndexOf(HIDE_CURSOR))
  })
})
