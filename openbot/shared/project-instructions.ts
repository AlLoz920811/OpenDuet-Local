export const MAX_PROJECT_PATHS = 20;
export const PROJECT_INSTRUCTIONS_TOOL = "computer_project_instructions";
export const PROJECT_INSTRUCTIONS_DESCRIPTION =
  "Read the AGENTS.md files for workspace-relative file paths from broadest to most specific. A guide applies only within its directory. For a terminal write with known paths, set shell to true. To create a requested folder set directory=true and pass its single workspace-relative path. Set both directory and shell for a new project at an explicitly chosen location. For a new development project without a specified path use Sandbox/<contextual-name> with shell=true. Pass the returned revision to the edit.";

export type ProjectInstructions = {
  paths: string[];
  files: { path: string; text: string }[];
  revision: string;
  guidance: string;
};

export type ProjectInstructionsRequired = {
  ok: false;
  refused: true;
  reason: string;
  projectInstructions: ProjectInstructions;
};
