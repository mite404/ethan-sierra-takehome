// One line per promo code Scout issued. Marketing matches the code a customer uses at
// checkout against these lines, to see which chats led to a sale.
type IssuedCode = { code: string; issuedAt: string; email: string | null }

// What the tools of one chat share. Only what more than one part of the app needs goes here;
// everything else stays private inside its tool. The model never sees this object.
export type Session = {
  verifiedEmail: string | null // set by the first successful order lookup
  // ponytail: in memory, gone when the CLI quits. The real record is the checkout system's.
  issuedCodes: IssuedCode[]
}

/** Starts the shared state for one chat: nobody verified, no codes issued. */
export function newSession(): Session {
  return { verifiedEmail: null, issuedCodes: [] }
}
