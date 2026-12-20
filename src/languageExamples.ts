// One short code example per language/framework entry, shown in the
// Settings preview panel so highlighting can be checked at a glance.
// Keys are language ids from languages.ts, plus frameworkCatalog labels.

export const languageExamples: Record<string, string> = {
  typescript: `// TypeScript\ninterface Cat { name: string; lives: number }\nconst cat: Cat = { name: "Miso", lives: 9 };\nfunction greet(cat: Cat): string {\n  return \`hello \${cat.name}\`;\n}`,
  react: `// React\nimport { useState } from "react";\nexport function Counter() {\n  const [count, setCount] = useState(0);\n  return <button onClick={() => setCount(count + 1)}>{count}</button>;\n}`,
  vue: `<!-- Vue -->\n<script setup lang="ts">\nimport { ref } from "vue";\nconst count = ref(0);\n</script>\n<template><button @click="count++">{{ count }}</button></template>`,
  angular: `<!-- Angular template -->\n<section *ngIf="cat">\n  <h2>{{ cat.name }}</h2>\n  <button (click)="pet()">Pet {{ cat.lives }} lives</button>\n</section>`,
  svelte: `<!-- Svelte -->\n<script lang="ts">\n  let count = $state(0);\n</script>\n<button onclick={() => count++}>{count}</button>`,
  astro: `---\n// Astro frontmatter\nconst title = "Cats";\n---\n<h1>{title}</h1>`,
  html: `<!-- HTML -->\n<main class="card">\n  <h1>Miso</h1>\n  <p data-lives="9">A very good cat.</p>\n</main>`,
  css: `/* CSS */\n.card {\n  color: #f2a65a;\n  display: grid;\n  gap: 1rem;\n}`,
  tailwind: `<!-- Tailwind classes -->\n<div class="grid gap-4 rounded bg-zinc-900 p-4 text-amber-300">\n  Miso\n</div>`,
  json: `{\n  "name": "miso",\n  "lives": 9,\n  "indoor": true\n}`,
  yaml: `# YAML\nname: miso\nlives: 9\ntags:\n  - cat\n  - indoor`,
  markdown: `# Miso\n\nA **very** good cat with \`9\` lives.\n\n- naps\n- snacks`,
  dockerfile: `# Dockerfile\nFROM node:24-alpine\nWORKDIR /app\nCOPY . .\nCMD ["node", "server.js"]`,
  bash: `#!/usr/bin/env bash\n# Bash\nname="miso"\nif [ -n "$name" ]; then\n  echo "hello $name"\nfi`,
  prisma: `// Prisma\nmodel Cat {\n  id    Int    @id @default(autoincrement())\n  name  String\n  lives Int    @default(9)\n}`,
  cpp: `// C++\n#include <string>\nclass Cat {\n public:\n  explicit Cat(std::string name) : name_(name) {}\n  int lives() const { return 9; }\n private:\n  std::string name_;\n};`,
  gdscript: `# GDScript\nextends Node2D\n@export var speed := 120.0\nfunc _ready() -> void:\n\t$Sprite2D.show()\n\tprint("ready")`,
  python: `# Python\nfrom dataclasses import dataclass\n\n@dataclass\nclass Cat:\n    name: str\n    lives: int = 9\n\ndef greet(cat: Cat) -> str:\n    return f"hello {cat.name}"`,
  go: `// Go\npackage main\n\nimport "fmt"\n\ntype Cat struct { Name string; Lives int }\n\nfunc main() {\n\tcat := Cat{Name: "Miso", Lives: 9}\n\tfmt.Println(cat.Name)\n}`,
  rust: `// Rust\nstruct Cat { name: String, lives: u8 }\nimpl Cat {\n    fn greet(&self) -> String {\n        format!("hello {}", self.name)\n    }\n}`,
  java: `// Java\npublic record Cat(String name, int lives) {\n    public String greet() {\n        return "hello " + name;\n    }\n}`,
  kotlin: `// Kotlin\ndata class Cat(val name: String, val lives: Int = 9)\nfun greet(cat: Cat): String = "hello \${cat.name}"`,
  csharp: `// C#\npublic record Cat(string Name, int Lives = 9);\nvar cat = new Cat("Miso");\nConsole.WriteLine($"hello {cat.Name}");`,
  fsharp: `// F#\ntype Cat = { Name: string; Lives: int }\nlet cat = { Name = "Miso"; Lives = 9 }\nprintfn "hello %s" cat.Name`,
  php: `<?php\n// PHP\nfinal class Cat {\n    public function __construct(public string $name, public int $lives = 9) {}\n}\n$cat = new Cat("Miso");\necho "hello {$cat->name}";`,
  ruby: `# Ruby\nCat = Struct.new(:name, :lives, keyword_init: true)\ncat = Cat.new(name: "Miso", lives: 9)\nputs "hello #{cat.name}"`,
  swift: `// Swift\nstruct Cat {\n    let name: String\n    var lives = 9\n    func greet() -> String { "hello \\(name)" }\n}`,
  dart: `// Dart / Flutter\nclass Cat {\n  const Cat(this.name, {this.lives = 9});\n  final String name;\n  final int lives;\n}`,
  elixir: `# Elixir / Phoenix\ndefmodule Cat do\n  defstruct name: "Miso", lives: 9\n  def greet(%Cat{name: name}), do: "hello #{name}"\nend`,
  erlang: `% Erlang\n-module(cat).\n-export([greet/1]).\ngreet(Name) -> io:format("hello ~s~n", [Name]).`,
  haskell: `-- Haskell\ndata Cat = Cat { name :: String, lives :: Int }\ngreet :: Cat -> String\ngreet cat = "hello " ++ name cat`,
  scala: `// Scala\ncase class Cat(name: String, lives: Int = 9)\nval cat = Cat("Miso")\nprintln(s"hello \${cat.name}")`,
  ocaml: `(* OCaml *)\ntype cat = { name : string; lives : int }\nlet greet cat = "hello " ^ cat.name`,
  lua: `-- Lua\nlocal Cat = { name = "Miso", lives = 9 }\nfunction Cat:greet()\n  return "hello " .. self.name\nend`,
  zig: `// Zig\nconst std = @import("std");\nconst Cat = struct { name: []const u8, lives: u8 = 9 };\npub fn main() void {\n    std.debug.print("hello\\n", .{});\n}`,
  julia: `# Julia\nstruct Cat\n    name::String\n    lives::Int\nend\ngreet(cat::Cat) = "hello $(cat.name)"`,
  r: `# R\ncat <- list(name = "Miso", lives = 9)\ngreet <- function(cat) paste("hello", cat$name)\nprint(greet(cat))`,
  perl: `# Perl\nuse strict;\nuse warnings;\nmy $cat = { name => "Miso", lives => 9 };\nprint "hello $cat->{name}\\n";`,
  clojure: `;; Clojure\n(def cat {:name "Miso" :lives 9})\n(defn greet [cat]\n  (str "hello " (:name cat)))`,
  powershell: `# PowerShell\n$cat = @{ Name = "Miso"; Lives = 9 }\nif ($cat.Lives -gt 0) {\n  Write-Host "hello $($cat.Name)"\n}`,
  solidity: `// Solidity\ncontract Cat {\n    string public name = "Miso";\n    uint8 public lives = 9;\n}`,
};

export const frameworkExamples: Record<string, string> = {
  "Next.js": `// Next.js\nimport Link from "next/link";\nexport default function Page() {\n  return <Link href="/cats">Cats</Link>;\n}`,
  "Nuxt": `<!-- Nuxt -->\n<script setup lang="ts">\nconst { data } = await useFetch("/api/cats");\n</script>\n<template><pre>{{ data }}</pre></template>`,
  "Django / Flask / FastAPI": `# FastAPI\nfrom fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/cats")\ndef cats() -> list[str]:\n    return ["Miso"]`,
  "Spring": `// Spring\n@RestController\nclass CatController {\n    @GetMapping("/cats")\n    List<String> cats() { return List.of("Miso"); }\n}`,
  "Laravel": `<?php\n// Laravel route\nRoute::get("/cats", function () {\n    return ["Miso"];\n});`,
  "Rails": `# Rails\nclass CatsController < ApplicationController\n  def index\n    render json: ["Miso"]\n  end\nend`,
  "ASP.NET / Unity": `// ASP.NET\nvar builder = WebApplication.CreateBuilder(args);\nvar app = builder.Build();\napp.MapGet("/cats", () => new[] { "Miso" });\napp.Run();`,
  "Flutter": `// Flutter\nimport "package:flutter/material.dart";\nclass CatCard extends StatelessWidget {\n  const CatCard({super.key});\n  @override\n  Widget build(BuildContext context) => const Text("Miso");\n}`,
  "Phoenix": `# Phoenix\ndefmodule CatsWeb.CatController do\n  use CatsWeb, :controller\n  def index(conn, _params), do: json(conn, ["Miso"])\nend`,
  "Unreal Engine": `// Unreal C++\nUCLASS()\nclass AMyCat : public AActor {\n  GENERATED_BODY()\n public:\n  UPROPERTY(EditAnywhere) int32 Lives = 9;\n};`,
  "Qt": `// Qt C++\n#include <QObject>\nclass Cat : public QObject {\n  Q_OBJECT\n  Q_PROPERTY(int lives READ lives)\n public:\n  int lives() const { return 9; }\n};`,
  "Godot": `# Godot GDScript\nextends CharacterBody2D\n@export var speed := 300.0\nfunc _physics_process(delta: float) -> void:\n\tvelocity.x = speed\n\tmove_and_slide()`,
};

// exampleForLanguage returns the preview code for one language id.
export function exampleForLanguage(id: string): string {
  return languageExamples[id] ?? "// No example yet.";
}
// exampleForFramework returns the preview code for one framework label.
export function exampleForFramework(label: string): string {
  return frameworkExamples[label] ?? "// No example yet.";
}
