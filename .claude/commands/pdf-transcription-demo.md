---
allowed-tools: Bash(oc whoami*), Bash(oc get *), Bash(oc create *), Bash(oc apply *), Bash(oc new-project *), Bash(oc project *), Bash(oc delete pipelinerun *), Bash(func create *), Bash(func deploy *), Bash(func info *), Bash(func version*), Bash(command -v *), Bash(ls *), Bash(test *), Bash(pwd), Bash(grep -c '^ANTHROPIC_API_KEY=.' demo/pdf-transcriber/.env), Bash(grep '^ANTHROPIC_BASE_URL=' demo/pdf-transcriber/.env), Bash(brew install *), Bash(brew tap *), Bash(brew trust *), Bash(cp demo/pdf-transcriber/*), Bash(rm -f pdf-transcriber/src/*), Bash(sleep *), Read(pdf-transcriber/**), Edit(pdf-transcriber/func.yaml), AskUserQuestion
description: Deploy the PDF transcriber demo to an OpenShift cluster
---

# Deploy PDF Transcriber Demo (Full E2E)

Walk the user through the full end-to-end flow: install prerequisites, log into a cluster, scaffold the function, install operators, and deploy. Run each step, check the result, and report clearly before moving on. If a step fails, explain what went wrong and how to fix it. Do not barrel through failures.

## Variables

The function works with an API key from any LLM provider; this demo uses Anthropic as the example. It calls Claude through the Anthropic Messages API and needs an Anthropic API key or the key for an Anthropic-compatible gateway. If the user wants another provider, tell them this requires changing the API call in `Function.java` (see `demo/pdf-transcriber/README.md`) and ask how to proceed.

Before starting, check if `demo/pdf-transcriber/.env` exists. If it does not, copy `demo/pdf-transcriber/.env.example` to `demo/pdf-transcriber/.env` and ask the user to fill in `ANTHROPIC_API_KEY`, and `ANTHROPIC_BASE_URL` only if they use an Anthropic-compatible gateway instead of the public Anthropic API. Never read `demo/pdf-transcriber/.env` with the Read tool, `cat`, `source`, or any command that prints its contents. The API key must never enter this conversation. Check it only with these two commands:

```bash
# Prints 1 if ANTHROPIC_API_KEY has a value, 0 if not. Never prints the value.
grep -c '^ANTHROPIC_API_KEY=.' demo/pdf-transcriber/.env
# Prints only the ANTHROPIC_BASE_URL line (not a secret).
grep '^ANTHROPIC_BASE_URL=' demo/pdf-transcriber/.env
```

If the count is `0`, ask the user to fill in `ANTHROPIC_API_KEY` and run the check again. Do not proceed without it.

Never print, echo, or repeat the API key value, and never pass it on a command line. Refer to it only by name; the cluster Secret is created from the `.env` file in Phase 5 with `--from-env-file`, which does not print the value.

- NAMESPACE: `pdf-transcriber`
- API_KEY_SECRET: `anthropic-api-key` (Secret with key `ANTHROPIC_API_KEY`)
- BASE_URL: `ANTHROPIC_BASE_URL` from the `grep '^ANTHROPIC_BASE_URL='` check above (optional)
- DEMO_DIR: `demo/pdf-transcriber`
- PROJECT_DIR: `pdf-transcriber`

---

## Phase 1: Prerequisites

Check each tool. Install anything missing via Homebrew. Report a summary table at the end.

### 1.1 Knative func CLI

Check `command -v func`. If missing:
```sh
brew tap knative-sandbox/kn-plugins
brew trust knative-sandbox/kn-plugins
brew install func
```

### 1.2 oc CLI

Check `command -v oc`. If missing, tell the user to install it from https://console.redhat.com/openshift/downloads and stop.

---

## Phase 2: Cluster Login

### 2.1 Check login

Run `oc whoami` and `oc whoami --show-server`.

- If logged in, show the user and server, ask if this is the right cluster.
- If not logged in, ask the user for their cluster API URL and tell them to run `oc login <url>` in a separate terminal (interactive login needs their terminal). Wait for them to confirm before continuing.

---

## Phase 3: Scaffold the Function

### 3.1 Check if project already exists

Check if `pdf-transcriber/func.yaml` exists in the repo root.

- If it exists, tell the user the project is already scaffolded and skip to Phase 4.
- If not, continue with scaffolding.

### 3.2 Scaffold with func CLI

From the repo root:
```sh
func create -l quarkus -t http pdf-transcriber
```

### 3.3 Copy demo files

```sh
cp demo/pdf-transcriber/Function.java pdf-transcriber/src/main/java/functions/Function.java
cp demo/pdf-transcriber/pom.xml pdf-transcriber/pom.xml
cp demo/pdf-transcriber/application.properties pdf-transcriber/src/main/resources/application.properties
```

### 3.4 Remove scaffolded files

```sh
rm -f pdf-transcriber/src/main/java/functions/Input.java pdf-transcriber/src/main/java/functions/Output.java
rm -f pdf-transcriber/src/test/java/functions/FunctionTest.java pdf-transcriber/src/test/java/functions/NativeFunctionIT.java
```

### 3.5 Patch func.yaml for cluster deployment

Do NOT rewrite `func.yaml` from scratch. The `func` CLI generates fields like `created` during scaffold that it requires to recognize the project. Instead, read the existing `func.yaml` and patch in only the fields needed for cluster deployment:

- Set `registry: image-registry.openshift-image-registry.svc:5000/pdf-transcriber`
- Set `build.builder: s2i`
- Add these to `build.buildEnvs` if not already present:
  - `MAVEN_S2I_ARTIFACT_DIRS` = `target/quarkus-app`
  - `S2I_SOURCE_DEPLOYMENTS_FILTER` = `lib quarkus-run.jar app quarkus`
- Add these to `run.envs` if not already present:
  - `ANTHROPIC_API_KEY` = `{{ secret:anthropic-api-key:ANTHROPIC_API_KEY }}` (a Secret reference; never put the key value in `func.yaml`)
  - `ANTHROPIC_BASE_URL` = the BASE_URL value from the check in Variables, only if it is set

Show the user the planned changes and confirm before editing.

---

## Phase 4: Install Operators

### 4.1 OpenShift Serverless operator

First check if already installed:
```sh
oc get csv -A 2>/dev/null | grep -i serverless | grep Succeeded
```

If already `Succeeded`, skip to 4.2.

Otherwise, check if the `openshift-serverless` namespace and an OperatorGroup already exist:
```sh
oc get operatorgroups -n openshift-serverless 2>/dev/null
```

Only create the namespace and OperatorGroup if they don't exist:
```sh
oc create namespace openshift-serverless 2>/dev/null || true
```

Only apply the OperatorGroup if none exists in the namespace:
```sh
oc apply -f - <<EOF
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: serverless-operators
  namespace: openshift-serverless
spec: {}
EOF
```

Apply the Subscription:
```sh
oc apply -f - <<EOF
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: serverless-operator
  namespace: openshift-serverless
spec:
  channel: stable
  name: serverless-operator
  source: redhat-operators
  sourceNamespace: openshift-marketplace
EOF
```

Poll until the CSV shows `Succeeded` (every 10s, up to 5 minutes). Give progress updates showing the current phase. If it reaches `Failed`, check the CSV message for the reason and report it to the user.

### 4.2 KnativeServing

First check if already ready:
```sh
oc get knativeserving knative-serving -n knative-serving -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null
```

If `True`, skip.

Otherwise:
```sh
oc create namespace knative-serving 2>/dev/null || true
oc apply -f - <<EOF
apiVersion: operator.knative.dev/v1beta1
kind: KnativeServing
metadata:
  name: knative-serving
  namespace: knative-serving
spec: {}
EOF
```

Poll until Ready (every 10s, up to 5 minutes).

### 4.3 OpenShift Pipelines operator

First check if already installed:
```sh
oc get csv -A 2>/dev/null | grep -i pipelines | grep Succeeded
```

If already `Succeeded`, skip.

Otherwise:
```sh
oc apply -f - <<EOF
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: openshift-pipelines-operator-rh
  namespace: openshift-operators
spec:
  channel: latest
  name: openshift-pipelines-operator-rh
  source: redhat-operators
  sourceNamespace: openshift-marketplace
EOF
```

Poll until the Pipelines CSV shows `Succeeded` (every 10s, up to 5 minutes).

---

## Phase 5: Namespace and Secrets

### 5.1 Create namespace

```sh
oc new-project pdf-transcriber 2>/dev/null || oc project pdf-transcriber
```

### 5.2 Create API key secret

Create the Secret from the `.env` file so the key never appears on a command line. This stores every key from `.env` (including `ANTHROPIC_BASE_URL` if set); the function reads only `ANTHROPIC_API_KEY` from it.

```sh
oc create secret generic anthropic-api-key \
  --from-env-file=demo/pdf-transcriber/.env \
  -n pdf-transcriber 2>/dev/null || echo "Secret anthropic-api-key already exists."
```

If it already exists and the user changed the key in `.env`, ask before replacing it with `oc delete secret anthropic-api-key -n pdf-transcriber` followed by the command above.

### 5.3 Wait for pipeline ServiceAccount

The Pipelines operator automatically creates a `pipeline` ServiceAccount in every namespace, but it can take a few seconds after namespace creation. Tekton builds fail with `PodCreationFailed` if this SA is missing. Poll until it exists before deploying:

```sh
oc get sa pipeline -n pdf-transcriber
```

Poll every 5 seconds, up to 1 minute. If it doesn't appear, tell the user the Pipelines operator may not be reconciling and suggest checking `oc get csv -A | grep pipelines`.

---

## Phase 6: Deploy

### 6.1 Run func deploy

From the `pdf-transcriber/` directory:
```sh
func deploy --remote --namespace pdf-transcriber
```

Tell the user this builds on-cluster via Tekton (needed because local builds on Apple Silicon produce ARM images). This step can take several minutes.

### 6.2 Handle failure and retry

If `func deploy` fails, check the pipeline run for the failure reason:
```sh
oc get pipelinerun -n pdf-transcriber
```

Common failures:
- **PodCreationFailed / SA "pipeline" not found**: the pipeline SA was not ready. Wait for it (step 5.3), then clean up the failed run and retry:
  ```sh
  oc delete pipelinerun --all -n pdf-transcriber
  func deploy --remote --namespace pdf-transcriber
  ```
- **Build errors**: check task run logs for compilation or image build failures.
- **Upload returns `ANTHROPIC_API_KEY environment variable is not set`**: the Secret reference in `func.yaml` is missing or the `anthropic-api-key` Secret does not exist in the namespace.
- **Upload returns 401/403**: the API key is invalid or expired, or it does not match the endpoint (a gateway key needs `ANTHROPIC_BASE_URL`; an Anthropic key needs it unset). Update `.env`, recreate the Secret (5.2), and redeploy.
- **Operator issues**: check `oc get csv -A` for unhealthy operators.

### 6.3 Report

When `func deploy` finishes, report the function URL. Tell the user to open it in a browser to upload a PDF.
