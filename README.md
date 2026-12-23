# Trophy Hub

Site (for you and friends) + Admin (for adding guides) + a small server that talks to PSN.

## Run
1. Install Node.js 18 or newer.
2. In this folder: `npm install`
3. Start: `ADMIN_PASSWORD=choose-a-password npm start`
   (Windows PowerShell: `$env:ADMIN_PASSWORD="choose-a-password"; npm start`)
4. Site: http://localhost:3000/   Admin: http://localhost:3000/admin/

## Sign in to PSN
Signing in is optional. Without it you can browse the games you added, their trophy lists and guides.
Signing in is only needed to track your trophy progress (including your account games on Home and Cabinet).
Sign-in happens inside the Android app (see the trophy-hub-android project): it opens Sony's own sign-in page, catches the
code Sony sends back, and gives it to the site, which sends it to `POST /api/login-code`. No passwords or codes are typed by users,
and users stay signed in for weeks. This uses the unofficial `psn-api` library, so Sony may change things without notice.

## Adding games, trophies and guides (Admin)
1. Open /admin/, sign in, tap Add a game.
2. Type the game name exactly as it appears on PSN (this is how your progress is matched).
3. Add a picture (upload or link).
4. Paste trophies into the Platinum / Gold / Silver / Bronze boxes, one per line.
   Optional description: `Trophy name | what to do`.
5. Optional: write a note for the top of the game (for example a warning).
6. Save, then use Add guide under any trophy: paste the text and, optionally, the PSNProfiles link.
Re-saving the lists keeps existing guides for trophies whose names did not change.

## Hosting
Needs a server that runs Node (Render, Railway, Fly.io, a VPS). Set ADMIN_PASSWORD as an
environment variable. Use HTTPS. Everything is stored in data/games.json (back it up).
