# Team backend (Supabase)

The `/team` page is a private, invite-only space with a roadmap, a mind map and a chat. The site
itself stays static on GitHub Pages; the data lives in a Supabase project.

## How it is protected

- **End-to-end encryption.** Team name, member names, roadmap, mind map and chat are encrypted in
  the browser (AES-256-GCM) before they are sent. Supabase stores only ciphertext.
- **Password never reaches the server.** The browser stretches it (PBKDF2, 600,000 rounds) and splits
  it into two unrelated values: one becomes the Supabase account password, the other unlocks the
  user's private key and stays in the browser. Consequence: **there is no password reset.** A user
  who forgets the password needs a new account and a new invite.
- **Invite only.** Only accounts listed in `team_creators` can create teams. Others join with a link
  from the head of the team. The secret part of the link is in the `#fragment`, which browsers never
  send to a server; the server keeps only a hash of a proof derived from it. Links expire (at most
  7 days), have a use limit, and can be revoked.
- **Row level security.** Every table is closed to anonymous visitors. Signed-in users only see rows
  of teams they belong to, only the head manages invites and members, and columns like `role`,
  `sender_id` and `created_at` cannot be written by clients at all.
- **Removing a member rotates the key.** New content is encrypted with a key the removed member never
  had, and all open invites are revoked.

## Tests

```bash
npx vitest run test/lib/team                 # encryption
bash supabase/test/run-security-test.sh      # attacks a throwaway Postgres + PostgREST in Docker
```

The second one runs the migration in plain Postgres with Supabase's roles and default privileges,
then tries what an anonymous visitor, an outsider with an account, a member and the database owner
could try. The GitHub Actions workflow runs both before every deploy.

## Setting up the project (once)

1. Create a free project at <https://supabase.com> (an EU region such as Frankfurt is closest).
2. **SQL Editor → New query**: paste all of `migrations/0001_team.sql` and run it. Then do the same with `migrations/0002_site.sql` (newsletter, visit counts, team files).
3. **Authentication → URL Configuration**: Site URL `https://kokoau-games.github.io/team`; add the
   same address under Redirect URLs.
4. **Authentication → Sign In / Providers → Email**: keep *Confirm email* on.
5. **Project Settings → API**: copy the *Project URL* and the *anon / publishable* key. Both are
   public by design. Store them in GitHub as repository variables `SUPABASE_URL` and
   `SUPABASE_ANON_KEY` (Settings → Secrets and variables → Actions → Variables), then re-run the
   deploy workflow.
6. Open `/team`, create your account and confirm the email. Then allow yourself to create teams in
   the SQL Editor (put your own email in the quotes):

   ```sql
   insert into public.team_creators (user_id)
   select id from auth.users where email = 'you@example.com';
   ```

7. Reload `/team`, create the team, and send invite links from the Members tab.

Free Supabase projects pause after a week without any requests; open the dashboard to wake one up.

## Site extras (0002_site.sql)

- **Newsletter**: visitors call `subscribe(email, lang)`; nobody can read the list through the API except
  team creators (`newsletter_export`, shown as "Site owner" in the Team area, with a CSV that has an
  unsubscribe link per address: `/unsubscribe?t=<token>`).
- **Visit counts**: `track_view(path)` adds 1 to a per-page, per-day counter. No cookies, IPs or visitor
  data; skipped when the browser sends Do Not Track. Only team creators can read them (`site_stats`).
- **Team files**: encrypted in the browser with the team key, stored in the private `team-files` bucket
  as `<team id>/<file id>` (10 MB each, 300 per team). Upload needs your own `team_files` row; only the
  uploader or the head can delete.
