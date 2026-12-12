# MyICE

## What it is

MyICE is a proof-of-concept demo of the Lightchain AIVM, which runs decentralized AI inference. The patient is Alex Demo, a made-up sample. This is not a medical app and it is not for real health data. Edits stay in the browser tab and reset when you reload. The demo is at https://myice.win.

## What the demo shows

The demo shows these AIVM features:

- A live job receipt with a Lightscan link
- A job-flow panel
- A translator
- A 3-line emergency brief
- A medication interaction check
- Sample document filing on this device
- Two models side by side
- A builder page that shows how MyICE calls the AIVM
- Doctor abroad

Emergency view is on the same site. The emergency key stays in the URL fragment. The browser does not send that fragment to the server.

## How it's built

The front end is static `index.html`, `demo.js`, and `sw.js`. GitHub Pages serves it, and Cloudflare sits in front of https://myice.win.

The server is Flask: `myice-server.py`, `demo_routes.py`, and `aivm_client.py`. It runs on Railway from the `Procfile`, `railway.toml`, and `requirements.txt`.

Vendor libraries are self-hosted in `/vendor`.

Contract sources live in `contracts/`. The server does not load those files. It keeps its own ABI in `myice-server.py`.

- `contracts/MyICEStore.sol` is the older vault. `storeFor` is open to any caller.
- The first store contract `0x2902Ff4e773E3dEB8C193d77442CE22e7d96299a` is retired. It has no owner switch, so it can't be turned off, and nothing in MyICE reads it any more, so anything written there never shows in the app.
- `contracts/MyICEStorePhase1.sol` is the sponsor-gated vault. Its function shapes match the ABI the server uses. This is the current store source.
- `contracts/MyICEStoreV2.sol` is not deployed. It expects a real secp256k1 signature, which these accounts do not have.

## Run the front end locally

From the repo root:

```
python3 -m http.server 8000
```

Open http://127.0.0.1:8000. The page calls the `BACKEND` constant for API requests. That constant is in the main script in `index.html`. Set it to your own server origin, with the scheme and no path on the end, then reload.

## Run the server

```
pip install -r requirements.txt
gunicorn myice-server:app --bind 0.0.0.0:$PORT --workers 1 --threads 4 --timeout 400
```

That start command is the `Procfile`. `railway.toml` records a Python start command for Railway. Set `PORT` if you are not on Railway. Put secrets in the environment, never in the repo.

Each AIVM job costs LCAI. The fee depends on the model. A fork pays those jobs from its own wallet. The demo writes the day's job count and spend to the cap file on `/data`.

| Name | What it does | Safe default |
| --- | --- | --- |
| LIGHTCHAIN_PRIVATE_KEY | The fork's own funded wallet. It pays AIVM jobs. Never commit it. | Unset |
| MYICE_DEMO | Turns demo mode on. `0`, `false`, `no`, or `off` opens the old routes. | On (`1`) |
| MYICE_TEST_MODE | When on, `/api/demo` returns a fixed line and spends nothing. | Off |
| MYICE_DEMO_CAP | Path of the demo cap file. | `/data/myice-demo-cap.json` |
| DEMO_JOBS_PER_DAY | How many demo jobs one UTC day allows. | `200` |
| AIVM_DAILY_ALLOWANCE_LCAI | Daily delegate allowance, in LCAI. | `5` |
| AIVM_MODEL_PRIMARY | Model for a normal demo job. | `mistral-small:24b` |
| AIVM_MODEL_FALLBACK | Model tried once when the primary draw returns no job. | `llama3-8b` |
| CORS_ORIGINS | Comma-separated browser origins. Do not use `*`. | `https://myice.win` plus local dev origins |
| PORT | HTTP port. | `5000` |
| MAX_HTTP_BODY | Largest request body, in bytes. | `1048576` |
| MAX_PROMPT_CHARS | Longest AI prompt the old routes accept. | `12000` |
| CHAT_RATE_PER_MIN | AI calls per address per minute on the old routes. | `5` |
| CHAT_RATE_PER_DAY | AI calls per address per day on the old routes. | `30` |
| IP_RATE_PER_MIN | Requests per IP per minute. | `30` |
| STORE_RATE_PER_5MIN | Store calls per address per five minutes on the old routes. | `1` |
| DAILY_LCAI_CAP | Daily spend backstop, in LCAI. | `50` |
| LCAI_PER_JOB | Assumed LCAI per small-model job for that backstop. | `0.02` |
| MAX_CONCURRENT_JOBS | How many old-route AI calls may run at once. | `8` |
| MAINTENANCE | When `1`, `true`, `yes`, or `on`, every request looks for `maintenance.html`. That file is not in this repo. Leave this unset. | Off |
| FREE_AI_UNTIL | Legacy. Unused in demo mode. Unix time for the old tester window. | `1797465599` |
| PREMIUM_WHITELIST | Legacy. Unused in demo mode. Comma-separated addresses that skip the old payment check. | Empty |
| PAYMENT_WALLET | Legacy. Unused in demo mode. Overrides the old payment receive address. | Unset |
| MYICE_PREMIUM_STORE | Legacy. Unused in demo mode. Path for the old premium record file. | `/data/myice-premium.json` |

## Security notes

Never commit `.env` or keys. `.gitignore` already ignores `.env`.

The demo stores no real health data. The sample is fictional, and edits reset on reload.

The emergency key stays in the URL fragment.

In demo mode the old real-app routes return 410. Use `/api/demo`.

## Disclaimer

This is a demo only. It is not medical, legal, or financial advice. The software is provided "as is" under the MIT License. Read the in-app Demo terms at https://myice.win.

## Contact

- 𝕏 [@KeikoDevLCAI](https://x.com/KeikoDevLCAI)
- [Contact Developer via OrcaMail](https://orcamail.ai)
- [Get LCAI ↗](https://bridge.lightchain.ai/)
- [Other Orca dApps](https://keiko-dev-lcai.github.io/orcapod/)
