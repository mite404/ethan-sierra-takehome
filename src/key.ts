import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

/**
 * Finds the OpenAI API key: the one in the folder's `.env` file, or else the one in the
 * environment. The file is read first, the reverse of the usual order, because CoderPad
 * exports an OPENAI_API_KEY of its own that OpenAI refuses (ADR 79).
 * @param folder Where to look for `.env`. Left out, the folder the program was started from.
 * @returns The key, or undefined when neither place holds one.
 */
export function readApiKey(folder = '.', env: NodeJS.Dict<string> = process.env): string | undefined {
  const path = join(folder, '.env')
  // file text -> { NAME: value }. These Node types call the result a plain object, so the
  // cast names its real shape.
  const fromFile = existsSync(path) ? (parseEnv(readFileSync(path, 'utf8')) as NodeJS.Dict<string>).OPENAI_API_KEY : undefined
  return fromFile || env.OPENAI_API_KEY || undefined // an empty key counts as no key
}
