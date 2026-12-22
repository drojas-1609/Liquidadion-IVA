import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const guide = "GUIA_PROYECTO.md";
const changes = git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);
if (!changes.length) {
  console.log("Sin cambios preparados para el commit.");
} else {
  const diff = git("diff", "--cached", "--no-color", "--", guide);
  const updated = diff.split("\n").some(line => /^\+\| \d{2}\/\d{2}\/\d{4} \| [A-Z]+-\d+ \|/.test(line));
  if (!updated) {
    console.error("Falta una entrada nueva en la bitácora de GUIA_PROYECTO.md. Actualizala e incluí el archivo en el commit.");
    process.exitCode = 1;
  }
  const read = path => git("show", ":" + path);
  const canonical = read("AGENTS.md");
  if (["CLAUDE.md", "GEMINI.md"].some(path => read(path) !== canonical) ||
      read(".agents/rules/continuidad.md") !== "---\ntrigger: always_on\n---\n\n" + canonical.replace("](GUIA_PROYECTO.md)", "](../../GUIA_PROYECTO.md)")) {
    console.error("Las reglas de continuidad de los editores difieren. Sincronizalas antes de continuar.");
    process.exitCode = 1;
  }
  if (!process.exitCode) console.log("Entrada de bitácora y reglas compartidas verificadas.");
}
