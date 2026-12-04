import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";

const CUSTOM_INSTRUCTIONS_FILE = "pi-web-custom-instructions.md";
export const MAX_CUSTOM_INSTRUCTIONS_LENGTH = 100_000;

export function customInstructionsPath(agentDir = getAgentDir()): string {
  return join(agentDir, CUSTOM_INSTRUCTIONS_FILE);
}

/** Read the global Pi Web instructions, treating a missing file as an empty setting. */
export function readCustomInstructions(agentDir = getAgentDir()): string {
  const path = customInstructionsPath(agentDir);
  try {
    const stats = statSync(path);
    if (!stats.isFile() || stats.size > MAX_CUSTOM_INSTRUCTIONS_LENGTH * 4) {
      throw new Error("Custom instructions file is not a regular file or is too large");
    }
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export function saveCustomInstructions(instructions: string, agentDir = getAgentDir()): void {
  const path = customInstructionsPath(agentDir);
  mkdirSync(agentDir, { recursive: true });
  writePrivateFileAtomicSync(path, instructions);
}
