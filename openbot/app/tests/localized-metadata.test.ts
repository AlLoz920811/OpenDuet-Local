import { expect, test } from "bun:test";
import {
  localizedConnector,
  localizedSkill,
} from "../src/lib/plugins/localized-metadata";

test("built-in Spanish presentation preserves instructions and original records", () => {
  const original = {
    slug: "find-a-document",
    title: "Find a document",
    summary:
      "Search the connected document sources for a file and read what it says.",
    instructions: "original instructions",
    origin: "catalogue",
    ownerUserId: null,
  };
  const translated = localizedSkill(original);
  expect(translated.title).toBe("Buscar un documento");
  expect(translated.instructions).toBe(original.instructions);
  expect(original.title).toBe("Find a document");
  for (const custom of [
    { ...original, title: "Mi búsqueda" },
    { ...original, summary: "Mis instrucciones" },
    { ...original, ownerUserId: "person" },
    { ...original, origin: "yours" },
  ]) {
    expect(localizedSkill(custom)).toBe(custom);
  }
});

test("connector names translate only unchanged first-party metadata", () => {
  const original = {
    key: "google-workspace",
    title: "Gmail and Google Calendar",
    summary: "Mail and calendar of whoever is asking.",
  };
  expect(localizedConnector(original).title).toBe("Gmail y Google Calendar");
  const custom = { ...original, provenance: "custom" };
  expect(localizedConnector(custom)).toBe(custom);
});
