# PackTrack frontend

PackTrack is a lottery-ticket pack inventory and shift-reconciliation tool for
convenience-store staff. This is the React + Vite web app.

- Talks only to the PackTrack API, set with `VITE_API_URL`
  (production: `https://easylotto.onrender.com/api`).
- Loads no third-party scripts, iframes or tracking.

```bash
npm install
npm run dev     # local dev server
npm run build   # production build to dist/
```
