// Reads the chat's own instructions (ADR 0128), contracts/chat.yaml, and composes them with the
// personas: Product alone for the main chat, and every persona for a thread, Product first. The two
// texts never change while the service runs, so they stay in the prompt cache.
import { parse } from "yaml";

import {
  composeDiscussionInstructions,
  composeInstructions,
} from "../../core/personas.ts";
import { readBundledFile } from "../bundle-files/files.ts";
import { readPersonas } from "./personas.ts";

export const CHAT_FILE = "contracts/chat.yaml";

export interface ChatInstructions {
  main: string;
  thread: string;
}

export function readChatInstructions(): ChatInstructions {
  const file = parse(readBundledFile(CHAT_FILE).toString("utf8")) as Record<
    string,
    unknown
  > | null;
  const textOf = (name: keyof ChatInstructions): string => {
    const value = file?.[name];
    if (typeof value !== "string" || value.trim() === "")
      throw new Error(`${CHAT_FILE} has no text under ${name}`);
    return value;
  };
  const personas = readPersonas();
  return {
    main: composeInstructions({ personas, persona: "product", task: textOf("main") }),
    thread: composeDiscussionInstructions({
      personas,
      chair: "product",
      task: textOf("thread"),
    }),
  };
}
