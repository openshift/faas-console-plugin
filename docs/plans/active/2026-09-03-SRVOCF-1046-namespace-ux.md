# SRVOCF-1046: Project UX on the Create Function form

**Status:** IN REVIEW (frontend). The backend part is merged in #305.

**Jira:** [SRVOCF-1046](https://redhat.atlassian.net/browse/SRVOCF-1046) (Story, parent SRVOCF-956). Consolidates and supersedes SRVOCF-1075 (system-namespace warning) and SRVOCF-1076 (non-existent-namespace error), both closed as duplicates.

**Goal:** Improve the target project field on the Create Function form: pick from existing projects only, warn on system projects, and load Secrets/ConfigMaps for the picked project from the backend.

**Naming:** "project" is the user-facing concept, matching the backend endpoints. Kubernetes-level parameters, the console's active namespace and the create request's `namespace` field keep "namespace".

## Design

### Backend (merged, #305)

All endpoints call the cluster with the user's own token, never the plugin service account.

- `GET /api/v1/projects` returns `{ projects, systemProjects }`: every active project visible to the caller, with the system ones (`openshift`, `default`, `openshift-*`, `kube-*`, Knative system projects) also listed in `systemProjects`. Deploying to a system project is not blocked.
- `GET /api/v1/projects/{project}/secrets` and `.../configmaps` return `[{ name, keys }]`: key names only, never values. Invalid names return 400, a forbidden list returns 403.
- `POST /api/v1/func/create` checks the project first: not found is 404, forbidden 403, terminating 409.

### Frontend (this change)

- `FunctionCreatePage` loads the project options (`getProjects`) and holds the form behind a spinner until they arrive. A failed load shows the error instead of the form.
- The prefill is the console's active namespace if it is one of the user's projects and not a system project, otherwise the sole project of a user with exactly one. The form seeds its field from it once.
- The form owns the project. A dropdown pick makes the page fetch Secrets and ConfigMaps for it right away. The form only offers lists that belong to the project in the field, and a slow answer for a previous project is dropped.
- Secrets/ConfigMaps load errors (including 403) show the backend message in their own alert. There are no live updates; lists are refetched when the project changes.
- Project field:
  - Several projects: dropdown, with a warning when a project in `systemProjects` is picked. There is no free-text input, so a project that does not exist cannot be entered.
  - Exactly one project: prefilled, read-only.
  - No projects: info message pointing to Home/Projects.
- User-facing "namespace" wording becomes "project" across the plugin (create form, function list column, setup guide).

## Acceptance criteria (from Jira)

- System project shows an inline warning; creation not blocked. (DONE)
- Non-existent namespace shows an inline message while typing; submit shows a friendly not-found error. (SUPERSEDED: the field is always a dropdown of existing projects, and the create endpoint returns 404 for a project deleted while the form is open.)
- Admin sees a validated text input. (CHANGED: everyone picks from a dropdown of their visible projects; an admin sees every project, system ones included.)
- Developer with one project: prefilled, read-only. (DONE)
- Developer with many: dropdown of accessible projects. (DONE)
- Detection helpers are unit-tested; UI matches existing inline-alert / FormSelect patterns. (DONE)

## Out of scope (deferred)

- Creating a project from the form, or auto-creating a missing one on deploy.
