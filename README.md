# Romana Fleet Department

Fleet management web app for the RGC fleet department: vehicles, Mulkiya / insurance / permit renewals, workshop jobs, fuel and traffic fines, with a daily reminder email.

- **App:** `app/` — a single web page, published by GitHub Pages.
- **Database and logins:** Supabase project `rgc-fleet` (Mumbai region).
- **Reminder email:** `scripts/send-reminders.mjs`, run every day at 09:17 Dubai time by `.github/workflows/reminders.yml`.

No vehicle data is stored in this repository: plate numbers, chassis numbers and all records live only in Supabase. The repository can be public; only people on the app's Team list can read or change fleet data.

## Mobile app
The phone version is at `…/rgc-fleet-manager/m/` (also linked as **Mobile app** in the web app header). Open it on the phone, sign in, then add it to the home screen: iPhone **Share → Add to Home Screen**; Android **menu → Install app**. Same logins and live data as the web app.

## One-time setup

### 1. Database (Supabase → SQL Editor)
1. Open **SQL Editor → New query**, paste all of `supabase/01_schema.sql`, tap **Run**.
2. New query again, paste the vehicle list file `02_vehicles.sql` (276 vehicles), tap **Run**. This file is kept **outside** this public repository because it holds plate and chassis numbers.

3. New query again, paste all of `supabase/03_permits_expenses_tyres.sql`, tap **Run** (adds Permits, Expenses and Tyres).

4. New query again, paste all of `supabase/04_expense_categories.sql`, tap **Run** (petty cash / card expenses with categories).

5. New query again, paste all of `supabase/05_expense_spread.sql`, tap **Run** (spreads permit and renewal costs over the months they cover).

6. New query again, paste all of `supabase/06_repairs.sql`, tap **Run** (vehicles under repair, downtime and availability). Then run the private import file `07_repairs_import.sql` if you have it.

7. New query again, paste all of `supabase/08_odometer.sql`, tap **Run** (monthly odometer readings and mileage).

8. New query again, paste all of `supabase/09_targets_fuelcost.sql`, tap **Run** (ASM route targets and monthly fuel cost). Then run the private import file `10_targets_october_import.sql` if you have it.

9. New query again, paste all of `supabase/11_roles_changelog.sql`, tap **Run** (admin / coordinator roles and the change log). The first person on the Team list becomes admin.
10. New query again, paste all of `supabase/12_job_lines.sql`, tap **Run** (workshop job estimate no., invoice no. and category cost lines; status follows PR, PO and invoice).
11. New query again, paste all of `supabase/13_routes_handovers.sql`, tap **Run** (route availability, vehicle handover / takeover, coordinator depots and the private `handover-photos` storage bucket).
12. New query again, paste `supabase/14_route_defaults.sql`, tap **Run** (regular vehicle per route).
13. New query again, paste all of `supabase/15_masters.sql`, tap **Run** (Masters: depots, permit types, expense categories and workshops; only admins change vehicles and master lists).
14. New query again, paste `supabase/16_no_vehicle_delete.sql`, tap **Run** (vehicles can never be deleted; set them to Sold instead).
15. New query again, paste `supabase/17_photo_upload_fix.sql`, tap **Run** (lets handover photos upload).
16. New query again, paste `supabase/18_vehicle_guard_fix.sql`, tap **Run** (coordinators can update status and odometer).
17. New query again, paste `supabase/19_handover_approval_odometer.sql`, tap **Run** (coordinators send handovers for approval; admins approve or return them; every odometer reading updates the month's mileage).
18. New query again, paste `supabase/20_route_vehicle_depot.sql`, tap **Run** (a coordinator can put only vehicles of their own depots on a route; one vehicle can never be on two routes the same day).
19. New query again, paste `supabase/21_fuel_import.sql`, tap **Run** (fuel bills get payment Lootah credit or petty cash, vendor and paid by; import from Excel on the Fuel page).
20. New query again, paste `supabase/22_handover_delete.sql`, tap **Run** (admins can delete approved or returned handovers).
21. New query again, paste `supabase/23_lease_replacements.sql`, tap **Run** (handover types: user change, send for repair, return from repair, permanent replacement; lease temporary vehicles and the expense lock).
22. New query again, paste `supabase/24_handover_route_rules.sql`, tap **Run** (User / vehicle change; return needs the person taking over; temporary vehicle change; no vehicle under repair on a route; bills only on listed vehicles; lease lock on fuel only).
23. New query again, paste `supabase/25_change_reasons.sql`, tap **Run** (reason for every User / vehicle change from Masters → Handover reasons; Masters renames reach handovers).
24. New query again, paste `supabase/26_handover_routes.sql`, tap **Run** (approved handovers update the route sheet: user / vehicle change, send for repair, temporary vehicle, return, replacement).
25. New query again, paste `supabase/27_vehicle_sale.sql`, tap **Run** (sale date and details for sold vehicles).
26. New query again, paste `supabase/28_odometer_gps_km.sql`, tap **Run** (km from GPS when a vehicle's odometer is not working).

All files are safe to run again; nothing is duplicated.

### 2. Your login (Supabase → Authentication)
**Authentication → Users → Add user → Create new user**, enter your email and a password, tick **Auto Confirm User**.
The first person to sign in to the app becomes the first Team member automatically.

### 3. Publish the app (GitHub → Settings → Pages)
Add the secrets in step 4 first; the publish step reads the Supabase address and publishable key from them.

Under **Build and deployment → Source**, choose **GitHub Actions**. Then open **Actions → Publish app → Run workflow**.
The app address appears there, normally `https://abdulllahashraf-ctrl.github.io/rgc-fleet-manager/`.

### 4. Secrets (GitHub → Settings → Secrets and variables → Actions → New repository secret)

| Secret | Value |
|---|---|
| `SUPABASE_URL` | Supabase → Project Settings → Data API → **Project URL** |
| `SUPABASE_PUBLISHABLE_KEY` | Supabase → Project Settings → API Keys → **Publishable key** (`sb_publishable_…`) |
| `SUPABASE_SECRET_KEY` | Supabase → Project Settings → API Keys → **Secret key** (`sb_secret_…`) |
| `SMTP_USER` | the Gmail address that sends the reminders |
| `SMTP_PASS` | a Gmail **App password** for that address (Google Account → Security → 2-Step Verification → App passwords) |

Test it: **Actions → Daily fleet reminders → Run workflow**, tick *Preview only* first, then run again without it.

## Adding coordinators
1. In the app, **Team → Add person** (email and name). Tick *Daily email* for anyone who should get reminders.
2. In Supabase, **Authentication → Users → Add user** with the same email and a password (tick Auto Confirm).
3. Send them the app address, email and password.

Removing someone from the Team page blocks their access immediately.

## Roles
- **Admin:** everything, including deleting records, managing the team, the reminder window and route targets. Admins receive the weekly backup.
- **Coordinator:** can view, add and edit records. Cannot delete, or change the team, settings or route targets.
Change a person's role on the **Team** page. Every create, change and delete is recorded on the **Change log** page with who and when; nobody can edit the log.

## Weekly backup
Every Saturday at 09:23 Dubai time, `.github/workflows/backup.yml` exports all data to one Excel file and emails it to every admin. Run it any time from **Actions → Weekly data backup → Run workflow**. Nothing is stored in this public repository.

## Automatic tests
Every change runs `tests/` before the app is published: syntax checks, reminder and backup tests, database access-rule tests on a real Postgres, and browser tests of the web and mobile app with made-up data. If any test fails, the live site is not updated. Run locally with `npm test` (and `npm run test:db` with a Postgres connection).
