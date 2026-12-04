export interface ContextFileContent {
  path: string;
  content: string;
}

export const CHAT_ONLY_RESOURCE_LOADER_OPTIONS = {
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: false,
  // Truthy placeholders prevent the loader from discovering configured prompt
  // files. The overrides ensure neither placeholder participates in the prompt.
  systemPrompt: " ",
  appendSystemPrompt: [" "],
  systemPromptOverride: () => undefined,
  appendSystemPromptOverride: () => [],
};

/** Preserve context-file order and include the global custom instructions as Pi's addendum. */
export function contextFilesSystemPrompt(
  files: readonly ContextFileContent[],
  addendum: readonly string[] = [],
): string {
  const context = files.map((file) => file.content).join("\n\n");
  const customInstructions = addendum.filter((text) => text.trim()).join("\n\n");
  const sections = [context];
  if (customInstructions) sections.push(`<addendum>\n${customInstructions}\n</addendum>`);
  return sections.filter(Boolean).join("\n\n");
}
