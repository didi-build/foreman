// Which persona a role's work shows as in the app (ADR 0126). Pure.
//
// The Developer's role runs two personas (D-653): Platform for `developer:infra`, else the Developer.
// The store sends that task type in place of the role.
import type { PersonaId } from "./personas.ts";

const PERSONA_OF_BOT: Readonly<Record<string, PersonaId>> = {
  triage: "product",
  council: "product",
  designer: "designer",
  developer: "developer",
  "developer:infra": "platform",
  qa: "quality",
  // A chat's calls are recorded by persona.
  product: "product",
  quality: "quality",
  platform: "platform",
};

/** The persona a role shows as, or undefined for a role this module does not know. */
export const personaOfBot = (bot: string): PersonaId | undefined => PERSONA_OF_BOT[bot];
