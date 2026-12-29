export const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const pad = number => String(number).padStart(2, "0");
export const dateKey = date => `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const localDate = key => new Date(`${key}T12:00:00`);
export function offset(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}
export const monday = date => offset(date, -((date.getDay() + 6) % 7));
export function atMidnight(date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}
export function eventsBetween(items, from, until) {
  return items.filter(item => isRecord(item) && !item.deleted && Date.parse(item.start) < until && Date.parse(item.end) > from)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
export function eventChange(original, title, start, end) {
  const begin = new Date(start), finish = new Date(end);
  if (!title.trim() || !Number.isFinite(+begin) || !Number.isFinite(+finish) || finish <= begin) {
    throw new Error("Enter a title and an end time after the start.");
  }
  return { ...original, id: original?.id || crypto.randomUUID(), title: title.trim(), start: begin.toISOString(), end: finish.toISOString(), dirty: true };
}
export const eventTombstone = original => ({ ...original, deleted: true, dirty: true });

// Never replace an imported field of another shape merely to add a planner entry.
export function listSlot(record, fields) {
  for (const field of fields) if (Array.isArray(record[field])) return field;
  for (const field of fields) if (!Object.hasOwn(record, field)) return field;
  let name = `kortex_${fields[0]}`;
  while (Object.hasOwn(record, name) && !Array.isArray(record[name])) name += "_";
  return name;
}
export const names = ["t", "text", "title", "name", "label", "task", "goal", "destination", "description", "note", "body", "item", "place"];
export function entryText(item) {
  if (typeof item === "string") return item;
  if (!isRecord(item)) return "";
  const key = names.find(field => typeof item[field] === "string");
  return key ? item[key] : "";
}
export const doneField = item => ["d", "done", "completed", "checked"].find(k => typeof item?.[k] === "boolean") || (item?.d == null ? "d" : "done");
export function withDone(item, value) {
  return { ...(isRecord(item) ? item : { t: entryText(item) }), [doneField(item)]: Boolean(value) };
}
export function habitDone(day, id) {
  return isRecord(day.h) && Object.hasOwn(day.h, id) ? day.h[id] === true : Array.isArray(day.kortexHabitChecks) && day.kortexHabitChecks.includes(id);
}
export function setHabitDone(day, id, done) {
  if (day.h != null && !isRecord(day.h)) throw new Error("Cannot change an unrecognized daily habit map.");
  day.h = { ...day.h, [id]: Boolean(done) };
}
export const templates = {
  task: () => ({ t: "", d: false }),
  habit: () => ({ id: crypto.randomUUID(), t: "", when: "" }),
  goal: () => ({ id: crypto.randomUUID(), t: "", a: "", w: "", f: "", q: "", s: [] }),
  step: () => ({ id: crypto.randomUUID(), t: "", d: false }),
  place: () => ({ id: crypto.randomUUID(), t: "", k: "", n: "" }),
  money: () => ({ id: crypto.randomUUID(), t: "", a: "", m: "" }),
  date: () => ({ id: crypto.randomUUID(), t: "", d: "" }),
  note: () => ({ id: crypto.randomUUID(), t: "" }),
  wish: () => ({ id: crypto.randomUUID(), t: "", d: false })
};
export function blankLike(value) {
  if (Array.isArray(value)) return [];
  if (isRecord(value)) return {};
  if (typeof value === "number") return 0;
  if (typeof value === "boolean") return false;
  return "";
}
export function newEntry(template, sample) {
  if (typeof sample === "string") return "";
  if (!isRecord(sample)) return templates[template]();
  return Object.fromEntries(Object.entries(sample).map(([key,value]) => [key, key === "id" ? crypto.randomUUID() : blankLike(value)]));
}
export function editEntry(old, template, title, patch = {}) {
  if (typeof old === "string" && !Object.keys(patch).length) return title;
  const row = isRecord(old) ? { ...old } : templates[template]();
  const name = names.find(k => typeof row[k] === "string") || "t";
  return { ...row, [name]: title, ...patch };
}
