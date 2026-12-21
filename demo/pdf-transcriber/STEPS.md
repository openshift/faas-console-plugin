# PDF Transcriber Demo: Console Plugin Walkthrough

End-to-end demo of the FaaS console plugin using the PDF transcriber as the
example function: upload a PDF in the browser, get back an AI-generated
transcript. Everything after the prerequisites happens in the OpenShift web
console, no local `func` CLI needed.

The plugin deploys functions through GitHub: it creates a repository, pushes
the scaffold, and a GitHub Actions workflow builds and deploys the function
on every push. The demo shows that full loop.

## Prerequisites

1. **FaaS console plugin installed and enabled.** The Serverless Functions
   operator is installed and the plugin is enabled on the cluster. See
   [Managing functions with the console plugin](https://openshift-knative.github.io/docs/docs/latest/serverless-2/console-plugin.html)
   in the Serverless 2.0 documentation, and the
   [Quick install via Operator](https://github.com/openshift/faas-console-plugin#quick-install-via-operator)
   section of the README. For plugin development, use the dev environment
   instead (`make dev`, console at `http://localhost:9000`).
2. **A project (namespace)** to deploy the function into, with the `admin`
   role in it (`pdf-transcriber` in this walkthrough).
3. **LLM API key** in a Secret named `anthropic-api-key` in that namespace,
   with the key `ANTHROPIC_API_KEY`. You can use an API key from any LLM
   provider; this demo uses Anthropic as the example, so the function calls
   Claude through the Anthropic Messages API. Use an Anthropic API key, or the
   key for an Anthropic-compatible gateway. For another provider, change the
   API call in `Function.java` (see the [demo README](README.md#ai-access)).
   Create the Secret with the console (Workloads > Secrets > Create > Key/value secret)
   or with `oc`, after filling in `demo/pdf-transcriber/.env` (copy it from
   `.env.example`):

   ```sh
   oc new-project pdf-transcriber
   oc create secret generic anthropic-api-key \
     --from-env-file=demo/pdf-transcriber/.env \
     -n pdf-transcriber
   ```

4. **GitHub Personal Access Token.** A
   [fine-grained token](https://github.com/settings/personal-access-tokens/new)
   is recommended, with **Repository access** set to **All repositories**
   (the console creates a new repository for each function) and these
   **Repository permissions**, per the
   [official documentation](https://openshift-knative.github.io/docs/docs/latest/serverless-2/console-plugin.html#_prerequisites):

   | Permission     | Access         | Used for                                                                 |
   | -------------- | -------------- | ------------------------------------------------------------------------ |
   | Administration | Read and write | Create the function repository (and delete it again if creation fails)  |
   | Contents       | Read and write | Push the function code, read files in the editor                        |
   | Workflows      | Read and write | Push the GitHub Actions workflow file (`.github/workflows/func-deploy.yaml`) |
   | Secrets        | Read and write | Store the cluster credentials (`KUBECONFIG`) as an Actions secret       |
   | Variables      | Read and write | Store the `CLUSTER_ID` and `KUBECONFIG_EXPIRE_AT` Actions variables      |
   | Actions        | Read-only      | Show the workflow run status in the functions list                      |

   Alternatively, use a [classic token](https://github.com/settings/tokens/new)
   with the `repo` and `workflow` scopes, plus `delete_repo` so the console
   can remove the repository again if function creation fails (see
   [Troubleshooting](#troubleshooting)).
5. **A test PDF** to upload at the end.

> **Note on console perspectives:** Since OpenShift 4.19 the console shows a
> single unified view (labeled **Core platform** at the top of the sidebar),
> and the **Developer** perspective is disabled by default. This walkthrough
> works in the default view. If a cluster admin has enabled the Developer
> perspective, a perspective switcher appears at the top of the sidebar
> instead, and **FaaS** is also available in the Developer perspective
> sidebar.

## Walkthrough

### Step 1: Open the FaaS section

In the sidebar, expand **Workloads** and click **FaaS** (the last item in the
**Workloads** section). If you use the Developer perspective, click **FaaS**
in its sidebar instead.

![Step 1: FaaS in the Workloads navigation](screenshots/01-faas-nav.png)

### Step 2: Connect to GitHub

Open the **Functions** page. If GitHub is not connected yet, the **Connect to
GitHub** dialog opens automatically. You can also click **Connect to GitHub**
in the top-right corner. Enter the Personal Access Token and click
**Connect**. The connection is stored per user on the cluster.

After connecting, your GitHub avatar and login appear in the top-right corner
(its menu offers **Go to GitHub** and **Disconnect**), and the **Create
function** button is enabled.

![Step 2: Connect to GitHub dialog](screenshots/02-connect-github.png)

### Step 3: Create the function

Click **Create function** (labeled **Create new function** when the page
already lists functions) and fill in the settings:

| Field      | Value                                                                           |
| ---------- | ------------------------------------------------------------------------------- |
| Owner      | auto-filled from the GitHub token                                               |
| Repository | `pdf-transcriber` (must not already exist on GitHub)                            |
| Branch     | `main`                                                                          |
| Name       | `pdf-transcriber`                                                               |
| Language   | Quarkus                                                                         |
| Namespace  | `pdf-transcriber`                                                               |
| Registry   | auto-filled: `image-registry.openshift-image-registry.svc:5000/pdf-transcriber` |

Type the namespace exactly, without leading or trailing spaces. The **Secret**
dropdown below only lists Secrets from the namespace entered here.

Click **Add environment variable** once. This shows three groups: plain
environment variables, **Secrets**, and **ConfigMaps**, each with its own
**Add key/value** button for more rows. Add these variables and leave the
**ConfigMaps** group empty.

- Secrets (required):
  - Name `ANTHROPIC_API_KEY`, Secret `anthropic-api-key`, Key
    `ANTHROPIC_API_KEY`
- Plain values (optional):
  - `ANTHROPIC_BASE_URL` = the URL of your Anthropic-compatible gateway. Leave
    it out to call the public Anthropic API.

The Secret reference injects the API key into the function at runtime; only
the reference is stored in the repository. The model defaults to `claude-sonnet-5-5`; to use another Claude model, add a
plain value `ANTHROPIC_MODEL`.

![Step 3: Create function form with environment variables](screenshots/03-create-form.png)

Submitting creates the GitHub repository, pushes the Quarkus scaffold and the
GitHub Actions workflow, and triggers the first deployment.

### Step 4: Watch the first deployment

After submitting, the console returns to the **Functions** page. The function
appears in the list with the status **Not deployed** until the workflow
finishes. The spinning icon next to the status means a GitHub Actions run is
in progress: it builds the image and deploys it to the cluster. When the run
finishes, the status changes to **Running** and the **URL** and **Replicas**
columns fill in. Click the refresh icon next to **Create new function** to
update the list. The repository's Actions tab on GitHub shows the build log.

![Step 4: Function list with workflow in progress](screenshots/04-list-deploying.png)

### Step 5: Turn the scaffold into the PDF transcriber

Click the edit (pencil) icon in the function's row. The **Edit function** page
shows the repository and branch, the file tree, and an in-browser editor.
Click a file in the tree to open it, select all, and paste the replacement
content. Modified files are marked with a dot in the tree until they are
saved. Replace these files with the versions from this directory:

1. `src/main/java/functions/Function.java` with [Function.java](Function.java)
2. `pom.xml` with [pom.xml](pom.xml)
3. `src/main/resources/application.properties` with
   [application.properties](application.properties)

The scaffolded `pom.xml` does not include the Anthropic SDK dependencies, so
the build fails if only `Function.java` is replaced. `index.html` is embedded
in `Function.java`; the standalone copy in this directory is only for
previewing the UI locally.

![Step 5: Editing Function.java in the console](screenshots/05-edit-function.png)

Then delete the scaffold files that the new `Function.java` no longer uses.
Open the actions menu (⋮) next to each file in the tree and choose
**Delete File**:

- `src/test/java/functions/FunctionTest.java` and
  `src/test/java/functions/NativeFunctionIT.java`: the scaffolded tests call
  the old `Input`/`Output` API and would fail to compile. Delete both, since
  `NativeFunctionIT` extends `FunctionTest`. You can also delete the whole
  `src/test` folder with **Delete Folder**.
- `src/main/java/functions/Input.java` and
  `src/main/java/functions/Output.java`: no longer referenced.

The build runs fine without tests. The deletions are pushed together with
the other changes in Step 6.

![Step 5: Deleting the scaffolded tests in the file tree](screenshots/05b-delete-tests.png)

### Step 6: Save and deploy

Click **Save & Deploy**. The modified files are pushed to the GitHub
repository, and the banner **Pushed to GitHub. Build and deploy workflow run
initiated.** confirms it. The push triggers the GitHub Actions workflow,
which rebuilds the image and redeploys the function. The dots in the file
tree disappear and **Save & Deploy** is disabled until you make another
change.

Click **Back to Functions** to follow the deployment in the function list. If
there are unsaved changes, a confirmation prompt asks before leaving.

While the new workflow run is in progress, the spinning icon is shown next to
the status. The status stays **Running** during this time, because the
previous version keeps serving until the new one is deployed. Wait for the
spinner to disappear, which takes a few minutes. If the run fails, a warning
icon (tooltip: *Latest workflow run failed*) appears instead; click it to
open the failed run on GitHub.

![Step 6: Save and Deploy](screenshots/06-save-deploy.png)

### Step 7: Use the function

When the workflow run has finished, click the function's link in the **URL**
column of the function list (named after the function's route, for example
`pdf-transcriber-pdf-transcriber`). The **PDF Transcriber** page opens. Choose a PDF and
click **Transcribe**. The PDF is sent to Claude,
and the transcript appears in the **Transcript** panel below, with a **Copy**
button. Larger documents can take a minute or more.

![Step 7: Function URL in the list](screenshots/07-function-url.png)
![Step 7: Transcript result](screenshots/08-transcript.png)

### Step 8: Undeploy (cleanup)

In the function list, click the undeploy (trash) icon in the function's row.
A confirmation dialog asks whether to delete the function in its namespace.
Click **Undeploy** to confirm. This removes the function from the cluster.
The GitHub repository and the `anthropic-api-key` Secret stay; delete them if
you no longer need them.

![Step 8: Undeploy](screenshots/09-undeploy.png)

## Notes

- Builds run in GitHub Actions, not on the cluster's Builds page.
- The plugin creates a **public** GitHub repository. Never store credentials
  as plain env values in `func.yaml`; use the Secret reference for
  `ANTHROPIC_API_KEY`.
- The `anthropic-api-key` Secret must exist in the namespace before the
  deployment runs, otherwise the function's pod cannot start and the function
  never reaches **Running**.
- The API key lives in `demo/pdf-transcriber/.env` (gitignored); never paste
  it into screenshots.

## Troubleshooting

- **Creating the function in Step 3 fails and the form stays open**: check
  your GitHub token against the permissions in [Prerequisites](#prerequisites).
  - With a fine-grained token, a missing permission is reported as _Your
    GitHub session has expired_ and _Error creating function: invalid SCM
    token_, although the token itself is valid. A missing **Variables**
    permission is the most likely cause. You can edit the token's
    permissions on GitHub without reconnecting it in the console.
  - With a classic token, a missing `workflow` scope means the console
    creates the repository but cannot push the scaffolded project. The
    plugin backend logs `failed to push files ... create tree: ... 404 Not
    Found` (`oc logs -n openshift-operators deploy/console-functions-plugin`).
  - If the token cannot delete repositories (classic token without
    `delete_repo`), the console cannot remove the partially created
    repository, and creating the function again fails because the name is
    taken. Delete the repository on GitHub, connect a token with the required
    permissions (avatar menu > **Disconnect**, then **Connect to GitHub**),
    and try again.
- **The Secret dropdown in Step 3 is empty**: check that the **Namespace**
  field is exactly `pdf-transcriber`, without spaces (the **Registry** field
  shows the namespace in use), and that you are using the **Secret** dropdown
  in the **Secrets** group, not the **ConfigMap** dropdown.
- **Function stays in Not deployed**: check the workflow run in the
  repository's **Actions** tab on GitHub (open the function in the editor and
  click the **Repository** link), and check operator health with
  `oc get csv -A | grep serverless`.
- **Build fails with compilation errors**: verify that `Function.java`,
  `pom.xml` and `application.properties` were replaced and both test files
  were deleted in Step 5. The scaffolded `pom.xml` does not include the
  Anthropic SDK.
- **Uploads return `ANTHROPIC_API_KEY environment variable is not set`**: the
  `ANTHROPIC_API_KEY` Secret reference is missing from `func.yaml`. Add it in
  the editor (Step 5) and click **Save & Deploy**.
- **Uploads return a 401 or 403 error**: the API key is invalid or expired,
  or it does not match the endpoint (a gateway key needs `ANTHROPIC_BASE_URL`
  set to that gateway; an Anthropic key needs it unset). Check both, then
  update the Secret and redeploy.
- **Uploads return a "model not found" error**: `ANTHROPIC_MODEL` names a
  model that your endpoint does not serve. Remove it to use the default.
