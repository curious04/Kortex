import { atMidnight, blankLike, dateKey, doneField, editEntry, entryText, eventChange, eventsBetween, eventTombstone, habitDone, isRecord, listSlot, localDate, monday, names, newEntry, offset, pad, setHabitDone, withDone } from "./model.mjs";

const byId = name => document.getElementById(`planner-${name}`);
const content = byId("content"), workspace = byId("workspace"), status = byId("status");
const save = byId("save"), reload = byId("reload"), download = byId("export"), dateInput = byId("date");
let data, sha, tab = "Day", selected = dateKey(new Date()), revision = 0, saved = 0, busy = false, conflict = false;
let recordKey, eventId, editRow, archiveFilter = "";
const fullDate = date => date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const monthName = date => date.toLocaleDateString(undefined, { month: "long" });
const timestamp = date => date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dirty = () => revision !== saved;

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, fn, cls = "btn sm") {
  const node = el("button", text, cls);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
}
function field(label, type = "text", value = "", required = true) {
  const wrap = el("label", label, "planner-field");
  const input = el(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") input.type = type;
  else input.rows = 3;
  input.value = value;
  input.required = required;
  wrap.append(input);
  return [wrap, input];
}
function form(action, fields, submit) {
  const node = el("form", undefined, "planner-line");
  const commit = el("button", action, "btn sm");
  commit.type = "submit";
  node.append(...fields, commit);
  node.addEventListener("submit", evt => {
    evt.preventDefault();
    try { submit(); } catch (error) { notify(error.message, "error"); }
  });
  return node;
}
function card(title) {
  const node = el("section", undefined, "planner-card");
  node.append(el("h3", title));
  return node;
}
const muted = message => el("p", message, "planner-muted");
const viewRecord = key => isRecord(data[key]) ? data[key] : {};
const record = key => data[key] ??= {};
function notify(message, kind = "") {
  status.textContent = message;
  status.dataset.kind = kind;
}
function controls() {
  save.disabled = !data || !dirty() || busy || conflict;
  download.disabled = !data;
  reload.disabled = busy;
  workspace.inert = busy;
}
function changed() {
  revision++;
  notify(conflict ? "Conflict: your draft has not been saved. Export it before reloading the latest version." : "Unsaved changes. Choose Save changes to store your edits.", conflict ? "error" : "");
  controls();
  render();
}
async function request(method, body) {
  const res = await fetch("/api/planner", {
    method, cache: "no-store", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body)
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = typeof payload?.error === "string" ? `: ${payload.error}` : "";
    throw Object.assign(new Error(`Planner request failed (${res.status})${detail}`), { status: res.status });
  }
  return payload;
}
async function load() {
  if (busy || (dirty() && !confirm("Reload and discard your unsaved changes? Export JSON first if you need a copy."))) return;
  busy = true;
  controls();
  notify("Opening private planner…");
  try {
    const result = await request("GET");
    if (!isRecord(result?.data) || !Object.values(result.data).every(isRecord) || !(typeof result.sha === "string" || result.sha === null)) throw new Error("Unrecognized planner response. Nothing was changed.");
    data = result.data;
    sha = result.sha;
    revision = saved = 0;
    conflict = false;
    eventId = editRow = null;
    workspace.hidden = false;
    render();
    notify("Private planner loaded. Changes are saved only when you choose Save changes.");
  } catch (error) { failure(error); }
  finally { busy = false; controls(); }
}
function failure(error) {
  if (error.status === 401 || error.status === 403) {
    notify(error.status === 401 ? "Sign in to open this private planner. " : "Your account cannot access this planner. ", "error");
    const link = el("a", "Sign in with GitHub");
    link.href = "/api/auth/login";
    status.append(link);
  } else notify(error.message || "The planner could not reach the server.", "error");
}
save.addEventListener("click", async () => {
  if (save.disabled) return;
  busy = true;
  controls();
  notify("Saving…");
  try {
    const result = await request("PUT", { data, sha });
    if (typeof result?.sha !== "string" || !result.sha) throw new Error("Save could not be confirmed. Export your draft and reload to check.");
    sha = result.sha;
    saved = revision;
    notify("All changes saved.");
  } catch (error) {
    if (error.status === 409 || error.status === 412) {
      conflict = true;
      notify("Conflict: a newer version exists. Your draft is still here. Export JSON, then reload before editing again.", "error");
    } else failure(error);
  } finally { busy = false; controls(); }
});
reload.addEventListener("click", load);
download.addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ data, sha }, null, 2)], { type: "application/json" }));
  const link = el("a");
  link.href = url; link.download = `kortex-planner-${dateKey(new Date())}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
window.addEventListener("beforeunload", evt => { if (dirty()) { evt.preventDefault(); evt.returnValue = ""; } });
function navigate(nextTab, key = selected) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(key) || !Number.isFinite(+localDate(key))) return;
  tab = nextTab; selected = key; editRow = eventId = null; render();
}
dateInput.addEventListener("change", () => { if (dateInput.validity.valid && dateInput.value) navigate(tab, dateInput.value); else dateInput.value = selected; });
byId("today").addEventListener("click", () => navigate(tab, dateKey(new Date())));
for (const node of document.querySelectorAll("[data-planner-tab]")) node.addEventListener("click", () => navigate(node.dataset.plannerTab));

// Work on the actual entries rather than projecting the entire document to a
// new schema: unrecognized fields, including imported records, must survive.
function collection({ title, key, fields, label, template = "note", check, multiline, details = [], empty, extras, recurring, parent, nested, path = key }) {
  const panel = card(title), source = parent || viewRecord(key), slot = listSlot(source, fields);
  const items = source[slot] || [];
  const list = el("ul", undefined, "planner-list");
  if (!items.length) panel.append(muted(empty || `No ${title.toLowerCase()} yet.`));
  items.forEach((item, index) => {
    const li = el("li", undefined, "planner-item");
    const text = entryText(item) || "Untitled entry";
    const flag = doneField(item);
    const identity = isRecord(item) && item.id || text;
    const day = `day-${selected}`;
    const done = recurring ? habitDone(viewRecord(day), identity) : item?.[flag] === true;
    if (check && (recurring || typeof item !== "string")) {
      const box = el("input");
      box.type = "checkbox"; box.checked = done; box.setAttribute("aria-label", `Mark ${text} ${done ? "incomplete" : "complete"}`);
      box.addEventListener("change", () => {
        if (recurring) {
          try { setHabitDone(record(day), identity, !done); } catch (e) { box.checked = done; notify(e.message, "error"); return; }
        } else items[index] = withDone(item, !done);
        changed();
      });
      li.append(box);
    }
    const copy = el("span", text, `planner-copy${check && done ? " done" : ""}`);
    for (const detail of details) if (isRecord(item) && ["number", "string"].includes(typeof item[detail.key]) && item[detail.key] !== "") copy.append(el("small", `${detail.label}: ${item[detail.key]}`));
    li.append(copy, button("Edit", () => { editRow = { path, slot, index }; render(); }), button("Remove", () => {
      if (!confirm(`Remove this entry from ${title}?`)) return;
      items.splice(index, 1); editRow = null; changed();
    }));
    list.append(li);
    if (nested && isRecord(item)) {
      const section = el("li", undefined, "planner-sublist");
      section.append(collection({ ...nested, key, parent: item, path: `${path}:${slot}:${index}` }));
      list.append(section);
    }
    if (isRecord(item)) {
      const named = new Set(["id", ...names.filter(k => typeof item[k] === "string").slice(0, 1), ...(check ? [flag] : []), ...(nested?.fields || []), ...details.filter(d => item[d.key] == null || ["string","number"].includes(typeof item[d.key])).map(d => d.key)]);
      for (const [k, v] of Object.entries(item)) if (!named.has(k)) {
        const row = el("li", undefined, "planner-sublist");
        row.append(valueEditor(details.find(d => d.key === k)?.label || fieldTitle(k), v, val => { item[k] = val; changed(); }, `${key}:${path}:${slot}:${index}:${k}`));
        list.append(row);
      }
    }
  });
  panel.append(list);
  if (extras) extras(panel, items);
  const editing = editRow?.path === path && editRow?.slot === slot && editRow.index < items.length;
  const old = editing ? items[editRow.index] : newEntry(template, items[0]);
  const [mainLabel, input] = field(label, multiline ? "textarea" : "text", editing ? entryText(old) : "");
  const activeDetails = details.filter(d => typeof old !== "string" && (old?.[d.key] == null || ["string","number"].includes(typeof old[d.key])));
  const other = activeDetails.map(d => {
    const original = old?.[d.key];
    const type = typeof original === "number" ? "number" : d.type === "date" && original && !/^\d{4}-\d\d-\d\d$/.test(original) ? "text" : d.type || "text";
    const pair = field(d.label, type, original ?? d.initial ?? "", !!d.required);
    if (type === "number") pair[1].step = "any";
    if (d.pattern) pair[1].pattern = d.pattern;
    return pair;
  });
  panel.append(form(editing ? "Apply edit" : "Add", [mainLabel, ...other.map(pair => pair[0])], () => {
    const text = input.value.trim();
    if (!text) throw new Error(`Enter ${label.toLowerCase()}.`);
    const patch = {};
    activeDetails.forEach((d, i) => {
      const v = other[i][1].value;
      if ((!editing || v !== String(old?.[d.key] ?? ""))) patch[d.key] = typeof old?.[d.key] === "number" ? Number(v) : v;
    });
    const newItem = editEntry(old, template, text, patch);
    const rows = (parent || record(key))[slot] ??= [];
    if (editing) rows[editRow.index] = newItem;
    else rows.push(newItem);
    editRow = null; changed();
  }));
  if (editing) panel.append(button("Cancel edit", () => { editRow = null; render(); }));
  return panel;
}

function memo(key, title, fieldName) {
  const panel = card(title);
  const current = viewRecord(key);
  let slot = fieldName;
  while (Object.hasOwn(current, slot) && typeof current[slot] !== "string") slot = `kortex_${slot}`;
  const [label, input] = field("Text", "textarea", current[slot] || "", false);
  panel.append(form("Apply text", [label], () => { record(key)[slot] = input.value; changed(); }));
  return panel;
}
const expanded = new Set();
const fieldLabels = { t: "Title", b: "Body", n: "Notes", d: "Done / date", c: "Color", m: "Monthly breakdown", k: "Kind", q: "Quarter", w: "Why", f: "First step" };
const fieldTitle = key => Object.hasOwn(fieldLabels, key) ? fieldLabels[key] : key;
function valueEditor(title, value, apply, path = `${tab}:${selected}:${title}`) {
  const node = el("details", undefined, "planner-detail");
  const compound = value !== null && typeof value === "object", array = Array.isArray(value);
  const summary = el("summary", compound ? `${title} · ${Object.keys(value).length} entries` : `${title}: ${value ?? "—"}`);
  node.append(summary); node.open = expanded.has(path);
  let built = false;
  function build() {
    if (built) return;
    built = true;
    if (!compound) {
      if (typeof value === "boolean") {
        node.append(button(value ? "Mark incomplete" : "Mark complete", () => apply(!value)));
      } else {
        const [label, input] = field(title, typeof value === "number" ? "number" : "textarea", value ?? "", false);
        if (input.type === "number") input.step = "any";
        node.append(form("Apply", [label], () => apply(typeof value === "number" ? Number(input.value) : input.value)));
      }
      return;
    }
    for (const [k,v] of Object.entries(value)) {
      const childLabel = array ? entryText(v) || `Entry ${Number(k) + 1}` : fieldTitle(k);
      const item = el("div", undefined, "planner-sublist");
      item.append(valueEditor(childLabel, v, replacement => {
        if (array) { const next = [...value]; next[Number(k)] = replacement; apply(next); }
        else apply({ ...value, [k]: replacement });
      }, `${path}/${k}`), button("Remove", () => {
        if (!confirm(`Remove ${childLabel}?`)) return;
        const next = array ? [...value] : { ...value };
        if (array) next.splice(Number(k), 1); else delete next[k];
        apply(next);
      }));
      node.append(item);
    }
    const example = Object.values(value)[0], structured = isRecord(example) || Array.isArray(example);
    const [kl, key] = field("Slot name"), [vl, val] = field("New entry", typeof example === "number" ? "number" : "text");
    const inputs = array ? [] : [kl];
    if (!structured && typeof example !== "boolean") inputs.push(vl);
    if (typeof example === "number") val.step = "any";
    node.append(form("Add entry", inputs, () => {
      if (!array && Object.hasOwn(value, key.value.trim())) throw new Error("That slot already exists.");
      const entry = isRecord(example) ? newEntry("note", example) : Array.isArray(example) ? [] : typeof example === "boolean" ? false : typeof example === "number" ? Number(val.value) : val.value;
      apply(array ? [...value, entry] : { ...value, [key.value.trim()]: entry });
    }));
  }
  if (node.open) build();
  node.addEventListener("toggle", () => {
    if (!node.isConnected) return;
    if (node.open) { expanded.add(path); build(); } else expanded.delete(path);
  });
  return node;
}
function nativeSection(options) {
  let value = viewRecord(options.key)[options.fields[0]];
  if (value === undefined && options.key.startsWith("week-")) {
    const example = Object.entries(data).find(([key,row]) => key.startsWith("week-") && Object.hasOwn(row, "b"));
    value = example ? blankLike(example[1].b) : {};
  }
  if (typeof value === "string") return memo(options.key, options.title, options.fields[0]);
  if (value !== undefined && (!Array.isArray(value) || value.some(i => typeof i !== "string" && (!isRecord(i) || !names.some(k => typeof i[k] === "string"))))) {
    const panel = card(options.title);
    const editor = valueEditor(options.label, value, updated => { record(options.key)[options.fields[0]] = updated; changed(); });
    editor.open = true; panel.append(editor);
    return panel;
  }
  return collection(options);
}
function profile() {
  const panel = card("Planner setup"), setup = viewRecord("setup");
  const inputs = [["name", "Name"], ["word", "Guiding word"], ["line", "Focus line"]].map(([key,label]) => [key, ...field(label, "text", setup[key] || "", false)]);
  panel.append(form("Apply setup", inputs.map(x => x[1]), () => {
    const setup = record("setup");
    for (const [key,,input] of inputs) setup[key] = input.value;
    changed();
  }));
  return panel;
}
function grid(...nodes) {
  const group = el("div", undefined, "planner-grid"); group.append(...nodes); return group;
}
function daily(date) {
  const key = `day-${selected}`;
  periodBar(fullDate(date), () => navigate(tab, dateKey(offset(date, -1))), () => navigate(tab, dateKey(offset(date, 1))));
  content.append(grid(
    collection({ title: "Tasks", label: "Task", key, fields: ["top", "tasks"], template: "task", check: true }),
    collection({ title: "Daily habits", label: "Recurring habit", key: "setup", fields: ["habits"], template: "habit", details: [{ key: "when", label: "When" }], check: true, recurring: true }),
    memo(key, "Day journal", "journal"), profile()
  ));
  const agenda = card("On the calendar");
  renderEventList(agenda, atMidnight(date), atMidnight(offset(date, 1)), false);
  for (const item of importantDates().filter(i => i.d === selected)) agenda.append(muted(`Important date: ${entryText(item)}`));
  agenda.append(button("Open weekly calendar", () => navigate("Week")));
  content.append(agenda);
}
const importantDates = () => Array.isArray(viewRecord("dates").p) ? data.dates.p.filter(isRecord) : [];
const eventItems = () => Array.isArray(viewRecord("events").items) ? data.events.items : [];
function renderEventList(panel, from, until, editable) {
  const rows = eventsBetween(eventItems(), from, until);
  if (!rows.length) panel.append(muted("No scheduled events."));
  for (const event of rows) {
    const row = el("div", undefined, "planner-item"), copy = el("span", String(event.title || "Untitled"), "planner-copy");
    copy.append(el("small", `${timestamp(new Date(event.start))} – ${timestamp(new Date(event.end))}`));
    row.append(copy);
    if (editable) row.append(button("Edit", () => { eventId = event.id; render(); }), button("Delete", () => {
      if (!confirm("Delete this calendar event?")) return;
      const items = eventItems(); items[items.indexOf(event)] = eventTombstone(event);
      eventId = null; changed();
    }));
    panel.append(row);
  }
}
function periodBar(title, previous, next) {
  const bar = el("div", undefined, "planner-between"), actions = el("div", undefined, "planner-actions");
  actions.append(button("Previous", previous), button("Next", next));
  bar.append(el("h2", title), actions);
  content.append(bar);
}
function localTime(date) { return `${dateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`; }
function weekly(date) {
  const first = monday(date), last = offset(first, 7);
  periodBar(`Week of ${first.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}`, () => navigate(tab, dateKey(offset(date, -7))), () => navigate(tab, dateKey(offset(date, 7))));
  const agenda = card("Weekly agenda");
  renderEventList(agenda, atMidnight(first), atMidnight(last), true);
  const existing = eventId && eventItems().find(item => item.id === eventId && !item.deleted);
  const editor = card(existing ? "Edit event" : "Schedule an event");
  editor.append(muted("Enter times in your local time zone."));
  const [tl, title] = field("Event title", "text", existing?.title || "");
  const [sl, start] = field("Starts", "datetime-local", existing ? localTime(new Date(existing.start)) : `${selected}T09:00`);
  const [fl, end] = field("Ends", "datetime-local", existing ? localTime(new Date(existing.end)) : `${selected}T10:00`);
  editor.append(form(existing ? "Apply edit" : "Add event", [tl, sl, fl], () => {
    const store = record("events");
    if (store.items !== undefined && !Array.isArray(store.items)) throw new Error("Existing event data has an unexpected format; inspect Records before making changes.");
    const update = eventChange(existing, title.value,
      existing && start.value === localTime(new Date(existing.start)) ? existing.start : start.value,
      existing && end.value === localTime(new Date(existing.end)) ? existing.end : end.value);
    const items = store.items ??= [];
    if (existing) items[items.indexOf(existing)] = update;
    else items.push(update);
    eventId = null; changed();
  }));
  if (existing) editor.append(button("Cancel edit", () => { eventId = null; render(); }));
  const key = `week-${dateKey(first)}`;
  content.append(grid(agenda, editor), nativeSection({ title: "Focus weekly blocks", label: "Block", key, fields: ["b"] }), memo(key, "Weekly review", "review"));
}
function monthStart(date, shift = 0) {
  const first = new Date(date);
  first.setDate(1); first.setMonth(first.getMonth() + shift);
  return first;
}
function monthly(date) {
  const first = monthStart(date);
  periodBar(`${monthName(first)} ${first.getFullYear()}`, () => navigate(tab, dateKey(monthStart(date, -1))), () => navigate(tab, dateKey(monthStart(date, 1))));
  const panel = card("Choose a day"), calendar = el("div", undefined, "planner-calendar");
  for (const name of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) calendar.append(el("span", name));
  for (let i = 0; i < (first.getDay() + 6) % 7; i++) calendar.append(el("span"));
  const events = eventsBetween(eventItems(), atMidnight(first), atMidnight(monthStart(first, 1)));
  for (let day = first; day.getMonth() === first.getMonth(); day = offset(day, 1)) {
    const key = dateKey(day), node = button(String(day.getDate()), () => navigate("Day", key), "planner-cell");
    const count = eventsBetween(events, atMidnight(day), atMidnight(offset(day, 1))).length;
    const milestones = importantDates().filter(i => i.d === key);
    if (count || milestones.length) node.append(el("small", `${count + milestones.length} item${count + milestones.length === 1 ? "" : "s"}`));
    else if (data[`day-${key}`]) node.append(el("small", "•"));
    node.setAttribute("aria-label", `${fullDate(day)}, ${count} calendar events${milestones.length ? `, ${milestones.map(entryText).join(", ")}` : ""}${data[`day-${key}`] ? ", day record" : ""}`);
    if (key === selected) node.setAttribute("aria-current", "date");
    calendar.append(node);
  }
  panel.append(calendar, muted("Counts include scheduled events and important dates. A dot marks a day with a planner record."));
  const key = `month-${selected.slice(0, 7)}`;
  content.append(panel, nativeSection({ title: "Monthly goals", label: "Goal", key, fields: ["g"], template: "task", check: true }), memo(key, "Monthly intentions", "intentions"));
}
function yearly(date) {
  const first = monthStart(date, -date.getMonth()), year = first.getFullYear();
  periodBar(String(year), () => navigate(tab, dateKey(monthStart(first, -12))), () => navigate(tab, dateKey(monthStart(first, 12))));
  const panel = card("Year at a glance"), months = el("div", undefined, "planner-year");
  for (let i = 0; i < 12; i++) {
    const month = monthStart(first, i), key = dateKey(month);
    const n = eventsBetween(eventItems(), atMidnight(month), atMidnight(monthStart(month, 1))).length;
    const node = button(monthName(month), () => navigate("Month", key), "planner-mini");
    if (i === date.getMonth()) node.setAttribute("aria-current", "date");
    node.append(el("small", ` · ${n} event${n === 1 ? "" : "s"}`));
    months.append(node);
  }
  panel.append(months);
  content.append(panel, nativeSection({ title: "Important dates", label: "Occasion", key: "dates", fields: ["p"], template: "date", details: [{ key: "d", label: "Date", type: "date", required: true }] }), memo(`year-${year}`, "Annual reflection", "reflection"));
}
const libraries = {
  Goals: { key: "goals", fields: ["g", "goals", "items"], label: "Goal", template: "goal", details: [
    { key: "a", label: "Area" }, { key: "w", label: "Why" }, { key: "f", label: "First step" }, { key: "q", label: "Quarter" }
  ], nested: { title: "Steps", label: "Step", fields: ["s"], template: "step", check: true } },
  Notes: { key: "notes", fields: ["n", "notes", "items"], label: "Note", template: "note", multiline: true },
  Travel: { key: "places", fields: ["p", "places", "items"], label: "Destination", template: "place", details: [{ key: "k", label: "Kind" }, { key: "n", label: "Travel notes", type: "textarea" }] },
  Wishlist: { key: "list27", fields: ["n", "items", "list"], label: "Wish", template: "wish", check: true },
  Money: { key: "money", fields: ["i", "transactions", "items", "entries"], label: "Description", template: "money", details: [
    { key: "a", label: "Amount" }, { key: "m", label: "Monthly breakdown" }
  ] }
};
async function photoThumbnail(file) {
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error("Choose a JPEG, PNG or WebP under 5 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = el("canvas"), scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(scale * bitmap.width)); canvas.height = Math.max(1, Math.round(scale * bitmap.height));
    const ctx = canvas.getContext("2d"); ctx.fillStyle = "#19191c"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", .72);
  } finally { bitmap.close(); }
}
function photos() {
  content.append(el("h2", "Photo journal"));
  const add = card("Keep a moment"), [cl, caption] = field("Caption"), [pl, image] = field("Image", "file");
  image.accept = "image/jpeg,image/png,image/webp";
  add.append(muted("Images are resized locally to 960 pixels before saving. External image links are not loaded."), form("Add photo", [cl, pl], async () => {
    if (busy) return;
    const currentDate = selected, text = caption.value.trim();
    if (!text) { notify("Enter a caption.", "error"); return; }
    busy = true; controls(); notify("Preparing photo…");
    try {
      const src = await photoThumbnail(image.files[0]);
      data[`photo-${crypto.randomUUID()}`] = { caption: text, date: currentDate, src };
      changed();
    } catch (error) { notify(error.message || "Could not read that image.", "error"); }
    finally { busy = false; controls(); }
  }));
  const group = el("div", undefined, "planner-photos");
  const entries = Object.entries(data).filter(([key]) => key.startsWith("photo-")).sort((a, b) => String(b[1].date || "").localeCompare(String(a[1].date || "")));
  if (!entries.length) group.append(muted("No photos yet."));
  for (const [key, row] of entries) {
    const panel = card(String(row.caption || entryText(row) || "Photo"));
    const src = [row.src, row.dataUrl, row.dataURL, row.image, row.photo, row.data, row.url].find(val => typeof val === "string" && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(val));
    if (src) {
      const image = el("img", undefined, "planner-photo"); image.alt = String(row.caption || "Planner photo"); image.loading = "lazy"; image.src = src; panel.append(image);
    } else {
      let link;
      try { link = new URL(row.src); } catch { /* Not an external photo. */ }
      if (link?.protocol === "https:") {
        const open = el("a", "Open external photo", "btn sm");
        open.href = link.href; open.target = "_blank"; open.rel = "noopener noreferrer";
        panel.append(open);
      } else panel.append(muted("No supported image preview."));
    }
    if (row.date) panel.append(muted(String(row.date)));
    panel.append(button("Remove photo", () => { if (confirm("Remove this photo and its record?")) { delete data[key]; changed(); } }));
    group.append(panel);
  }
  content.append(add, group);
}
function records() {
  content.append(el("h2", "Record library"));
  const panel = card("Browse all records");
  panel.append(muted("Inspect original Focus records, including fields without a dedicated view. You can edit one record as JSON without replacing the rest of the planner. Edit calendar events in Week."));
  const [searchLabel, search] = field("Filter by record key", "search", archiveFilter, false);
  const selectLabel = el("label", "Record", "planner-field"), select = el("select"), preview = el("pre", undefined, "planner-record");
  const editor = el("div"), edit = button("Edit record JSON", () => {
    const key = recordKey;
    if (!Object.hasOwn(data, key) || key === "events") return;
    const [label, input] = field("Record JSON", "textarea", JSON.stringify(data[key], null, 2));
    input.rows = 10;
    editor.replaceChildren(form("Apply record", [label], () => {
      let updated;
      try { updated = JSON.parse(input.value); } catch { throw new Error("Record not changed. Enter valid JSON."); }
      if (!isRecord(updated)) throw new Error("Record not changed. The value must be a JSON object.");
      data[key] = updated; changed();
    }), button("Cancel", show));
    edit.hidden = preview.hidden = true;
    input.focus();
  });
  selectLabel.append(select);
  function show() {
    recordKey = select.value;
    editor.replaceChildren();
    preview.hidden = false;
    edit.hidden = !Object.hasOwn(data, recordKey) || recordKey === "events";
    preview.textContent = Object.hasOwn(data, recordKey) ? JSON.stringify(data[recordKey], null, 2) : "No matching records.";
  }
  function filter() {
    const keys = Object.keys(data).filter(key => key.toLowerCase().includes(archiveFilter.toLowerCase())).sort();
    select.replaceChildren();
    for (const key of keys) { const opt = el("option", key); opt.value = key; select.append(opt); }
    if (keys.includes(recordKey)) select.value = recordKey;
    select.disabled = !keys.length;
    show();
  }
  search.addEventListener("input", () => { archiveFilter = search.value; filter(); });
  select.addEventListener("change", show);
  panel.append(searchLabel, selectLabel, preview, edit, editor); filter();
  content.append(panel);
}
function render() {
  if (!data) return;
  for (const node of document.querySelectorAll("[data-planner-tab]")) {
    if (node.dataset.plannerTab === tab) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
  dateInput.value = selected;
  content.replaceChildren();
  const date = localDate(selected);
  if (tab === "Day") daily(date);
  else if (tab === "Week") weekly(date);
  else if (tab === "Month") monthly(date);
  else if (tab === "Year") yearly(date);
  else if (tab === "Photos") photos();
  else if (tab === "Records") records();
  else {
    const library = libraries[tab];
    content.append(el("h2", tab), nativeSection({ title: tab === "Money" ? "Ledger" : tab, ...library }));
  }
}
load();
