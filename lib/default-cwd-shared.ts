/** Whether a cwd is one of the dated scratch directories created by the default composer. */
export function isDefaultCwd(cwd: string | null | undefined): boolean {
  return typeof cwd === "string" && /(?:^|[\\/])pi-cwd[\\/]\d{8}$/.test(cwd);
}
