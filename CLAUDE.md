# Working on Maslife

Family nutrition and weight app (Keith and Leigh Ann). Single-file `index.html` on GitHub Pages, data in the
"Maslife Backend" Google Sheet behind an Apps Script web app (`backend/maslife_backend.gs`).

## Apps Script backend: always version-stamp it
Keith pastes the backend by hand, so every backend file must make the version obvious:
1. First lines are a header: `// MASLIFE BACKEND · vN · YYYY-MM-DD HH:MM CT` plus one line on what changed,
   then `var SCRIPT_VERSION = 'vN · YYYY-MM-DD HH:MM';`
2. Bump the number and time on every change, however small. Put the version in the file name you send.
3. The script returns SCRIPT_VERSION as `script`; the app shows it in the footer and Settings.
4. Keep the current source in `backend/` (no secrets: passcode and API keys live in Script Properties).
5. Remind him: Deploy → Manage deployments → edit → Version: New version → Deploy.

## App conventions
- Bump `BUILD` in index.html and `version.json` together on every app change (devices auto-reload on mismatch).
- Gemini only reads and estimates grams; calories/macros come from USDA numbers in the backend.
- "Send to Claude" inbox: see `tools/INBOX.md`. Its key (`CLAUDE_KEY`) lives in Script Properties and the cloud environment only.
- Accepted planned meals count as eaten automatically; FoodLog rows are exceptions or settled past days.
- Minimize taps. Keep UI changes from disturbing existing behavior.
- Portions show an estimated cooked weight and volume (`sizeOf` in index.html). For handheld food, put "1 serving is 2 tacos" in the recipe's notes and the app shows the count.
