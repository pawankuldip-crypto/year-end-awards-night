# Year-End Awards Night

Nominate. Vote. Reveal. Frame it.

A team awards app. Everyone nominates and votes privately from one link on their phone. The host reveals the winners on the big screen with a drumroll, confetti, an AI-written citation and a printable certificate for each winner.

Built for the AI in HR Bootcamp, Build-Along 3 (Mesa School of Business × Talent Mosaic).

## How it is put together

| Part | Where it runs | Files |
|---|---|---|
| Web page | GitHub Pages (free static hosting) | `index.html`, `styles.css`, `app.js`, `config.js` |
| Database and rules | Supabase (Postgres) | `supabase/schema.sql` |
| AI citations and category ideas | Supabase Edge Function calling the Claude API | `supabase/functions/ai/index.ts` |

Supabase does not serve web pages, so the page itself is hosted on GitHub Pages and talks to Supabase.

**How the security works**
- The browser only uses the Supabase *publishable* key, which is meant to be public.
- No table can be read or written directly from the browser. Every action goes through a database function that checks the rules: no self-nominations or self-votes, one ballot per name, and voting only while voting is open.
- The host is whoever holds the event's host key. The key is created with the event and kept in the host's browser and the private host link.
- The host sees nominations without nominators and vote totals only.
- The Claude API key lives only in the Edge Function's secrets. Only the host of an event can call the function.

## 1. Set up Supabase (about 5 minutes)

1. Open your project in the [Supabase dashboard](https://supabase.com/dashboard).
2. Go to **SQL Editor → New query**, paste the whole of `supabase/schema.sql`, and click **Run**.
3. Check that `config.js` has your project URL and **publishable** key (Project Settings → API Keys). Never put the secret key in this file.

## 2. Turn on the AI (optional, about 5 minutes)

The app works without this. Citations then use a simple template that you can edit before the show.

You need the [Supabase CLI](https://supabase.com/docs/guides/cli) and a Claude API key from the [Claude Console](https://platform.claude.com).

```powershell
npm install -g supabase
supabase login
supabase link --project-ref bugetnjtbbzwtputeowe
supabase secrets set ANTHROPIC_API_KEY=your-claude-api-key
supabase functions deploy ai --no-verify-jwt
```

`--no-verify-jwt` is needed because the new publishable keys aren't JWTs. The function checks the host key itself instead.

The function uses `claude-opus-5-5` at low effort, so the reveal stays quick. It has server-side refusal fallback turned on, so if a request is declined it is retried on a fallback model. To change the model, edit `MODEL` in `supabase/functions/ai/index.ts`.

## 3. Put the code on GitHub and publish it

**Option A: GitHub website (no tools to install)**
1. On GitHub, create a new repository, for example `year-end-awards-night`.
2. Click **uploading an existing file** and drag in everything from this folder, including the `supabase` folder.
3. Commit.

**Option B: command line** (needs [Git for Windows](https://git-scm.com/download/win))

```powershell
git init
git add .
git commit -m "Year-End Awards Night"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/year-end-awards-night.git
git push -u origin main
```

**Publish with GitHub Pages:** in the repository, go to **Settings → Pages → Build and deployment**, set Source to **Deploy from a branch**, pick `main` and `/ (root)`, and save. After a minute the app is live at `https://YOUR-USERNAME.github.io/year-end-awards-night/`.

## 4. Run your awards night

1. Open the app and click **Create an awards night**. That browser becomes the host.
2. Copy the **host link** and keep it private. It lets you host from another device, such as the laptop connected to the big screen.
3. Edit the categories, paste in your team, then share the **team link**.
4. **Open nominations**, review them and remove anything unkind, then **Open voting**.
5. **Close voting & build the reveal**, then **Start the show** on the big screen. Press Next or the right arrow to reveal each award.
6. Winners save their certificates as PDF or PNG.

For a live demo with only a few people in the room, use **Add sample nominations** and **Add sample votes** to fill in the rest of the team.

## Known limits

- Anyone with the app's address can create an awards night. Each night is private to its links, but if that matters to you, add Supabase Auth or a rate limit.
- A name can only vote from the device that first used it. If someone switches phones, the host can free up the name.
- Whoever administers the Supabase project can read raw ballots in the database.

## Ideas to try next

- A "Lifetime achievement" award only the host can give
- A Hall of Fame page listing the winners of every awards night
- A "Show begins in…" countdown on the big-screen page
