import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("dashboard padding uses a 4 px spacing grid", () => {
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|[;{])\s*(padding(?:-[a-z]+)*)\s*:\s*([^;}]+)/gm);
  let count = 0;
  for (const [, property, value] of declarations) {
    count++;
    for (const [, amount] of value.matchAll(/(-?(?:\d*\.)?\d+)px\b/g)) {
      assert.ok(Number(amount) % 4 === 0, `${property}: ${value.trim()}`);
    }
  }
  assert.ok(count > 0, "should find padding rules");
});
