import { STRUCTURE_MESSAGES_ES, STRUCTURE_WARNINGS_ES } from "./structureMessagesEs";

type Table = ReadonlyArray<readonly [string, string]>;
interface Entry { readonly pattern: RegExp; readonly names: readonly string[]; readonly spanish: string }

const PLACEHOLDER = /\{[A-Za-z]+\}/g;
const compile = (table: Table): readonly Entry[] => table.map(([english, spanish]) => ({
  pattern: new RegExp(`^${english.split(PLACEHOLDER).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)")}$`, "s"),
  names: english.match(PLACEHOLDER) ?? [],
  spanish,
}));
const errors = compile(STRUCTURE_MESSAGES_ES);
const warnings = compile(STRUCTURE_WARNINGS_ES);

function translate(message: string, entries: readonly Entry[]): string {
  for (const { pattern, names, spanish } of entries) {
    const match = pattern.exec(message);
    if (!match) continue;
    // A variable part can be the name of a field. Atom labels and numbers match nothing and stay as they are, and so do
    // the technical details, which are only useful to report the problem.
    return spanish.replace(PLACEHOLDER, (name) => {
      const value = match[names.indexOf(name) + 1] ?? "";
      return name === "{detail}" ? value : translate(value, entries);
    });
  }
  return message;
}

/** Shows an error of the viewer in the chosen language. An unknown message keeps its wording, so none is ever hidden. */
export const localizeStructureError = (message: string, language: "es" | "en"): string => (language === "es" ? translate(message, errors) : message);

/** The same for the notices of an opened file. */
export const localizeStructureWarning = (warning: string, language: "es" | "en"): string => (language === "es" ? translate(warning, warnings) : warning);
