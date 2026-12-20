// Language registry: one table naming every language Codecelot knows,
// which server speaks it, and what it needs. The agent container mirrors
// the routing in agent/lsp.mjs; this table drives the screen (status
// list, highlighting choice, which files get language help).
// No VS Code extensions: open LSP servers only, licences recorded here.

export interface LanguageSupport {
  id: string;
  label: string;
  extensions: string[];
  languageId: string; // LSP languageId sent on didOpen
  serverKind: string; // session kind in agent/lsp.mjs
  server: string; // human name of the server
  licence: string;
  detect: string[]; // project marker files, any one counts
  needs: string; // plain requirement / honest unavailable reason
}

export const languages: LanguageSupport[] = [
  {
    id: "typescript", label: "TypeScript / JavaScript",
    extensions: [".ts", ".js", ".mjs", ".cjs"], languageId: "typescript",
    serverKind: "typescript", server: "typescript-language-server",
    licence: "Apache-2.0 / MIT", detect: ["tsconfig.json", "package.json"],
    needs: "agent container; project TypeScript wins over the bundled one",
  },
  {
    id: "react", label: "React (TSX / JSX)",
    extensions: [".tsx", ".jsx"], languageId: "typescriptreact",
    serverKind: "typescript", server: "typescript-language-server",
    licence: "Apache-2.0 / MIT", detect: ["package.json"],
    needs: "project React types (@types/react) for hook/prop checking",
  },
  {
    id: "vue", label: "Vue",
    extensions: [".vue"], languageId: "vue",
    serverKind: "vue", server: "@vue/language-server (Volar, standalone)",
    licence: "MIT", detect: ["package.json"],
    needs: "agent container; bundled 2.x standalone server, project types",
  },
  {
    id: "angular", label: "Angular templates",
    extensions: [".html"], languageId: "html",
    serverKind: "angular", server: "@angular/language-server (ngserver)",
    licence: "MIT", detect: ["angular.json"],
    needs: "Angular project with dependencies installed; server major must match @angular/core",
  },
  {
    id: "cpp", label: "C / C++",
    extensions: [".cpp", ".cc", ".cxx", ".c", ".hpp", ".hh", ".hxx", ".h"],
    languageId: "cpp",
    serverKind: "cpp", server: "clangd",
    licence: "Apache-2.0 WITH LLVM-exception",
    detect: ["compile_commands.json", ".clangd", "CMakeLists.txt"],
    needs: "compile_commands.json for real projects; Unreal engine headers are outside the container",
  },
  {
    id: "gdscript", label: "GDScript (Godot)",
    extensions: [".gd"], languageId: "gdscript",
    serverKind: "gdscript", server: "Godot editor LSP (TCP 6005)",
    licence: "MIT (Godot)", detect: ["project.godot"],
    needs: "project open in Godot on this machine; Codecelot connects, it cannot bundle Godot",
  },
];

// languageForPath names the registry entry for one file, null when the
// extension is unknown. .h counts as C++ (clangd decides per database).
export function languageForPath(filePath: string): LanguageSupport | null {
  const lower = filePath.toLowerCase();
  return languages.find((language) =>
    language.extensions.some((extension) => lower.endsWith(extension))) ?? null;
}

// languageDetected says whether project marker files include one of a
// language's detect files (basename match, any folder).
export function languageDetected(language: LanguageSupport, projectPaths: string[]): boolean {
  const names = new Set(projectPaths.map((entry) => entry.split("/").pop() ?? ""));
  return language.detect.some((marker) => names.has(marker));
}
