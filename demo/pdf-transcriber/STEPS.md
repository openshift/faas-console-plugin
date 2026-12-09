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
3. **EnMaaS API key** in a Secret named `enmaas-api-key` in that namespace,
   with the key `ANTHROPIC_API_KEY`. The function calls Claude through the
   EnMaaS gateway; if you use Claude Code with EnMaaS, the key is in the
   `env` block of `~/.claude/settings.json`. Create the Secret with the
   console (Workloads > Secrets > Create > Key/value secret) or with `oc`,
   after filling in `demo/pdf-transcriber/.env` (copy it from `.env.example`):

   ```sh
   oc new-project pdf-transcriber
   oc create secret generic enmaas-api-key \
     --from-env-file=demo/pdf-transcriber/.env \
     -n pdf-transcriber
   ```

4. **GitHub Personal Access Token** with _Repository access_ set to _All
   repositories_ and these repository permissions, per the
   [official documentation](https://openshift-knative.github.io/docs/docs/latest/serverless-2/console-plugin.html#prerequisites):
   _Administration_, _Contents_, _Secrets_, _Variables_, and _Workflows_
   (read and write), plus _Actions_ (read-only).
5. **A test PDF** to upload at the end.

## Walkthrough

### Step 1: Open the FaaS section

In the **Administrator** perspective, expand **Workloads** and click
**FaaS**. If the Developer perspective is enabled, **FaaS** also appears in
that perspective's navigation.

![Step 1: FaaS in the Workloads navigation](screenshots/01-faas-nav.png)

### Step 2: Connect to GitHub

Open the **Functions** page. If GitHub is not connected yet, the **Connect to
GitHub** dialog opens automatically. You can also click **Connect to GitHub**
in the top-right corner. Enter the Personal Access Token and click
**Connect**. The connection is stored per user on the cluster.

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

Add environment variables in the **Environment Variables** section. Both
are required:

- Plain values:
  - `ANTHROPIC_BASE_URL` = the EnMaaS gateway URL (the `ANTHROPIC_BASE_URL`
    value in `~/.claude/settings.json` if you use Claude Code with EnMaaS)
- Secrets:
  - Name `ANTHROPIC_API_KEY`, Secret `enmaas-api-key`, Key
    `ANTHROPIC_API_KEY`

The Secret reference injects the API key into the function at runtime; only
the reference is stored in the repository. Without `ANTHROPIC_BASE_URL` the
function calls the public Anthropic API, where the EnMaaS key is rejected.
The model defaults to `claude-sonnet-5-5`; to use another Claude model, add a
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

Also replace the scaffolded tests, which reference the `Input` and `Output`
classes that the new `Function.java` no longer uses:

- `src/test/java/functions/FunctionTest.java`:

  ```java
  package functions;

  import org.junit.jupiter.api.Test;

  class FunctionTest {
      @Test
      void placeholder() {
      }
  }
  ```

- `src/test/java/functions/NativeFunctionIT.java`:

  ```java
  package functions;

  class NativeFunctionIT extends FunctionTest {
  }
  ```

![Step 5: Editing Function.java in the console](screenshots/05-edit-function.png)

### Step 6: Save and deploy

Click **Save & Deploy**. The modified files are pushed to the GitHub
repository, and the banner **Pushed to GitHub. Build and deploy workflow run
initiated.** confirms it. The push triggers the GitHub Actions workflow,
which rebuilds the image and redeploys the function. The dots in the file
tree disappear and **Save & Deploy** is disabled until you make another
change.

Click **Back to Functions** to follow the deployment in the function list. If
there are unsaved changes, a confirmation prompt asks before leaving.

![Step 6: Save and Deploy](screenshots/06-save-deploy.png)

### Step 7: Use the function

When the function is **Running** again, click its link in the **URL** column
of the function list. The **PDF Transcriber** page opens. Choose a PDF and
click **Transcribe**. The PDF is sent to Claude through the EnMaaS gateway,
and the transcript appears in the **Transcript** panel below, with a **Copy**
button. Larger documents can take a minute or more.

![Step 7: Function URL in the list](screenshots/07-function-url.png)
![Step 7: Transcript result](screenshots/08-transcript.png)

### Step 8: Undeploy (cleanup)

In the function list, click the undeploy (trash) icon in the function's row.
A confirmation dialog asks whether to delete the function in its namespace.
Click **Undeploy** to confirm. This removes the function from the cluster.
The GitHub repository and the `enmaas-api-key` Secret stay; delete them if
you no longer need them.

![Step 8: Undeploy](screenshots/09-undeploy.png)

## Notes

- Builds run in GitHub Actions, not on the cluster's Builds page.
- The plugin creates a **public** GitHub repository. Never store credentials
  as plain env values in `func.yaml`; use the Secret reference for
  `ANTHROPIC_API_KEY`.
- The `enmaas-api-key` Secret must exist in the namespace before the
  deployment runs, otherwise the function's pod cannot start and the function
  never reaches **Running**.
- The API key lives in `demo/pdf-transcriber/.env` (gitignored); never paste
  it into screenshots.

## Troubleshooting

- **Uploads return `ANTHROPIC_API_KEY environment variable is not set`**: the
  `ANTHROPIC_API_KEY` Secret reference is missing from `func.yaml`. Add it in
  the editor (Step 5) and click **Save & Deploy**.
- **Uploads return a 401 or 403 error**: the EnMaaS key is invalid or expired,
  or `ANTHROPIC_BASE_URL` is missing, so the request went to the public
  Anthropic API. Check both, then update the Secret and redeploy.
- **Uploads return a "model not found" error**: `ANTHROPIC_MODEL` names a
  model that EnMaaS does not serve. Remove it to use the default.
