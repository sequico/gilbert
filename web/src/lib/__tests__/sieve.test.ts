// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  includedScript,
  includeFor,
  includeLine,
  MANAGED_INCLUDE,
  newRule,
  reorderRules,
  rulesToSieve,
  type SieveRule,
  scriptDamage,
  serverScriptOf,
  sieveComment,
  sieveString,
  sieveToRules,
  testToSieve,
  upsertRule,
} from "../sieve";

describe("sieve codec", () => {
  it("escapes strings", () => {
    expect(sieveString('a "quoted" \\ value')).toBe('"a \\"quoted\\" \\\\ value"');
  });
  it("generates tests", () => {
    expect(
      testToSieve({ type: "header", header: "subject", op: "contains", value: "hi" }),
    ).toBe('header :contains "subject" "hi"');
    expect(
      testToSieve({ type: "header", header: "x-foo", op: "notexists", value: "" }),
    ).toBe('not exists "x-foo"');
    expect(
      testToSieve({
        type: "address",
        header: "from",
        part: "domain",
        op: "is",
        value: "example.com",
      }),
    ).toBe('address :domain :is "from" "example.com"');
    expect(testToSieve({ type: "size", op: "over", value: 2048 })).toBe(
      "size :over 2048",
    );
  });
  it("round-trips rules through a script", () => {
    const rules = [
      newRule({
        id: "r1",
        name: "Newsletters",
        tests: [{ type: "header", header: "list-id", op: "exists", value: "" }],
        actions: [
          { type: "fileinto", mailbox: "Newsletters" },
          { type: "markread" },
          { type: "stop" },
        ],
      }),
      newRule({
        id: "r2",
        name: "Big",
        enabled: false,
        join: "anyof",
        tests: [{ type: "size", op: "over", value: 5_000_000 }],
        actions: [{ type: "addflag", flag: "big" }],
      }),
    ];
    const script = rulesToSieve(rules);
    expect(script).toContain('require ["fileinto", "imap4flags"];');
    expect(script).toContain('if exists "list-id"');
    expect(script).toContain('fileinto "Newsletters";');
    expect(script).toContain('addflag "\\\\Seen";');
    expect(script).toContain("# (disabled) Big");
    expect(sieveToRules(script)).toEqual(rules);
  });
  it("keeps an edited rule in its place and appends a new one", () => {
    const rules = ["r1", "r2", "r3"].map((id) => newRule({ id, name: id }));
    const renamed = { ...rules[1]!, name: "Renamed" };
    expect(upsertRule(rules, renamed).map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
    expect(upsertRule(rules, renamed)[1]!.name).toBe("Renamed");
    expect(upsertRule(rules, newRule({ id: "r4" })).map((r) => r.id)).toEqual([
      "r1",
      "r2",
      "r3",
      "r4",
    ]);
    expect(rules.map((r) => r.name)).toEqual(["r1", "r2", "r3"]);
  });
  it("refuses a rejected message at delivery, which is what the rule says", () => {
    const script = rulesToSieve([
      newRule({
        id: "r1",
        name: "No spam please",
        tests: [{ type: "header", header: "subject", op: "contains", value: "viagra" }],
        actions: [{ type: "reject", reason: "No thanks" }],
      }),
    ]);
    // `reject` would accept the message and mail a notice (RFC 5429); `ereject`
    // refuses it, and the extension it needs is required.
    expect(script).toContain('require ["ereject"];');
    expect(script).toContain('ereject "No thanks";');
    expect(script).not.toMatch(/^reject /m);
  });

  it("reports hand-written scripts as raw", () => {
    expect(sieveToRules('require ["fileinto"];\nif true { keep; }')).toBeNull();
    expect(sieveToRules("")).toEqual([]);
  });

  it("includes the server's own script on a server that keeps one", () => {
    const rules = [
      newRule({
        id: "r1",
        name: "Newsletters",
        tests: [{ type: "header", header: "list-id", op: "exists", value: "" }],
        actions: [{ type: "fileinto", mailbox: "Newsletters" }],
      }),
    ];
    const script = rulesToSieve(rules, { include: "managed" });
    expect(script).toContain('require ["fileinto", "include"];');
    expect(script).toContain(`${MANAGED_INCLUDE}\n\n# rule:`);
    expect(includedScript(script)).toBe("managed");
    expect(sieveToRules(script)).toEqual(rules);
    expect(scriptDamage(script)).toBeNull();
    // A person with no rules yet is not a truncated script.
    expect(scriptDamage(rulesToSieve([], { include: "managed" }))).toBeNull();
  });

  it("leaves the include out for a server that has no such script", () => {
    const plain = rulesToSieve([], { include: null });
    expect(plain).not.toContain("managed");
    expect(scriptDamage(plain)).toBeNull();
  });

  it("recognises the include written by an older script and keeps it editable", () => {
    const rules = [newRule({ id: "r1", name: "Newsletters" })];
    const generated = rulesToSieve(rules, { include: "managed" });
    const legacy = generated
      .replace(`${MANAGED_INCLUDE}\n\n`, "")
      .concat(`\ninclude :personal "managed";\n`);
    expect(scriptDamage(legacy)).toBeNull();
    expect(sieveToRules(legacy)).toEqual(rules);
    // Saving rewrites it in the current shape, which moves the include first.
    expect(
      includedScript(rulesToSieve(sieveToRules(legacy)!, { include: "managed" })),
    ).toBe("managed");
  });

  it("refuses a script with text after a trailing server include", () => {
    const text = rulesToSieve([newRule({ id: "r1", name: "Newsletters" })]);
    const legacy = `${text}\ninclude :personal "managed";\nkeep;\n`;
    expect(scriptDamage(legacy)).toBe("has lines after the server's include");
  });

  it("chooses the server script to include and how it changes with out of office", () => {
    expect(serverScriptOf([{ name: "vacation" }, { name: "managed" }])?.name).toBe(
      "managed",
    );
    expect(includeFor([{ name: "managed", isActive: false }], undefined)).toBe("managed");
    expect(includeFor([{ name: "vacation", isActive: false }], undefined)).toBeNull();
    expect(includeFor([{ name: "vacation", isActive: false }], undefined, true)).toBe(
      "vacation",
    );
    expect(
      includeFor([{ name: "vacation", isActive: true }], undefined, false),
    ).toBeNull();
    const withVacation = rulesToSieve([], { include: "vacation" });
    expect(includeFor([{ name: "vacation", isActive: false }], withVacation)).toBe(
      "vacation",
    );
    expect(includeLine("vacation")).toBe('include :personal :optional "vacation";');
  });

  it("flattens a comment value, since a comment cannot be escaped", () => {
    expect(sieveComment("a\r\nb\rc")).toBe("a b c");
  });

  it("cannot forge a rule out of a disabled rule's name", () => {
    // A newline in the name would start a second line, and the parser reads a
    // `# rule:` line back as a rule that was never in the UI.
    const name = 'x\n# rule:{"id":"evil","enabled":true,"tests":[],"actions":[]}';
    const script = rulesToSieve([
      newRule({ id: "r1", name, enabled: false, tests: [], actions: [] }),
    ]);
    expect(script.split("\n").filter((l) => l.startsWith("# rule:"))).toHaveLength(1);
    expect(sieveToRules(script)?.map((r) => r.id)).toEqual(["r1"]);
  });
});

describe("reordering rules", () => {
  const ids = (rs: SieveRule[]) => rs.map((r) => r.id);
  const list = ["a", "b", "c", "d"].map((id) => newRule({ id }));

  it("drops a rule above or below the card it was dropped on", () => {
    expect(ids(reorderRules(list, "a", "c", false))).toEqual(["b", "a", "c", "d"]);
    expect(ids(reorderRules(list, "a", "c", true))).toEqual(["b", "c", "a", "d"]);
    expect(ids(reorderRules(list, "d", "a", false))).toEqual(["d", "a", "b", "c"]);
    expect(ids(reorderRules(list, "b", "d", true))).toEqual(["a", "c", "d", "b"]);
  });
  it("leaves the list alone when the drop goes nowhere", () => {
    expect(reorderRules(list, "a", "a", true)).toBe(list);
    expect(reorderRules(list, "a", "zz", true)).toBe(list);
    expect(reorderRules(list, "zz", "a", true)).toBe(list);
    expect(ids(list)).toEqual(["a", "b", "c", "d"]);
  });
});
