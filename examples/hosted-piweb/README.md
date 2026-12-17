# Per-visitor Pi Web prototype

This local-only prototype starts a normal Pi Web backend in a Docker container per anonymous visitor. The router forwards each browser request and event stream to that visitor's container; it uses Pi Web's own password mechanism for the internal connection and does not send the internal password or session cookie to the browser. The model gateway remains on the host, uses the host's Pi provider credentials, and streams Pi's `pi-messages` protocol into the worker. The worker receives a gateway token, not the host's provider credentials.

Anonymous containers get temporary `/home/node` and `/tmp` filesystems. Pi Web's default project directory is `/home/node/pi-cwd/<YYYYMMDD>`. Chats, files, plugins, skills, MCP configuration, and settings stored in the guest home are lost when the worker is removed. A small writable Next.js directory lets Pi Web rotate its authentication-related build secrets separately for each worker; the remaining application files stay read-only. The file browser, Pi tools, and terminal can write in the container. Workers have network access.

The router holds worker records and gateway tokens in memory. A separate browser cookie identifies anonymous usage across workers, and the host stores usage in `~/.pi-web/hosted-usage.sqlite` across router restarts. Each visitor can make 100 Windie model requests per 24 hours, beginning with the first accepted request; a request that later fails still counts. The gateway blocks further requests at the limit, including during an agent run. Models connected directly by a visitor do not use this allowance. Clearing the cookie or using another browser starts a new allowance. This count is not a spending cap.

This remains a prototype: the listener is loopback-only and the gateway and worker token need further hardening for public use. Model names currently use the internal `pi-web-hosted` provider ID. Pi Web settings and MCP flows are unmodified but have not all been verified behind the router.

Each open visitor tab sends a heartbeat every five seconds. The router removes the worker after 15 seconds without a heartbeat, even if a tool or model request is still running. A browser may suspend background tabs or lose its connection, so an open workspace can also be removed; its temporary data is lost. Requests other than heartbeats do not extend the worker's lifetime.

In Settings, the hosted provider shows its models and switches rather than the custom-provider editor. This presentation does not protect the gateway token: the token remains accessible inside the worker.

## Run locally

Requirements: a Linux Docker host, Node 22.19 or later, installed project dependencies, and an available provider credential in the host's Pi configuration. The gateway binds to the Docker bridge address. Firewall rules must also prevent traffic from outside the host from reaching that address; a private address alone is not an ingress firewall.

```sh
npm ci --ignore-scripts
docker build -f examples/hosted-piweb/Dockerfile -t pi-web-full-worker:prototype .
docker network create --driver bridge --opt com.docker.network.bridge.enable_icc=false piweb-workers
export PI_WEB_WORKER_NETWORK=piweb-workers
export PI_WEB_GATEWAY_BIND=$(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' piweb-workers)
node examples/hosted-piweb/router.mjs
```

Open `http://127.0.0.1:30142/`. The first request builds a worker and may take a little while. `PI_WEB_HOSTED_PORT` changes the router port; `PI_WEB_FULL_WORKER_IMAGE` selects another worker image. The router removes its workers on SIGINT or SIGTERM. After an ungraceful host crash, containers named `piweb-full-*` may need manual removal.

Startup logs show elapsed milliseconds for host gateway/model setup, worker storage, container creation, template setup, worker configuration, Pi Web readiness, and the default directory request. `hosted initial request` total covers the server response to the initial request, not browser rendering. When the router is started with output redirected to `/tmp/piweb-router.log`, inspect it with `tail -n 30 /tmp/piweb-router.log`.

For a single local persistence experiment, start the router with `node examples/hosted-piweb/router.mjs --local-persistent`. This uses the Docker volume `piweb-local-home` across worker and router restarts. Every visitor to this router shares that home; it has no account authentication and must not be exposed publicly. The normal anonymous mode stays temporary. Browser-local preferences and software outside the home volume are not preserved. Back up the volume separately.

## New-user template

To configure defaults, start a separate, private router on a different port with `PI_WEB_HOSTED_PORT=30150 node examples/hosted-piweb/router.mjs --template`. Open `http://127.0.0.1:30150/` on that machine, or use an SSH tunnel to reach it. It uses the persistent Docker volume `piweb-template-home`. Do not set the Google account environment variables for this router. Configure skills, plugins, MCPs, files, and Pi settings in its Pi Web UI, then close it before using the template. This mode has no account authentication and must not be exposed publicly.

Start the ordinary router with `PI_WEB_USE_TEMPLATE=1` to copy the home volume into each new guest worker and each newly created account. Existing account homes are never replaced; guests receive a fresh copy each time. Restart the ordinary router after setting the variable. The Windie provider and its temporary token are refreshed independently at worker startup, and missing default-model settings are filled in without overwriting settings from the template. Template files are copied, not shared with visitors. Templated accounts also have a small `-home-template-state` Docker volume recording that initialization finished; back it up along with the account's home volume.

The copy excludes npm's download cache, Pi's `auth.json`, `mcp-auth.json`, and session history, but it is not a general secret scrubber: API keys or tokens in other files (including model and MCP configuration), and files in the home, are copied. Keep personal credentials and private data out of the template. Browser-local preferences are not copied. Software installed outside the home volume must be provided by the worker image. Keep the template unchanged while workers are being created. Back up the template volume separately. Old `/workspace` volumes are not mounted, copied, or deleted.

Run `PI_WEB_WORKER_NETWORK=piweb-workers PI_WEB_GATEWAY_BIND=host.docker.internal node examples/hosted-piweb/template.test.mjs` on Docker Desktop to verify copying and account preservation with disposable volumes and no model calls. On Linux use the Docker bridge address for `PI_WEB_GATEWAY_BIND` instead.

## Google accounts

Configure a Google OAuth web application with an authorized redirect URI of `https://windieos.com/api/hosted-auth/callback` (or `http://127.0.0.1:30149/api/hosted-auth/callback` for a local OAuth client). Set these environment variables on the router host before starting it:

```sh
export PI_WEB_GOOGLE_CLIENT_ID='your-client-id'
export PI_WEB_GOOGLE_CLIENT_SECRET='your-client-secret'
export PI_WEB_PUBLIC_ORIGIN='https://windieos.com'
```

### Connected computers

Set `PI_WEB_DEVICE_PREVIEW=1` before starting the router to enable computer pairing. Rebuild the worker image after updating the application so the cloud workspace includes the selector. Back up `~/.pi-web/hosted-devices.sqlite` with the account database. The reverse proxy must support WebSocket upgrades on `/api/hosted-device/bridge`.

In the signed-in workspace, open **Connect a computer**. Copy the command and run it in Terminal on the Mac you want to access. For the production domain, the command is

```sh
curl -fsS https://windieos.com/connect | sh
```

The router serves the installer and the Mac package directly from the worker build, without starting a cloud workspace. Rebuild the worker image and restart the router to publish a new package. The installer downloads a private Node runtime from nodejs.org and the prebuilt app from the configured public origin. It verifies both downloads and caches them under `~/Library/Application Support/WindieOS/Connector`. No checkout, global Node installation, or administrator access is required.

Paste the code printed in Terminal into the dialog and approve it. This grants the signed-in account access to files and commands as the Mac user. The connector starts its own loopback server and uses the Mac's Pi settings and model providers. On a fresh Mac, configure a provider in **Models** to chat. Keep Terminal open and the Mac awake. Control-C stops the connector. Run the same command to reconnect using the pairing saved in `~/.pi-web/windie-device.json`.

Select the computer in the workspace menu from any browser signed into the same account. If the Mac disconnects, WindieOS reports it offline. Selecting a workspace affects other tabs in the same browser. Stale tabs block commands until reloaded.

For development from a checkout with Node 22.19 or later and dependencies installed, start a local Pi Web server on port 30141 or use an existing production build, then run

```sh
cd ~/WindieOS-hosted-piweb
WINDIE_ORIGIN=https://windieos.com node examples/hosted-piweb/device-client.mjs
```

On macOS, run `WINDIE_TEST_MAC_IMAGE=pi-web-full-worker:prototype node --test examples/hosted-piweb/device-install.test.mjs` to test the installer with a temporary home, a local router, and a fixture account.

For local use set the public origin to `http://127.0.0.1:30149` and set `PI_WEB_HOSTED_PORT=30149`. The origin must match the address used in the browser and the registered redirect URI. Do not combine Google accounts with `--local-persistent`. When configured, the hosted sidebar shows sign-in and sign-out controls. A Google account is identified by its verified Google subject and receives a separate home Docker volume; a guest continues to use temporary storage. Google profile access supplies the account's display name; sessions created before profile access was added show a generic name until the next sign-in. Signing in starts the account workspace, not a copy of the current guest workspace. Sign-in sessions are held in `~/.pi-web/hosted-accounts.sqlite`; back up that database and the account volumes. The browser session expires after 30 days. Browser-local preferences and software outside the saved home do not move across devices.

### Account access policies

Guests and accounts without an assignment use `standard`: 100 Windie requests per 24 hours and the host's enabled model scope. `expanded` has no Windie request limit and may use every model available through the host's configured providers. Requests are still counted for expanded accounts; switching back to standard applies the limit to the current 24-hour count. Provider limits and costs still apply. Policies apply only to the hosted Windie provider, not a visitor's own provider connections.

After starting the updated router, use these commands on the router host to list accounts and assign an existing account by its full account ID:

```sh
node examples/hosted-piweb/access.mjs list
node examples/hosted-piweb/access.mjs set ACCOUNT_ID expanded
node examples/hosted-piweb/access.mjs set ACCOUNT_ID standard
```

Names may not be unique; the assignment is stored against the account ID, never the name. The gateway enforces changes on the next request. The worker's visible model catalog is built at startup: close the account's tabs and let its worker stop, then return to see an updated list. Existing worker model settings can also disable models in that account's own Pi Web settings. The account database stores the assignments, so back it up with the account data. Policies are defined in `lib/hosted-access.ts`; there is no subscription or payment integration yet. Unlimited usage is not a spending cap.

Run `node examples/hosted-piweb/accounts.test.mjs` with the network and gateway environment above to check separate account volumes and persistence using fixture sessions. Actual Google sign-in requires configured Google OAuth credentials and a browser.

Run `node examples/hosted-piweb/persistent.test.mjs` with the network and gateway environment above to check recreation with dedicated temporary test volumes and a faux provider.

Run `node examples/hosted-piweb/smoke.mjs` for an isolated, no-cost end-to-end check using Pi's faux provider. It starts and removes two temporary workers; it does not call a paid provider.

Run `node --test examples/hosted-piweb/presence.test.mjs` to check heartbeat expiry and that ordinary background requests do not keep an expired worker alive. The test creates and removes its own Docker network and worker.

Run `node examples/hosted-piweb/live.mjs` to send one short request through a real host provider. This may consume provider credits. It selects the first available model unless both `PI_WEB_LIVE_PROVIDER` and `PI_WEB_LIVE_MODEL` are set.
