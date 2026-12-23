/**
 * The one place the product brand is defined. TVC rebrand (TVC-212).
 * Internals (package names, API paths, env vars, DB, data folders, plugin ids)
 * deliberately keep their upstream "paperclip" names. Static files that cannot
 * import this (ui/index.html, ui/public/site.webmanifest, favicon/icons) must
 * be kept in step by hand; `ui/src/brand.test.ts` checks they match.
 */
export const BRAND = {
  name: "TVC",
  shortName: "TVC",
  description: "TVC: the AI company that runs itself",
  /** Dark surface and accent from the TVC website palette. */
  themeColor: "#141210",
  accentColor: "#c22b2f",
  /** Original upstream project, kept for the MIT licence notice. */
  upstreamName: "Paperclip",
} as const;
