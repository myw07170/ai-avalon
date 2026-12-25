# Vercel + Supabase Deployment

参考栈：

- GitHub repository containing this project
- Vercel
- Supabase
- Email + password auth with email confirmation
- Initial balance of 2 game credits per account

本地开发和 mock 模式不需要 Supabase。公开 remote 部署建议启用认证与额度限制，避免未授权请求消耗模型预算。

## Supabase

1. Create a Supabase Free project.
2. In **Project Settings > API**, copy:
   - Project URL -> `NEXT_PUBLIC_SUPABASE_URL`
   - publishable key -> `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - secret key -> `SUPABASE_SECRET_KEY`
3. In **SQL Editor**, run every SQL file in [`supabase/migrations`](../supabase/migrations)
   in filename order. Do not stop after the first migration; later files add production
   schema used by released features such as replay history.
4. In **Authentication > Providers**, enable Email.
5. In **Authentication > Sign In / Providers**, enable email confirmation.
6. After the first Vercel deployment, set:
   - Site URL: the production Vercel URL
   - Redirect URLs: production URL, `https://<your-domain>/auth/callback`, and `http://localhost:3000/**`
7. Run Supabase Security Advisor and fix any reported issue before sharing the deployment.

## AI voice

AI voice is enabled by default and uses browser speech when cloud synthesis is unavailable. For authenticated deployments, apply [the voice-quota migration](../supabase/migrations/20261202234350_ai_speech_quota.sql) before enabling cloud synthesis.

For [QwenCloud](https://docs.qwencloud.com/api-reference/speech-synthesis/qwen-audio-tts/websocket-api) in Singapore, set these server environment variables and use a [QwenCloud pay-as-you-go key](https://docs.qwencloud.com/api-reference/preparation/api-key) from the same region:

```dotenv
AVALON_TTS_PROVIDER=qwencloud
AVALON_TTS_REGION=ap-southeast-1
AVALON_TTS_API_KEY=
```

QwenCloud defaults to `ap-southeast-1` and also supports `cn-beijing`. For [Alibaba Cloud Model Studio](https://help.aliyun.com/en/model-studio/qwen-audio-tts-websocket-api), set `AVALON_TTS_PROVIDER=dashscope` or omit it, and set `AVALON_TTS_WORKSPACE_ID` to the workspace for the API key. Model Studio defaults to `cn-beijing` and also supports `ap-southeast-1`.

Both providers use `qwen-audio-3.0-tts-plus`. A blank key or a Token Plan key (`sk-sp-`) activates browser speech. Restart the local dev server or redeploy after changing the environment variables.

Keep `NEXT_PUBLIC_REQUIRE_AUTH=true` on public deployments. The authenticated endpoint reads the current AI speech from the saved game and reserves a separate allowance of 200 requests and 50,000 characters per account per UTC day. Local or private installations can use the same environment variables with authentication disabled. If neither cloud nor browser speech can play, the game continues with text. The **AI voice** button can be turned off and back on to retry.

## Existing database upgrades

Apply [the initial game credits migration](../supabase/migrations/20261205203450_two_initial_game_credits.sql)
before deploying the updated sign-up copy. It sets the default for new credit records to 2 and preserves existing balances.

### Watcha Pay sandbox

Apply the `watcha_paid_game_starts` migration before enabling purchase. Configure a sandbox quantity product with a five-game option using `count` as the unit. Set `WATCHA_PAY_API_KEY` and `WATCHA_PAY_ENTITLEMENT_ID` as server environment variables from that same application and sandbox environment. Leave both unset on deployments using site credits alone. [Watcha Pay console](https://pay.watcha.cn/console/account) · [Integration guide](https://pay.watcha.cn/agent.md)

Use a test account in an isolated Supabase project with `NEXT_PUBLIC_REQUIRE_AUTH=true` and `NEXT_PUBLIC_AI_MODE=remote`. `LLM_PROVIDER=mock` exercises the platform session and quota flow with simulated model responses. Record the paid balance before purchase, complete the simulated purchase from the account dialog, refresh credits, and open a platform model game once the site credits are exhausted. Recover the game and verify that the paid balance was decremented only once. Keep the configured entitlement available while any paid start is pending so that the original deduction can be resolved.

### Watcha Pay production

After sandbox verification, confirm the live product is active with the intended price and game count. Apply outstanding Supabase migrations before merging to the Vercel production branch. Set `WATCHA_PAY_API_KEY` and `WATCHA_PAY_ENTITLEMENT_ID` for the same live application in Vercel Production. The deployment picks up those values on its next build. To pause new purchases, suspend the product in Watcha Pay and keep its server configuration available for existing balances and pending charges. [Watcha Pay integration guide](https://pay.watcha.cn/agent.md) · [Vercel environment settings](https://vercel.com/docs/environment-variables/managing-environment-variables)

### Game recovery and credits

For game recovery, apply `20261003225020_active_game_recovery.sql` before deploying
the application. It adds the account's single active-save slot and backend-only
transaction RPC. No additional environment variables are needed. Do not expose
the new tables or RPC to `anon` or `authenticated`. See [game recovery](game-recovery.md)
for lease behavior, compatibility, and isolated database/browser tests.

For unified account credits, apply `20261005194426_unified_game_credits.sql` together
with the matching application release. That migration merged each existing account's free and
purchased balances into `user_credits.games_remaining`, removed the old balance
columns, and set the default balance to 1. Keep the historical
migrations unchanged and apply all files in order for a new database.

Pause credit reads and game-start requests and let in-flight requests finish before
applying this migration. Deploy the matching application before resuming requests:
the previous application expects the removed columns and the old API response.
Existing sessions, account read permissions, and per-game AI call limits are preserved.

Alternatively, keep the site available by first deploying a temporary compatibility
version that reads either database schema and supplies both API response contracts.
Apply the migration, then promote the final single-balance application. This was the
release sequence used on October 5, 2026. The final application retains no legacy
balance fields. Keep the local migration filename's version aligned with the version
recorded in `supabase_migrations.schema_migrations`.

## Vercel

Import your GitHub repository into Vercel.

Use:

- Framework Preset: Next.js
- Production Branch: `main` or your chosen release branch
- Build Command: `pnpm build`

Authenticated Vercel production builds run [a database check](../scripts/check-deployment.mjs)
before Next.js builds the application. It verifies the server key, the presence of
`EXPERIENCE_CRON_SECRET`, read access to the v5 game and experience RPCs, and access
to the frozen snapshot table. The probe uses a random UUID and never starts a session.
Keep Vercel system environment variables enabled and use the package build command.
Local and preview builds skip the production check. Verify the scheduler separately
as described under [Experience](#experience).

If the check fails, compare the linked project's migration history with the release
and inspect the pending changes before applying them. In particular, review credit
defaults independently. After an incomplete rollout, check for active v5 games missing
their frozen library. Installing the migration only freezes new games. For an untouched
deal in SETUP with no batch, decisions or AI calls, restore the missing snapshot from
the owner's original library if its state at deal time is known. Preserve the original
session and any existing snapshot.

### Harness releases

Each release commit selects **one Harness version for all new web games** in
[production.ts](../src/lib/ai/harness/production.ts). The current selection is
`reflective-experience-v1`. All AI seats use Persona, Perspective, `hybrid` public
history and `reflective_hybrid` private memory with `social_v1` reflection.
Authenticated remote games also use and learn from account experience.
Existing games resume with their saved history, memory and experience settings.
The selection applies at game creation. The AI endpoint continues to validate
requests against its schema without enforcing a release ID.

**Local experiments.** Pass the desired configurations and client directly to
`runGame`. Leave the production selection unchanged. Keep private scripts, credentials
and results outside the release. The application must build and run without them.
[vercel.json](../vercel.json) disables automatic Git deployments for `exp/**`.
Manual deployments are still possible, so use the release branch for production builds.

**Promoting a tested design**

1. Update `PRODUCTION_HARNESS`, its ID and the [expected configuration for every seat](../src/lib/ai/harness/production.test.ts)
   in the same release commit. Keep Persona and Perspective at the settings supported by saved games.
2. Check save compatibility before enabling the design. The current release writes
   v5 for authenticated remote games and v4 for local or Mock games. Both store
   per-seat history and memory. The preset change adds no migration. Verify the
   existing [Experience migration and scheduler](#experience) before release.
   See the [recovery protocol](./game-recovery.md).
3. Run `npm test -- src/lib/ai/harness/production.test.ts src/store/recovery.test.ts`.
   In a preview with separate test credentials, start a new game and resume a game
   saved before the change. Verify that only the new game picks up the new settings.
4. Check **Settings → Environments → Production → Branch Tracking** and merge the
   tested commit into the configured production branch (typically `main`).

**Rollback.** Restore the previous selection and its test on a build that can
read all save versions already issued. Repeat the new-game and recovery checks
before deploying. Keep v4 and v5 readers even when rolling back to `experience-v1`.

Production environment variables:

```dotenv
NEXT_PUBLIC_AI_MODE=remote
NEXT_PUBLIC_REQUIRE_AUTH=true
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
LLM_PROVIDER=
LLM_API_KEY=
LLM_MODEL=
LLM_BASE_URL=
LLM_EXTRA_BODY=
LLM_MAX_TOKENS=
LLM_TIMEOUT_MS=
LLM_MAX_RETRIES=2
MAX_AI_CALLS_PER_GAME=250
```

`LLM_BASE_URL`, `LLM_EXTRA_BODY`, `LLM_MAX_TOKENS`, and `LLM_TIMEOUT_MS` are optional unless your chosen provider/model needs them.

For Qwen/DashScope-compatible production deployments, prefer:

```dotenv
LLM_TEMPERATURE=default
LLM_EXTRA_BODY={"enable_thinking":false}
LLM_MAX_TOKENS=700
LLM_TIMEOUT_MS=18000
LLM_MAX_RETRIES=2
```

If a Qwen model rejects `enable_thinking`, use `LLM_EXTRA_BODY={"thinking_budget":0}` instead. Do not use OpenAI's `{"reasoning_effort":"minimal"}` with Qwen/DashScope-compatible endpoints.

Vercel only applies environment variable changes to new deployments. After changing Supabase Auth URLs or Vercel env vars, redeploy.

### Bring your own LLM

1. Open **Use your own LLM** in the lobby sidebar. Choose a provider and enter
   your API key, model ID, and Base URL if your provider needs a specific endpoint.
2. Select **Save and enable**. Set the model-call switch to **remote · call model**
   and start a new game.

- **OpenAI `gpt-5-nano`.** Choose OpenAI, enter `gpt-5-nano`, and leave
  Temperature blank. A blank Temperature or `default` lets the provider choose
  its default. Enter a value from `0` to `2` only for models that accept it.
  [OpenAI parameter compatibility](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-5.4)
- **QwenCloud.** Choose Qwen and use a pay-as-you-go API key with the Base URL
  for the region where the key was created. For example, a Singapore key uses
  `https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1`. Enter a model
  ID available in that region. QwenCloud limits Token Plan to interactive use
  in supported coding and agent tools.
  [QwenCloud regions and endpoints](https://docs.qwencloud.com/developer-guides/getting-started/regions)
  · [Token Plan usage policy](https://docs.qwencloud.com/token-plan/token-plan-permissions-and-usage)

The checked-in `vercel.json` enables Fluid compute and configures `/api/ai` for
300 seconds with request cancellation. After deploying, verify the AI function's
maximum duration is 300 seconds in Vercel's deployment details. Platform-credit
games retain their existing 54-second provider budget.

BYOK games share a 270-second budget across all attempts, including response-body
reads. The browser has a 315-second safety timeout. Exhausting the budget pauses
the game at its checkpoint and shows Retry and Save and exit; retrying uses the
same game/session and preserves completed decisions.

Leave **Extra body JSON** empty to use the model's default thinking settings.
BYOK games read this field from the user's configuration. The provider's
separate reasoning context stays within the current request for validation retries.

References: [QwenCloud thinking](https://docs.qwencloud.com/developer-guides/text-generation/thinking),
[Vercel Fluid compute](https://vercel.com/docs/fluid-compute),
[Vercel duration](https://vercel.com/docs/functions/configuring-functions/duration).

## Experience

1. Apply [the Experience migration](../supabase/migrations/20261225010000_experience.sql) after all earlier migrations. It wraps the existing game RPC. Keep v5 readers in any rollback. Older games continue without learning.
2. Set a dedicated random server-only `EXPERIENCE_CRON_SECRET`. Optionally set `EXPERIENCE_PRICES_USD` to a JSON object keyed by model ID, with numeric input and output USD per million tokens. Missing provider usage or missing rates mean unknown cost.
3. Enable pg_cron and pg_net. In [Supabase Vault](https://supabase.com/docs/guides/functions/schedule-functions) set `avalon_base_url` to the HTTPS deployment origin and `avalon_experience_cron_secret` to the same dedicated secret. Run [the scheduler SQL](../supabase/experience-cron.sql) separately. Each minute it checks for platform work or expired temporary material. The internal POST returns 202 and schedules bounded work. Never use a Supabase admin key as the scheduler secret.
4. Verify unauthorized POST returns 403, inspect cron.job_run_details and check that unfinished platform games are picked up after the browser closes. Monitor unknown calls, failed steps, aged pending tasks and temporary data older than seven days. The cleanup task must remain enabled for BYOK deployments too.
5. Test both new and resumed games in an isolated preview before enabling the release. To roll back new games, omit experience from the release preset and retain the v5 readers, worker and migration until existing games finish. To pause platform scheduling during an incident, disable the Cron job and the immediate worker together. Explicit retries may incur additional provider charges.

## Manual Acceptance

- Sign up with email and password.
- Confirm the email from the mailbox.
- Sign in.
- With a new account that has no purchased credits, check that the account shows 2 games remaining.
- Start a game with the platform model. Refresh and resume the same game, then verify that 1 credit remains.
- Finish or abandon the first game. Start a second platform game and verify that the balance reaches 0.
- Finish or abandon the second game. A third platform game should be blocked with an insufficient-credits message.
- Sign out; `/api/ai` should reject calls without a valid session.
