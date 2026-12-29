# Workouts and exercise assets

The workout API stores routine metadata, catalog IDs, set/rep targets, and trainer assignments. It does not duplicate exercise binaries per member. Personal routines are owned by the authenticated member; gym templates and assignment actions are scoped to the selected gym and require the `workouts` staff permission.

The asset binaries are stored once on the backend host's persistent disk and served by the API's `/exercise-assets` static route. Do not put the dataset in the app bundle, database, or deployment checkout. On the production Windows server, keep it in a stable directory outside the GitHub Actions checkout, for example `D:\SynapseData\exercise-assets`, so deployments do not remove it. Configure:

- `EXERCISE_ASSETS_DIR`: absolute path to the persistent asset directory (for example `D:\SynapseData\exercise-assets`; defaults to `<backend working directory>\exercise-assets` for development).
- `EXERCISE_ASSETS_BASE_URL`: public HTTPS API origin plus `/exercise-assets/<version>` (for example `https://api.example.com/exercise-assets/v2.0.2`), whose children are `catalog.json`, `clips/`, `rigs/`, `skins/`, and `equipment/`.
- `EXERCISE_CATALOG_VERSION`: the catalog release used when routines are authored (defaults to `v2.0.2`).
- `EXERCISE_VIEWER_URL`: the deployed HTTPS web app's `/exercise-player` route. Flutter uses it to load an exercise animation by ID, including compact previews in workout plans; without it, preview controls fall back to their unavailable state.

Copy the upstream dataset once into a versioned subdirectory on that disk. The static route sends `Cache-Control: public, max-age=31536000, immutable`; keep published version directories unchanged and copy new releases into a new version directory. Clients fetch the catalog first and fetch a selected clip and only its referenced shared assets when the member opens a 3D demo. The browser/WebView cache is disposable; the database is the source of truth for routines and assignments. Back up the asset directory separately from deployments.

Owners can manage templates and assignments. Staff trainers need the `workouts` read/write permission on their staff profile; the member picker searches active members within that gym and returns only their ID, name, and membership code. Assignment activity is recorded in the gym activity log.

Run `prisma/workouts_migration.sql` and `prisma/workout_tracking_migration.sql` against the production database before deploying the API. The first creates routine/template/assignment tables; the second adds member weekly schedules and workout-session history. Both scripts are idempotent and should be applied in that order. Regenerate Prisma Client after the schema is updated. Do not apply these migrations automatically as part of a client deployment.

Workout logs are member-reported. Gym progress endpoints and dashboards include only logs for plans assigned by that gym, and do not return profile weight or calorie estimates. Member history is account-backed so it remains available after changing devices. Paid workout checkout is intentionally not part of this first release; all routines are free.
