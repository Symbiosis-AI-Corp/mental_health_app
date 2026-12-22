# Stillpoint

A mental health questionnaire app inspired by lab-surveys. The homepage asks how you feel today and suggests a questionnaire based on your selection. The models estimate likelihoods for moderate anxiety, depression symptoms, and stress using the Kang Lee Lab legacy Cloud Run service.

## Run locally

Use Node.js 22.9 or newer.

```sh
npm install
npm start
```

Open http://127.0.0.1:3000. Run `npm run check` to validate JavaScript syntax.

| Environment variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Server-side OpenAI project key for signed-in chat. Set in local `.env` and in Vercel for deployed chat. |
| `OPENAI_MODEL` | Optional Responses API model override. Defaults to `gpt-5.4-mini`. |
| `SURVEY_API_URL` | Override the upstream URL, including its `/surveys` prefix. Defaults to the legacy Kang Lee Lab Cloud Run service that runs the DASS models. |
| `SURVEY_MULTICLASS_API_URL` | Optional override for the five-class DASS service, including its `/surveys` prefix. Defaults to the modern Kang Lee Lab Cloud Run service. |
| `HOST` | Bind address. Defaults to `127.0.0.1`. Set to `0.0.0.0` for container hosting. |
| `PORT` | Bind port. Defaults to `3000`. |

The Node server serves the frontend and proxies survey and model requests. Question definitions come from `GET /surveys/survey/<id>`. When Cloud Run cannot serve a definition promptly, the app uses the matching lab-surveys snapshot under `public/survey-definitions/`. Update these snapshots when the deployed model inputs change. The app sends `{ survey: "dass", mode, data, duration }` to `POST /surveys/results`. The mode is `anxiety`, `depression`, or `stress`. The answer object uses the definition's question IDs in order and contains integer values or integer strings. The model returns a numeric `positive` probability. Scoring requires Cloud Run and works independently of Clerk and Supabase.

## Accounts and daily feelings

Apply [the assessment rate-limit migration](supabase/add-assessment-rate-limit.sql) before deploying signed-in scoring. Each account can submit five assessments in a rolling hour across all questionnaires and devices. A submission uses a slot when it is sent for scoring, even if scoring later fails.

Stillpoint uses Clerk for login and Supabase Postgres for account data, like the height prediction app. Configure Clerk email sign-in and sign-up, then run [the SQL setup](supabase/setup.sql) in the intended Supabase project. Copy `.env.example` to `.env` and set these values before starting the server.

| Environment variable | Purpose |
| --- | --- |
| `APP_ORIGIN` | Exact browser origin, such as `http://127.0.0.1:3000` locally or the HTTPS app origin when hosted. |
| `CLERK_PUBLISHABLE_KEY` | Clerk publishable key for the sign-in UI. |
| `CLERK_SECRET_KEY` | Server-only Clerk key for verifying session tokens. A Clerk PEM public key in `CLERK_JWT_KEY` can also verify tokens. |
| `SUPABASE_URL` | Supabase project URL. |
| `SUPABASE_SECRET_KEY` | Server-only Supabase secret key or legacy service-role key. |

When signed in, select how you feel and choose **Save today’s feeling**. Saving updates the entry for the current local calendar day. **Profile** shows up to 30 recent entries and allows each to be deleted. Age, gender, and ethnicity are editable account profile fields. Existing guest profiles stay available in their original browser when signed out. Account profiles and daily entries are scoped to the Clerk user ID.

Questionnaires reuse compatible age, gender, and region values from the profile and ask for any missing answers. The app sends those answers to the Cloud Run API as guest submissions. Saved feelings and profile ethnicity stay in account storage. Guests can continue using questionnaires and their browser profile without configuring accounts.

First-time visitors start in Profile and can save their details or continue without saving. Returning visitors with a saved profile go to Home. Guest profiles stay in browser storage on the web and secure device storage in the mobile app.

Chat requires a verified Stillpoint account. The app sends typed messages and recent conversation turns to OpenAI, with response storage disabled in the request. Stillpoint does not save chat transcripts to Supabase or attach profile details or questionnaire answers. Chat can offer a questionnaire after a user sends a message. The home page offers guided feeling choices to guests.

The Severity questionnaires section offers separate eight-item anxiety, depression, and stress forms. Each result shows the estimated severity, the five severity probabilities, and the combined probability of moderate or higher severity.

For an existing database, run [the profile region migration](supabase/add-profile-region.sql) in Supabase before deploying a version with the region field. New databases can run the full setup SQL above.

For existing databases, also run [the name and date of birth migration](supabase/add-profile-name-and-birth-date.sql) before saving updated account profiles. Age is calculated from the date of birth. Existing profiles retain their saved age until a birth date is entered. Questionnaire region is derived from ethnicity. East Asian, Southeast Asian, and South Asian map to East. White or Caucasian and Latino or Hispanic map to West. All other selections map to Other.

## Web display ads

Set `ADSENSE_PUBLISHER_ID` to your `ca-pub-…` publisher ID and `ADSENSE_DISPLAY_SLOT_ID` to the numeric ID of a responsive display ad unit. Add both to Vercel’s Production environment and redeploy. A valid publisher ID enables `/ads.txt` and the AdSense verification meta tag. Both values enable a shared display banner below the homepage questionnaire list and below the anxiety, depression, and stress questionnaire forms.

Add the Stillpoint domain to AdSense for review. Keep Auto ads off for this site to retain the manual placement. Configure any required consent messages for the regions you serve in AdSense’s Privacy & messaging settings. The app requests non-personalized ads and does not send profile or questionnaire values as ad parameters.

## Android and iOS

The Expo app lives in [apps/mobile](apps/mobile). It uses the deployed Stillpoint API to score questionnaires and reads and writes the same signed-in profile and feelings history as the web app.

1. Deploy this repository to Vercel with the root directory set to the repository root. Set the web environment variables above and set `CLERK_ALLOW_NATIVE_SESSIONS=true` on the Vercel project. Use a dedicated Stillpoint Clerk application. With native sessions enabled, the API accepts verified session tokens from that Clerk instance with no browser origin claim and still checks the origin on browser tokens.
2. Enable email verification and email code sign-in in Clerk. For production, register the Android and iOS apps on the Clerk Dashboard’s Native applications page with the identifiers below. The in-app registration flow uses email verification without a required password or name. If the Clerk project requires additional signup fields, users can register on the web, then sign in on mobile with email code or password.
3. In `apps/mobile`, copy `.env.example` to `.env`. Set `EXPO_PUBLIC_API_BASE_URL` to the deployed Vercel origin and `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` to that same Clerk app’s publishable key. Run `npm ci` and `npm start`. Only the API origin and publishable key go in the mobile app.

The initial Android package and iOS bundle identifier are both `app.stillpoint.mentalhealth`. Confirm availability before linking signing credentials.

### GitHub Actions and EAS

[The workflow](.github/workflows/mobile.yml) runs web syntax checks, `npm run smoke`, mobile type-checking, and Android and iOS bundle exports on PRs and pushes to `main`. The smoke test uses loopback fixtures for auth, profiles, and scoring. It runs without service credentials. Make the `checks` job required in the `main` branch ruleset once GitHub has reported it.

**Web releases.** Keep the Vercel Git integration pointed at `main` for production. Verify a PR on its preview URL with non-production Clerk, Supabase, and survey settings. Check sign-in, profile save and reload, and one questionnaire submission. Merge after checks and preview verification pass, then verify the deployment for that commit on the custom domain. If production fails, restore the previous working deployment in Vercel and revert the faulty change on `main`.

**Mobile setup.** Link the existing Stillpoint Expo project from `apps/mobile` with `npx eas-cli@28.0.0 init --id <project-id>` and commit the resulting project ID. In EAS, set `EXPO_PUBLIC_API_BASE_URL` and `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` in the `production` environment. Provision both platforms' signing credentials with first interactive builds. For tester uploads, also configure the Google Play service account and App Store Connect credentials in EAS. Confirm the store records match the package and bundle identifiers above. If Play Console requires an initial manual upload, complete it before enabling tester uploads.

**Mobile releases.** Create the GitHub Actions environment `mobile-release`, restrict deployment to `main`, and configure required reviewers if supported by the repository plan. Store a scoped EAS `EXPO_TOKEN` there and set the repository variable `EAS_BUILD_ENABLED=true`. Dispatch [Build Android](.github/workflows/android.yml) and [Build iOS](.github/workflows/ios.yml) independently on `main`. Each workflow reruns CI and Expo checks before requesting its signed build. Leave tester upload off for the first signed build. After installing and smoke-testing a signed build on a device, enable `submit_to_testing` on a later run to queue an upload to Google Play internal testing or TestFlight. Confirm completion in EAS Submissions and the store dashboard. Promote builds through the stores after approval. If a tester build regresses, stop distributing it and rebuild the last known-good change with a new build number.
