import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readApiKey } from './key'

// The brief asks for the key in a file the code reads. CoderPad also exports an
// OPENAI_API_KEY of its own that OpenAI refuses, so the file has to win (ADR 79).
// Scout, the e2e runner and the simulations all get their key from this one function.

const FROM_FILE = 'sk-from-the-file'
const FROM_ENV = 'sk-from-the-environment'

// A new folder holding a .env file with this text, or no .env file at all. → the folder's path
function folderWith(dotenv?: string) {
  const folder = mkdtempSync(join(tmpdir(), 'scout-key-'))
  if (dotenv !== undefined) writeFileSync(join(folder, '.env'), dotenv)
  return folder
}

describe('where the API key comes from', () => {
  it('uses the key in .env before the one in the environment', () => {
    const folder = folderWith(`OPENAI_API_KEY=${FROM_FILE}\n`)

    expect(readApiKey(folder, { OPENAI_API_KEY: FROM_ENV })).toBe(FROM_FILE)
  })

  it('reads a quoted key without its quotes', () => {
    const folder = folderWith(`OPENAI_API_KEY="${FROM_FILE}"\n`)

    expect(readApiKey(folder, {})).toBe(FROM_FILE)
  })

  it('uses the environment when there is no .env file', () => {
    expect(readApiKey(folderWith(), { OPENAI_API_KEY: FROM_ENV })).toBe(FROM_ENV)
  })

  it.each([
    ['holds other settings only', 'SCOUT_NOW=2026-07-15T15:30:00Z\n'],
    ['leaves the key empty', 'OPENAI_API_KEY=\n'],
  ])('uses the environment when .env %s', (_what, dotenv) => {
    expect(readApiKey(folderWith(dotenv), { OPENAI_API_KEY: FROM_ENV })).toBe(FROM_ENV)
  })

  it('finds no key when neither place has one', () => {
    expect(readApiKey(folderWith(), {})).toBeUndefined()
  })
})
