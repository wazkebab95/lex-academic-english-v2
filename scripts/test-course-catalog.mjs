import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync("functions/_shared/course-catalog.js", "utf8");
const { COURSE_CATALOG, resolveCourseId } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

test("omitted course selection preserves the established Retail default", () => {
  assert.equal(resolveCourseId(undefined), "retail-business-english");
});

test("accepts every explicitly supported course identifier", () => {
  for (const id of Object.keys(COURSE_CATALOG)) {
    assert.equal(resolveCourseId(id), id);
  }
  assert.equal(Object.keys(COURSE_CATALOG).length, 4);
});

test("rejects unknown, empty, null, non-string and prototype property identifiers", () => {
  for (const value of ["", "Retail Business English", "unknown-course", null, 42, {}, "constructor", "toString", "__proto__"]) {
    assert.equal(resolveCourseId(value), null, String(value));
  }
});

test("catalog cannot be mutated by callers", () => {
  assert.equal(Object.isFrozen(COURSE_CATALOG), true);
  assert.throws(() => { COURSE_CATALOG["new-course"] = "Unexpected"; }, TypeError);
});
