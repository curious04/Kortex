import assert from "node:assert/strict";
import test from "node:test";
import { atMidnight, dateKey, editEntry, entryText, eventChange, eventsBetween, eventTombstone, habitDone, listSlot, localDate, monday, newEntry, offset, setHabitDone, withDone } from "./model.mjs";

test("editing and deleting synced events keep their Google identity and mark changes dirty", () => {
  const synced = { id: crypto.randomUUID(), title: "Lunch", googleId: "linked", googleEtag: "revision", dirty: false };
  const edited = eventChange(synced, "Lunch break", "2027-01-03T11:00:00+02:00", "2027-01-03T11:30:00+02:00");
  assert.deepEqual(edited, { ...synced, dirty: true, title: "Lunch break", start: "2027-01-03T09:00:00.000Z", end: "2027-01-03T09:30:00.000Z" });
  assert.deepEqual(eventTombstone(edited), { ...edited, deleted: true });
  assert.equal(synced.dirty, false);
  assert.throws(() => eventChange(null, "Oops", edited.end, edited.start));
  const fresh = eventChange(null, "New event", edited.start, edited.end);
  assert.match(fresh.id, /^[\da-f-]{36}$/);
  assert.equal(fresh.dirty, true);
});

test("weekly views include overlapping events, exclude tombstones and use local Monday boundaries", () => {
  const start = atMidnight(monday(localDate("2027-01-03"))), end = offset(start, 7);
  assert.equal(dateKey(start), "2026-12-28");
  const overlap = { start: offset(start, -1).toISOString(), end: offset(start, 1).toISOString() };
  const ended = { ...overlap, end: start.toISOString() };
  const future = { start: end.toISOString(), end: offset(end, 1).toISOString() };
  assert.deepEqual(eventsBetween([ended, future, { ...overlap, deleted: true }, overlap], start, end), [overlap]);
});

test("new lists coexist with imported fields and prefer existing supported collections", () => {
  const record = { goals: { primary: "Example" }, items: "imported", kortex_goals: 1 };
  assert.equal(listSlot(record, ["goals", "items"]), "kortex_goals_");
  assert.equal(listSlot({ ...record, items: [] }, ["goals", "items"]), "items");
});

test("Focus goal, financial and habit edits round-trip native fields without shadow records", () => {
  const data = {
    goals: { g: [{ id: "goal-a", t: "Draw outdoors", a: "Creative", w: "Experiment", f: "Pack pencils", q: 2, s: [{ id: "step-a", t: "Practice", d: false }] }] },
    money: { i: [{ id: "line-a", t: "Materials", a: 12, m: { jan: 2 }, unit: "tokens" }] },
    setup: { habits: [{ id: "habit-a", t: "Stretch", when: "Morning" }], line: "A line", word: "Calm", name: "Example" },
    "day-2027-01-03": { top: [{ t: "Try a sketch", d: true }], h: { "habit-a": true, "habit-b": false } }
  };
  const goal = data.goals.g[0];
  assert.equal(entryText(goal), "Draw outdoors");
  goal.s[0] = withDone(editEntry(goal.s[0], "step", "Practice weekly"), true);
  assert.deepEqual(goal.s, [{ id: "step-a", t: "Practice weekly", d: true }]);
  assert.equal(goal.q, 2);
  data.money.i[0] = editEntry(data.money.i[0], "money", "Materials", { a: 24 });
  assert.deepEqual(data.money.i[0], { id: "line-a", t: "Materials", a: 24, m: { jan: 2 }, unit: "tokens" });
  const blank = newEntry("money", data.money.i[0]);
  assert.deepEqual(blank.m, {});
  assert.equal(blank.a, 0);
  assert.notEqual(blank.id, data.money.i[0].id);
  const day = data["day-2027-01-03"], id = data.setup.habits[0].id;
  assert.equal(habitDone(day, id), true);
  setHabitDone(day, id, false);
  assert.deepEqual(day.h, { "habit-a": false, "habit-b": false });
  assert.deepEqual(withDone(day.top[0], false), { t: "Try a sketch", d: false });
  assert.deepEqual(editEntry(null, "task", "Write"), { t: "Write", d: false });
});
