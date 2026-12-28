// Which persona a role's work shows as in the app (ADR 0126). Pure.
import type { PersonaId } from "./personas.ts";

const PERSONA_OF_BOT: Readonly<Record<string, PersonaId>> = {
  triage: "product",
  council: "product",
  designer: "designer",
  developer: "developer",
  qa: "quality",
  // A chat's calls are recorded by persona.
  product: "product",
  quality: "quality",
};

/** The persona a role shows as, or undefined for a role this module does not know. */
export const personaOfBot = (bot: string): PersonaId | undefined => PERSONA_OF_BOT[bot];
