// Behaviour of the application schemas that stored data and callers depend on.
// Written for the zod 4.4 -> 4.6 upgrade; every fixture is small and synthetic.
import { describe, expect, it } from "vitest";
import {
  CardContentSchema,
  CreateRetroSchema,
  CreateTeamSchema,
  RetroConfigSchema,
  UpdateProfileSchema,
  parseRetroConfig,
} from "@/lib/schemas";

const FALLBACK = { allowGuests: false, voteLimit: 5 };

// Shapes createRetro() and the review phase have written to retros.config.
const createdWithTimers = {
  allowGuests: false,
  voteLimit: 7,
  phaseTimers: { write: 10, vote: 3 },
};
const createdWithoutTimers = { allowGuests: false, voteLimit: 5, phaseTimers: {} };
const createdFromTemplate = {
  allowGuests: false,
  voteLimit: 5,
  phaseTimers: { write: 5 },
  customColumns: ["İyi gidenler", "Geliştirilecekler", "Fikirler"],
};
const withReviewSnapshot = {
  ...createdWithTimers,
  previousActionReview: {
    retroName: "Sprint 41",
    items: [
      { id: "a1", content: "Write docs", assignedToName: "Ayşe", cardContent: "Docs are thin", status: "pending" },
      { id: "a2", content: "Fix CI", assignedToName: null, cardContent: null, status: "done" },
      { id: "a3", content: "Pair more", assignedToName: null, cardContent: "Silos", status: "carried" },
      { id: "a4", content: "Retire tool", assignedToName: "Mert", cardContent: null, status: "dropped" },
    ],
  },
};

describe("stored retro configs", () => {
  it.each([
    ["created with timers", createdWithTimers],
    ["created without timers", createdWithoutTimers],
    ["created from a custom template", createdFromTemplate],
    ["with a review snapshot", withReviewSnapshot],
  ])("parse unchanged when %s", (_label, config) => {
    expect(parseRetroConfig(config)).toEqual(config);
  });

  it("fills the same defaults for missing fields", () => {
    expect(parseRetroConfig({})).toEqual(FALLBACK);
    expect(parseRetroConfig({ voteLimit: 9 })).toEqual({ allowGuests: false, voteLimit: 9 });
  });

  it("drops unknown keys, which extendPhaseTimer relies on when it rewrites the config", () => {
    expect(parseRetroConfig({ ...createdWithTimers, legacyFlag: true })).toEqual(createdWithTimers);
  });

  it.each([
    ["null", null],
    ["a string", "not a config"],
    ["an array", []],
    ["a vote limit of 0", { voteLimit: 0 }],
    ["a non-integer vote limit", { voteLimit: 2.5 }],
    ["a timer above 120", { phaseTimers: { write: 121 } }],
    ["a non-string custom column", { customColumns: ["Good", 3] }],
    ["an unknown review status", { previousActionReview: { ...withReviewSnapshot.previousActionReview, items: [{ ...withReviewSnapshot.previousActionReview.items[0], status: "archived" }] } }],
    ["a review item without an id", { previousActionReview: { retroName: "x", items: [{ content: "c", assignedToName: null, cardContent: null, status: "done" }] } }],
  ])("falls back to the defaults for %s", (_label, config) => {
    expect(parseRetroConfig(config)).toEqual(FALLBACK);
  });

  it("reports the failing path for invalid review items", () => {
    const result = RetroConfigSchema.safeParse({
      previousActionReview: { retroName: "x", items: [{ id: "a", content: "c", assignedToName: null, cardContent: null, status: "archived" }] },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(["previousActionReview", "items", 0, "status"]);
  });
});

describe("form and input schemas", () => {
  const teamId = "3f2b9c1a-0000-4000-8000-000000000001";

  it("coerces form strings and applies defaults when creating a retro", () => {
    expect(CreateRetroSchema.parse({ name: "  Sprint 42 ", teamId, templateType: "start_stop" })).toEqual({
      name: "Sprint 42",
      teamId,
      templateType: "start_stop",
      voteLimit: 5,
      writeTimerMinutes: 0,
      voteTimerMinutes: 0,
    });
    expect(
      CreateRetroSchema.parse({ name: "R", teamId, templateType: "t", voteLimit: "8", writeTimerMinutes: "15", voteTimerMinutes: "4" }),
    ).toMatchObject({ voteLimit: 8, writeTimerMinutes: 15, voteTimerMinutes: 4 });
  });

  it.each([
    ["an empty name", { name: "", teamId, templateType: "t" }, "Name required"],
    ["an invalid team id", { name: "R", teamId: "nope", templateType: "t" }, "Invalid team"],
  ])("keeps the user-facing message for %s", (_label, input, message) => {
    const result = CreateRetroSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe(message);
  });

  it("keeps card content messages and trimming", () => {
    expect(CardContentSchema.parse("  hello  ")).toBe("hello");
    expect(CardContentSchema.safeParse("   ").error?.issues[0].message).toBe("Card cannot be empty");
    expect(CardContentSchema.safeParse("x".repeat(1001)).error?.issues[0].message).toBe("Card too long (max 1000 chars)");
    expect(CardContentSchema.safeParse("x".repeat(1000)).success).toBe(true);
  });

  it("keeps team and profile name rules", () => {
    expect(CreateTeamSchema.parse({ name: " Ekip " })).toEqual({ name: "Ekip" });
    expect(CreateTeamSchema.safeParse({ name: "x".repeat(81) }).success).toBe(false);
    expect(UpdateProfileSchema.safeParse({ fullName: "" }).error?.issues[0].message).toBe("Name required");
  });
});
