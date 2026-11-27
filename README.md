# NAVITARA Studio

NAVITARA Studio turns a video brief or an existing script into editable scenes and CPU-rendered MP4 video. The Next.js workspace uses the NestJS API, PostgreSQL, Redis/BullMQ and the Python FFmpeg media worker.

## Run locally on Windows

Use Node.js 22, npm and Docker Desktop in Linux container mode. From the repository root:

```powershell
npm install
npm run setup
npm run infra:up
npm run worker:up
```

Run the API and frontend in separate PowerShell terminals:

```powershell
npm run dev:api
npm run dev:web
```

Open http://localhost:3000 and register. The API applies database migrations at boot. Swagger runs at http://localhost:4100/docs. The frontend defaults to the local API and keeps application session tokens in HTTP-only cookies. For a deployed frontend, set the server-side STUDIO_API_URL and STUDIO_WEB_ORIGIN to the upstream API URL and the public web origin respectively.

## First export

1. Open **Create video** and enter a brief. To try the workflow without external providers, supply a custom script with blank lines between scenes.
2. Select the language, format, aspect ratio and resolution. Create the project and choose **Generate scenes**.
3. Review and save any scene edits before continuing. The custom-script path can render with plain backgrounds and no narration.
4. To include narration or stock footage, configure the relevant services in **Integrations**, then run the corresponding generation steps. Configure Piper on the API host if you want offline narration.
5. Choose **Render preview**, review it in the player, then choose **Export final video**. Download the MP4 and the latest generated SRT from the project.

## Verification

```powershell
npm run build
npm test
npm run test:e2e
```

The existing API end-to-end suite requires the API, PostgreSQL, Redis and FFmpeg worker. It creates isolated test accounts and render artifacts. The provider-free render path keeps external API costs out of the test suite.

See [requirements audit](REQUIREMENTS-AUDIT.md) for coverage and implementation priorities.

## Creator tools

- **Media library** searches configured stock providers and uploads local assets. Open a project scene to assign a saved image or video.
- **Voice studio** auditions configured voices, shows commercial-use information, and downloads generated audio.
- **Thumbnail studio** exports a 1280 × 720 PNG or JPEG design. Uploaded backgrounds are processed in the browser.
- **Shorts generator** starts a portrait project from a topic or script. Open a source project to create a portrait draft from selected scenes.
- **Content calendar** schedules internal planning dates. Draft dates do not trigger publishing.
- **YouTube SEO assistant** drafts editable metadata on a project with Gemini or Groq.

For live status, set NEXT_PUBLIC_API_URL at build time to the browser-reachable API endpoint and set WEB_ORIGIN on the API to the frontend origin. The web server uses STUDIO_API_URL for its own upstream requests. The workbench polls when WebSockets cannot connect.

### YouTube analytics

Enable YouTube Data API v3 and YouTube Analytics API for a Google OAuth web application. Set YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and the exact YOUTUBE_REDIRECT_URI on the API. For local development, register http://localhost:3000/youtube/callback in Google Cloud. Configure the OAuth consent audience and use a non-default CREDENTIALS_KEY. In the studio, an admin can connect individual channels from **YouTube channels**. The standard connection requests read-only permissions. Use the separate upload-access action for publishing.

### Saved automation workflows

Save a reusable sequence in **Automation**, select a project and run it on demand. The run history shows the current status and last error. The project shows live progress and offers cancellation. Calendar drafts do not run workflows automatically.

### Publishing, scheduling and source clips

Use **Connect with upload access** under **YouTube channels** to grant the additional upload scope. Existing analytics-only connections can continue to read reports. On a project, render a final export, save its YouTube upload draft, and ask a workspace admin to review and approve that export. Google controls the effective visibility and release time. If an upload cannot be confirmed, check YouTube Studio before submitting another export.

Use **Scheduled run** on a saved workflow for a one-time, daily, or weekly run. The first run uses the chosen local time. Repeats use fixed UTC intervals. The worker checks the scheduling user's workspace permission and current project availability when the run starts.

To clip an uploaded video, restart the upgraded media worker, upload the source in **Media library**, then open **Shorts generator**. Visual-cut suggestions scan up to five minutes locally. Review the range and create the portrait draft before rendering. A source with audio retains it unless muted in the scene editor. Splitting a scene clears its generated narration, so regenerate narration before the next export when needed.

### Narration languages

In **Voice studio**, choose English, Hindi, or Hinglish, select an ElevenLabs voice, and generate a sample. Voice labels show language metadata supplied by ElevenLabs. Hindi-supported voices appear first for Hindi and Hinglish. Hinglish uses automatic language detection for mixed Hindi and English text.

In **Create a video**, the video language also guides the recommended narration voice. For an existing project, open **Narration settings** in **Generation workflow**, choose the language that matches your scene text, and save. Generate narration again to apply the new settings. In **Automation**, use a language override with Script or Voiceover.

### Timed tracks, speech ranking, and YouTube thumbnails

Use **Timed visual, audio and text tracks** on a project to place picture-in-picture clips, text overlays, and audio at independent export times. Changes are local until **Save tracks**. Undo and redo apply to track edits in the open editor.

For speech-ranked Shorts suggestions, install the optional faster-whisper package in the media-worker runtime and place the English CTranslate2 model in `STORAGE_DIR/models/whisper-tiny-en`, or set `NAVITARA_WHISPER_MODEL` to another local model directory. The worker never downloads a model during a request. It analyzes up to three minutes and falls back to visual suggestions if speech analysis is unavailable. Unchanged speech suggestions retain recognized word timing in SRT and rendered captions. Editing the transcript or clip range falls back to estimated caption timing.

After a YouTube upload is confirmed, an admin can apply a PNG or JPEG from the media library. NAVITARA accepts images up to 2 MB. For Shorts, wait for YouTube to finish processing the video.

### Optional sample workspace

Set NAVITARA_SEED_EMAIL and NAVITARA_SEED_PASSWORD, then run npm run seed. The command creates a development workspace with two sample scenes and applies pending migrations. Running it again with the same credentials leaves the sample workspace as it is.

The browser smoke scenario in tests/browser/project-flow.js uses an isolated local browser session and registers a disposable account. With the preview stack running, open its URL in Playwright CLI, then run the scenario with playwright-cli run-code --filename tests/browser/project-flow.js.

Use **Live draft** to scrub unsaved layers and preview scene transitions. Choose **Custom position** to place a picture-in-picture layer using relative horizontal and vertical coordinates. Choose **FFmpeg preview** and render the current edit to review the export’s transitions, soundtrack ducking and loudness. If track changes are pending, the preview button saves them before rendering.

Projects show chapter markers derived from scene boundaries, and Content calendar can filter by connected channel or internal planning. YouTube reports include daily activity and top videos. Workspace admins can separately authorize and view estimated revenue for eligible channels.

## Optional S3 media storage

Set `S3_BUCKET` and `AWS_REGION` in the API environment. The API uses the standard AWS SDK credential chain. For an S3-compatible service, set `S3_ENDPOINT` and `S3_FORCE_PATH_STYLE=true` when the service requires path-style requests. Grant the API access to read and write objects and abort incomplete multipart uploads.

The API stores new media and rendered exports in the bucket and restores files into the shared local directory on demand. The FFmpeg worker continues to use the shared `STORAGE_DIR` and needs no bucket credentials. Existing files are served from disk. Keep that disk or migrate older objects before removing it. Leave `S3_BUCKET` empty for local-only operation.

## Database and browser verification

After running migrations, set `RUN_DATABASE_TESTS=1` and run `npm -w @navitara/api run test -- --runInBand budget-database.spec.ts`. The tests use your configured PostgreSQL database, create temporary records, and replace BullMQ with a test double. Use a dedicated database if possible.

Run `npx playwright install chromium firefox` once, then compile the shared and web workspaces and run `npm run test:browser`. The browser suite uses fixture responses and synthetic audio. GitHub Actions runs the browser tests in Chromium and Firefox alongside a separate PostgreSQL verification job.

## Local media cleanup

Run `npm -w @navitara/api run media:cleanup` for a read-only count of unreferenced local media older than seven days. After stopping the API and media worker and finishing queued exports, pass `-- --quarantine` if you want to move the candidates to a separate maintenance batch under `STORAGE_DIR/.quarantine`. Files can be restored by moving them back to their original relative paths. The command leaves object storage and database records alone.
