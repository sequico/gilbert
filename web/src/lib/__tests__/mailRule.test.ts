// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  actionsToItems,
  describeMailRule,
  emptyActions,
  isValidSenderEntry,
  itemsToActions,
  mailRuleInvalid,
  mailRuleOf,
  mailRuleWire,
  newMailRule,
  textToValues,
  valuesText,
} from "../mailRule";

describe("native Stalwart mail rules", () => {
  it("round-trips the server's wire shape with defaults filled in", () => {
    const raw = {
      id: "mr1",
      name: "Newsletters",
      isEnabled: true,
      position: 2,
      conditions: {
        matchAll: [
          {
            "@type": "From",
            operator: "domain",
            values: { "example.com": true },
          },
        ],
        matchAny: [],
        matchNone: [],
      },
      actions: {
        moveTo: { "7": true },
        addKeywords: { $seen: true },
        stopProcessing: true,
      },
    };
    const rule = mailRuleOf(raw);
    expect(rule.conditions.matchAll[0]).toEqual(raw.conditions.matchAll[0]);
    expect(rule.actions.addKeywords).toEqual({ $seen: true });
    expect(rule.actions.discard).toBe(false);
    expect(mailRuleWire(rule)).toMatchObject({
      name: "Newsletters",
      isEnabled: true,
      position: 2,
    });
  });

  it("keeps reply and clearKeywords untouched while editing the visible actions", () => {
    const base = {
      ...emptyActions(),
      clearKeywords: true,
      reply: { subject: "Away", textBody: "Back soon", days: 7 },
    };
    const items = actionsToItems(base);
    const next = itemsToActions(
      [...items, { kind: "priority", level: "high" }, { kind: "markread" }],
      base,
    );
    expect(next.clearKeywords).toBe(true);
    expect(next.reply).toEqual(base.reply);
    expect(next.setImportance).toBe("high");
    expect(next.addKeywords).toEqual({ $seen: true });
  });

  it("splits and joins comma-separated values", () => {
    expect(textToValues("a@example.com, @example.org\nb@example.net")).toEqual({
      "a@example.com": true,
      "@example.org": true,
      "b@example.net": true,
    });
    expect(valuesText(textToValues("a, b"))).toBe("a, b");
  });

  it("describes a rule for the list", () => {
    const rule = newMailRule("inbox");
    rule.name = "Newsletters";
    rule.conditions.matchAll = [
      { "@type": "From", operator: "contains", values: { "news@example.com": true } },
    ];
    rule.actions.moveTo = { inbox: true };
    const summary = describeMailRule(rule, () => "Inbox");
    expect(summary).toContain("news@example.com");
    expect(summary).toContain("Inbox");
  });

  it("preserves fields and conditions a newer server sends", () => {
    const raw = {
      id: "mr9",
      name: "Future rule",
      isEnabled: true,
      position: 0,
      futureTop: "kept",
      conditions: {
        matchAll: [
          { "@type": "From", operator: "contains", values: { "a@example.com": true } },
          { "@type": "FutureCondition", answer: 42 },
        ],
        matchAny: [],
        matchNone: [],
      },
      actions: {
        stopProcessing: true,
        futureAction: { x: 1 },
      },
    };
    const rule = mailRuleOf(raw);
    expect(rule.conditions.matchAll).toHaveLength(1);
    expect(rule.conditions.unparsed?.matchAll).toEqual([
      { "@type": "FutureCondition", answer: 42 },
    ]);
    const wire = mailRuleWire(rule) as {
      futureTop: string;
      conditions: { matchAll: unknown[] };
      actions: { futureAction: unknown };
    };
    expect(wire.futureTop).toBe("kept");
    expect(wire.conditions.matchAll).toHaveLength(2);
    expect(wire.actions.futureAction).toEqual({ x: 1 });
  });

  it("merges two redirect rows instead of losing an address", () => {
    const base = emptyActions();
    const actions = itemsToActions(
      [
        { kind: "redirect", addresses: "one@example.com", keepCopy: true },
        { kind: "redirect", addresses: "two@example.com", keepCopy: false },
      ],
      base,
    );
    expect(actions.redirect?.addresses).toEqual({
      "one@example.com": true,
      "two@example.com": true,
    });
  });

  it("validates sender entries as addresses or @domains", () => {
    expect(isValidSenderEntry("Person@Example.com")).toBe(true);
    expect(isValidSenderEntry("@example.org")).toBe(true);
    for (const bad of ["@", "a@", "a@b@c", "with space@example.com", "@bad domain"])
      expect(isValidSenderEntry(bad)).toBe(false);
  });

  it("catches the shapes Stalwart refuses before saving", () => {
    const rule = newMailRule("inbox");
    rule.name = "Newsletters";
    expect(mailRuleInvalid(rule)).toMatch(/values/i); // empty From value
    rule.conditions.matchAll[0] = {
      "@type": "From",
      operator: "contains",
      values: { "news@example.com": true },
    };
    expect(mailRuleInvalid(rule)).toBeNull();
    rule.actions.reject = { reason: "No thanks" };
    expect(mailRuleInvalid(rule)).toMatch(/rejects mail/i); // reject with move
    rule.actions.moveTo = {};
    expect(mailRuleInvalid(rule)).toBeNull();
    rule.actions.addKeywords = { work: true };
    rule.actions.removeKeywords = { work: true };
    expect(mailRuleInvalid(rule)).toMatch(/both added and removed/i);
  });
});
