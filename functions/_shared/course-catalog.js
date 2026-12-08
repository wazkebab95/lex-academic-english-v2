export const COURSE_CATALOG = Object.freeze({
  "retail-business-english": "Retail Business English",
  "ielts-academic": "IELTS Academic",
  "fex-writing": "Academic Writing",
  "engineering-english": "Electrical & Electronics Engineering"
});

const DEFAULT_COURSE_ID = "retail-business-english";

export function resolveCourseId(requestedCourseId) {
  if (requestedCourseId === undefined) return DEFAULT_COURSE_ID;
  if (typeof requestedCourseId !== "string") return null;
  return Object.prototype.hasOwnProperty.call(COURSE_CATALOG, requestedCourseId)
    ? requestedCourseId
    : null;
}
