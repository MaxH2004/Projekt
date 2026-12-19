import { describe, expect, it } from "vitest";
import { assertId, fields, InvalidInput } from "./form";

describe("assertId", () => {
  it("accepts a valid UUID and rejects malformed or traversal input", () => {
    const valid = "11111111-1111-4111-8111-111111111111";
    expect(assertId(valid)).toBe(valid);
    for (const bad of ["", "not-a-uuid", "../admin"]) {
      try {
        assertId(bad, "tenancyId");
        expect.unreachable(`expected InvalidInput for ${bad}`);
      } catch (err) {
        expect(err).toBeInstanceOf(InvalidInput);
        expect((err as InvalidInput).fields).toEqual(["tenancyId"]);
      }
    }
  });
});

describe("fields", () => {
  it("reads, trims, parses money, and names invalid fields", () => {
    const data = new FormData();
    data.append("name", "  Linden Street 5  ");
    data.append("blank", "   ");
    data.append("password", "  secret  ");
    data.append("amount", "1.250,50 €");
    data.append("badAmount", "abc");
    data.append("emptyAmount", "");
    data.append("tags", "a");
    data.append("tags", "");
    data.append("tags", "b");

    const f = fields(data);
    expect(f.text("name")).toBe("Linden Street 5");
    expect(() => f.text("blank")).toThrow(InvalidInput);
    expect(f.rawText("password")).toBe("  secret  ");
    expect(() => f.rawText("missing")).toThrow(InvalidInput);
    expect(f.optionalText("blank")).toBeNull();
    expect(f.optionalText("name")).toBe("Linden Street 5");
    expect(f.money("amount")).toBe(125050);
    expect(() => f.money("badAmount")).toThrow(InvalidInput);
    expect(f.optionalMoney("emptyAmount")).toBe(0);
    expect(() => f.optionalMoney("badAmount")).toThrow(InvalidInput);
    expect(f.all("tags")).toEqual(["a", "b"]);
  });
});
