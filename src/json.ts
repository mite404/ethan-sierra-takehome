/**
 * Reads JSON text that came from outside the app, such as the model or OpenAI.
 * @returns The parsed value, or undefined when the text is not JSON. No JSON text parses to
 * undefined, so that answer always means "not JSON".
 */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
