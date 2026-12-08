import { setTimeout as sleep } from 'node:timers/promises'

// The Sierra flower mark: 36 columns by 18 rows of half-block characters, so each text row
// holds two rows of the picture.
const MARK = [
  '               ▄▄██▄▄',
  '            ▄████▀▀████▄',
  '           ██▀        ▀█▄',
  '   ▄▄█████▄█            █▄█████▄▄',
  '▄████▀    ▄██▀▀▀█▄▄█▀▀███▄    ▀████▄',
  '███▀     ██▀    ▄██▄    ▀██     ▀███',
  '███      ██ ▄▄▄█▀  ▀█▄▄▄ █▀      ███',
  '▀██   ▄█▀▀██▀          ▀██▀██▄   ██▀',
  '  ▀█▄██▀  ▀█   ▄████▄   █▀  ▀██▄█▀',
  '  ▄█▀██▄  ▄█   ▀████▀   █   ▄██▀█▄',
  '▄██   ▀█▄ ██▄    ▀▀    ▄██▄▄█▀   ██',
  '███      ██▀▀▀▀▄▄  ▄▄▀▀▀▀██      ███',
  '███▄     ██▄    ▀██▀    ▄██     ▄███',
  '▀████▄    ███▄▄▄▄▀▀▄▄▄▄██▀    ▄████▀',
  '  ▀▀▀█████▀█▀▀▀      ▀▀▀█▀█████▀▀',
  '           ██▄        ▄██',
  '            ▀███▄▄▄▄███▀',
  '              ▀▀███▀▀▀',
]
const WORDMARK = 'S I E R R A   O U T F I T T E R S'

// Raw codes, not util.styleText: the mark is green even when NO_COLOR is set.
const GREEN = '\x1b[32m'
const BRIGHT_GREEN = '\x1b[92m'
const RESET = '\x1b[0m'
const HIDE_CURSOR = '\x1b[?25l'
const SHOW_CURSOR = '\x1b[?25h'
const BACK_TO_TOP = `\x1b[${MARK.length - 1}A\r` // from the mark's last row to the start of its first

const FRAME_MS = 40
const RADIUS_STEP = 0.6 // with FRAME_MS, the bloom takes about a second
const EDGE = 1.5 // how far in from the bloom's rim the bright ring reaches

// The centre of the mark, and the distance from it to the farthest corner. A cell is twice
// as tall as it is wide, so columns count half.
const CENTRE_X = (36 - 1) / 2
const CENTRE_Y = (MARK.length - 1) / 2
const FULL_RADIUS = Math.hypot(CENTRE_X / 2, CENTRE_Y) + 1

// radius → the mark with only the cells inside that radius drawn, in green, and the ring
// just inside the rim in bright green
const frame = (radius: number) =>
  MARK.map((row, y) =>
    row
      .split('') // half-blocks are one UTF-16 unit each
      .map((cell, x) => {
        const distance = Math.hypot((x - CENTRE_X) / 2, y - CENTRE_Y)
        if (cell === ' ' || distance > radius) return ' '
        return `${distance > radius - EDGE ? BRIGHT_GREEN : GREEN}${cell}${RESET}`
      })
      .join(''),
  ).join('\n')

/**
 * Prints the Sierra mark with two blank lines above and below it, then the store's name.
 * @param options.animate True in a terminal: the mark blooms outward from its centre in
 * green, with the cursor hidden meanwhile. False for piped output, which gets the mark as
 * plain text with no escape codes.
 * @param options.write Writes text to the screen as it is, with no line break added.
 * @param options.wait Pauses between frames. Tests pass a fake, so they do not really wait.
 */
export async function showLogo(options: { animate: boolean; write: (text: string) => void; wait?: (ms: number) => Promise<void> }): Promise<void> {
  const wait = options.wait ?? ((ms: number) => sleep(ms))
  options.write('\n\n')
  if (!options.animate) {
    options.write(`${MARK.join('\n')}\n\n\n${WORDMARK}\n`)
    return
  }

  options.write(HIDE_CURSOR)
  try {
    // Each frame is drawn over the one before. The bloom only grows, so nothing needs erasing.
    for (let radius = 0; radius <= FULL_RADIUS; radius += RADIUS_STEP) {
      options.write(frame(radius) + BACK_TO_TOP)
      await wait(FRAME_MS)
    }
  } finally {
    options.write(SHOW_CURSOR)
  }
  options.write(`${frame(FULL_RADIUS + EDGE)}\n\n\n${WORDMARK}\n`) // past the rim, so no bright ring is left
}
