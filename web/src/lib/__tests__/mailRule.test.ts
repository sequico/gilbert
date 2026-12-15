// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  actionsToItems,
  describeMailRule,
  emptyActions,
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

  it("catches the shapes Stalwart refuses before saving", () => {
    const rule = newMailRule("inbox");
    rule.name = "Newsletters";
    expect(mailRuleInvalid(rule)).toBe(true); // empty From value
    rule.conditions.matchAll[0] = {
      "@type": "From",
      operator: "contains",
      values: { "news@example.com": true },
    };
    expect(mailRuleInvalid(rule)).toBe(false);
    rule.actions.reject = { reason: "No thanks" };
    expect(mailRuleInvalid(rule)).toBe(true); // reject with move
    rule.actions.moveTo = {};
    expect(mailRuleInvalid(rule)).toBe(false);
    rule.actions.addKeywords = { work: true };
    rule.actions.removeKeywords = { work: true };
    expect(mailRuleInvalid(rule)).toBe(true);
  });
});
