import { showLogo } from './logo'

// The logo is tested offline: an array stands in for the screen, and a fake `wait` records
// how long the bloom asked to pause, so no test really waits.

const ESC = '\x1b'
const ESCAPE_CODES = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g') // colours and cursor moves
const WORDMARK = 'S I E R R A   O U T F I T T E R S'
const GREEN = `${ESC}[32m`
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
  it('prints two blank lines, the 18-row mark, two blank lines, then the name, with no escape codes', async () => {
    const { output, waits } = await setup(false)
    const lines = output.split('\n')
    const mark = lines.slice(2, 20)

    expect(output).not.toContain(ESC)
    expect(lines.slice(0, 2)).toEqual(['', ''])
    expect(mark.every((row) => /^[ █▀▄]*[█▀▄]$/.test(row))).toBe(true) // half-blocks only, and no empty row
    expect(Math.max(...mark.map((row) => row.length))).toBe(36)
    expect(lines.slice(20, 23)).toEqual(['', '', WORDMARK])
    expect(waits).toEqual([]) // nothing to animate, so nothing to wait for
  })
})

describe('the logo in a terminal', () => {
  it('blooms for about a second and ends on the same picture a pipe gets, in green', async () => {
    const piped = (await setup(false)).output
    const { output, waits } = await setup(true)
    const total = waits.reduce((sum, ms) => sum + ms, 0)

    expect(total).toBeGreaterThan(500)
    expect(total).toBeLessThan(1500)
    expect(output).toContain(GREEN)
    expect(output.replace(ESCAPE_CODES, '').endsWith(piped.trimStart())).toBe(true)
  })

  it('hides the cursor while it blooms and always shows it again', async () => {
    const { output } = await setup(true)

    expect(output.indexOf(HIDE_CURSOR)).toBeGreaterThanOrEqual(0)
    expect(output.lastIndexOf(SHOW_CURSOR)).toBeGreaterThan(output.lastIndexOf(HIDE_CURSOR))
  })

  // Node's styleText drops colour when NO_COLOR is set, so the mark must not depend on it.
  it('is green even when NO_COLOR is set', async () => {
    const before = process.env.NO_COLOR
    process.env.NO_COLOR = '1'
    try {
      expect((await setup(true)).output).toContain(GREEN)
    } finally {
      if (before === undefined) delete process.env.NO_COLOR
      else process.env.NO_COLOR = before
    }
  })
})
