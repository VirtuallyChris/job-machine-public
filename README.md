# Job Machine

A self-hosted job search that runs on your own computer or NAS:

- **Finds jobs** on the career boards of the companies you care about (Greenhouse, Lever, Ashby, Workday, SmartRecruiters and a dozen more ATSs) plus a few job-search services, every hour and once fully each day.
- **Scores each job 0-100** against what you want (role, level, place, industries, companies you love or avoid) and shows why. It learns from your 👍 and 👎.
- **Tracks a pipeline:** New → Make docs → Docs ready → Applied → Interviewing.
- **Pushes a phone notification** when a strong new job appears (install it to your Home Screen).
- **Works with [Claude Code](https://claude.com/claude-code)** to write a tailored, one-page resume and cover letter for each job from your accomplishments bank, and to fill in applications with you. See `CLAUDE.md`.

Everything personal lives in one folder, `profile/`, that never goes in git.

## Set it up

You need Docker (or Node 24 to run it directly), and Python 3 + Google Chrome on the computer where documents are built.

1. **Get the code**
   ```bash
   git clone <this repo> job-machine && cd job-machine
   ```
2. **Make your profile** (personal, git-ignored):
   ```bash
   cp -r profile.example profile
   ```
   Fill in `profile/person.json` (name, contact details), `profile/accomplishments.md` (every true fact about your work: this is what your documents are written from) and `profile/application-answers.md` (standard answers for application forms).
3. **Tune the search** in `config/search.json`: your regions (cities and state), the roles and levels you want, industries and companies to boost or sink. `config/companies.json` is the watchlist of company boards to read; add the companies you want (each entry names its ATS and board id). Out of the box it's a starter for senior marketing / brand / content roles in the SF Bay Area, New York and remote.
4. **Run it**
   ```bash
   docker compose up -d --build
   ```
   Then open `http://<this machine>:8790`. The first scan starts about 30 seconds after the app does. Or run it directly: `npm ci --ignore-scripts && npm run build && npm start`.
5. **Optional:**
   - **Away from home:** set a password in Settings, then put a reverse proxy with HTTPS (Caddy, Nginx) in front of port 8790. Requests through the proxy need that password; the app refuses anything that isn't from your home network or the proxy.
   - **Phone alerts:** open the app over HTTPS, add it to your Home Screen, then Settings → Phone alerts → Turn on alerts.
   - **More listings:** a free [Adzuna](https://developer.adzuna.com/) key in Settings.

## Documents

`tools/tailor/build.py` turns a job's `tailor.json` (see `profile.example/tailor.example.json`) into a one-page PDF resume and cover letter, HTML copies for the app's review viewer, and a Word backup:

```bash
cd tools/tailor && npm install && cd ../..   # once, for the Word backup
python -I tools/tailor/build.py job-data/applications/<folder>
```

It finds your profile in `PROFILE_DIR`, else in `.job-machine.local.json` (`{"profileDir": "..."}`, git-ignored), else in `./profile`. Claude Code does all of this for you; see `CLAUDE.md`.

## Develop

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
```

The GitHub Actions workflow tests every push to `main`, then builds and publishes a Docker image to GHCR. Point your compose file's `image:` at it and run Watchtower to update automatically.

## Safety

Page content from job boards is untrusted: the page only sets it with `textContent`, under a strict Content-Security-Policy. The app only talks to the job boards and push services on its outbound allowlist (`src/net/allowlist.ts`), and runs in a read-only container. Claude never creates accounts, enters passwords or solves CAPTCHAs for you.
