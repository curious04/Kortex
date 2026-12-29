# Hourly Google Calendar sync

Install the scheduler in **private `OWNER/focus-2027-data`**, not in Kortex or Vercel. It reads and commits the default branch’s root `planner.json` using that repo’s short-lived `GITHUB_TOKEN`. No npm packages, PAT or public calendar are needed.

## 1. Prepare the calendar and credentials

1. In Google Calendar, create a **dedicated, private** calendar. Under **Settings → [calendar name] → Integrate calendar**, copy **Calendar ID** (not an iCal URL or the word `primary`). The Google account authorizing sync must be able to edit its events. Everything supported in this calendar will be imported, including existing events.
2. In [Google Cloud Console](https://console.cloud.google.com/), select your project and enable **Google Calendar API**. Under **Google Auth Platform**, configure Branding and Audience. Add `https://www.googleapis.com/auth/calendar.events` under Data Access. Use an internal audience for an eligible Workspace account, or an external audience; add yourself as a test user if testing. External apps in **Testing** generally get refresh tokens that expire after seven days with this scope. For ongoing use, configure the appropriate production publishing/verification status and reauthorize.
3. Under **Clients**, create an OAuth client of type **Desktop app**. Download its JSON **outside both repositories**. Keep it private. Do not use a Web client, service account, API key or the Kortex GitHub OAuth client.
4. On your computer, use Node 22+ and `gh auth login` with an account allowed to set Actions secrets on the private repo. From the Kortex checkout run:

   ```powershell
   node scripts\calendar\authorize.mjs "C:\secure\desktop-client.json" OWNER/focus-2027-data
   ```

   Open the printed **local** URL on the same machine, sign in with the intended Google account and grant consent. The helper uses offline access and a one-time loopback callback; it passes `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REFRESH_TOKEN` directly to `gh secret set` via stdin. It does not print tokens or create token files. Safeguard or remove the downloaded JSON. To renew a revoked/expired credential, repeat this step.
5. In **focus-2027-data → Settings → Secrets and variables → Actions → New repository secret**, save the explicit calendar ID as `GOOGLE_CALENDAR_ID`. Never put credentials or event exports in workflow YAML, issues, build logs, or the public Kortex repo.

## 2. Install in the private data repo

Back up the planner and calendar first. Verify both the destination and the default branch. From the Kortex checkout, with a sibling checkout of the private data repo:

```powershell
$data = '..\focus-2027-data'
New-Item -ItemType Directory -Force "$data\scripts\calendar","$data\.github\workflows" | Out-Null
Copy-Item scripts\calendar\sync.mjs "$data\scripts\calendar\sync.mjs"
Copy-Item scripts\calendar\workflow.yml "$data\.github\workflows\calendar-sync.yml"
```

Commit those **two files in the private repo** to its default branch using your normal process. No helper, tests, client JSON, or copied planner data belong in the workflow. `planner.json` must already exist, contain a JSON object and be at most **3,000,000 UTF-8 bytes**, matching the planner API. Larger Contents responses are read through the Git blob API at the same SHA, so embedded photos above 1 MiB are supported within this overall limit. For a **new empty repo only**, initialize it with `{"events":{"items":[]}}`; never replace an existing planner. Enable Actions, allow `contents: write` for this workflow, and ensure the default branch permits the workflow’s planner update. Restrict write access: anyone able to modify this workflow can use its secrets.

Run **Actions → Sync planner calendar → Run workflow** on the default branch. This is a **live sync**, not a preview. Check the private planner diff and dedicated calendar; a second run without edits should report “No planner changes.” The schedule runs at minute 17 of each UTC hour (GitHub may delay scheduled jobs). Runs serialize, and unchanged planners receive no commit. To pause, disable the workflow. To disconnect, also revoke the Google app grant and delete the four secrets.

## What syncs and what wins

- Syncs standalone, timed, default Google events with the planner's **Week** blocks. A block is `{id, d, s, l, t, k}` in `week-<Monday>.b`; `events.items` records its Google link. Block times are read in `PLANNER_TIMEZONE` (default `Asia/Kolkata`). Google events that start before 05:00 or cross midnight have no block. Removing a block deletes its Google event on the next run, and cancelling the event removes its block. Only title, start and end are mapped. New planner events need a stable UUID, string `title`, and RFC3339 timestamps **with offsets**, with end after start. Existing links use `googleId` and `googleEtag`. Other planner fields/sections are retained; Google updates patch only the mapped fields.
- Unlinked, nondeleted planner events are exported; eligible Google events are imported. First sync does **not** guess matches from titles or dates: starting with the same unlinked events on both sides creates duplicates. Prefer an empty dedicated calendar. Keep its ID fixed after linking.
- Set `dirty: true` when editing a linked planner event. Google wins if the stored ETag is missing or different, or if a conditional write loses a race. Successful sync clears pending flags. Local removals must leave a `deleted: true` tombstone with the original Google link and ETag until sync finishes. An unlinked tombstone never triggers a Google delete.
- An explicitly cancelled linked Google event removes its planner item. Absence from a list, a missing resource or lost access is **not** proof of deletion. Such links are retained rather than recreated or deleted. If a Google tombstone is no longer available, resolve the stale link manually after verifying the calendar. All-day events, recurring series/instances, and special Google event types are not imported or flattened. Changes to unsupported linked events are held rather than written.
- The entire paginated calendar is read each run. This is intended for a small personal calendar. The planner save uses the SHA from the initial read. A concurrent edit rejects the save; re-run or wait for the next hour. There is no cross-service transaction: Google writes may already have succeeded. Deterministic Google IDs prevent repeated inserts for the same planner UUID; changed Google revisions still win.

**Troubleshooting:** An OAuth failure usually means a revoked/expired token, wrong client, or denied consent. For Calendar 403/404 check API enablement, calendar ID and account permissions. For planner save failures check Actions/branch permissions, file size, and concurrent edits. Logs intentionally omit response bodies and event details. For an offline check in Kortex run `node --test scripts/calendar/sync.test.mjs`; it uses fakes, not credentials.
