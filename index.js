/**
 * Sound cues — host half.
 *
 * The plugin is browser-only: it reads the Client Session status source and
 * synthesizes two short audio cues in the page. It registers no Host service,
 * tool, projection, or Session event and never touches conversation data, so
 * this half only satisfies the bundle's package entry.
 */
export function apply() {}
