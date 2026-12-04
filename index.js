/**
 * Harness tweaks — host half.
 *
 * The plugin is browser-only: it reads the published Session status source and
 * the sidebar's viewing store, synthesizes two short audio cues in the page,
 * and writes the durable Workspace order through the shared Workspace
 * Controller client service. It registers no Host service, tool, projection,
 * or Session event and never touches conversation data, so this half only
 * satisfies the bundle's package entry.
 */
export function apply() {}
