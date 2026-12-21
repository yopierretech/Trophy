# Trophy Hub

Site (for you and friends) + Admin (for adding guides) + a small server that talks to PSN.

## Run
1. Install Node.js 18 or newer.
2. In this folder: `npm install`
3. Start: `ADMIN_PASSWORD=choose-a-password npm start`
   (Windows PowerShell: `$env:ADMIN_PASSWORD="choose-a-password"; npm start`)
4. Site: http://localhost:3000/   Admin: http://localhost:3000/admin/

## Sign in to PSN (on the site)
Sign in at playstation.com, then open https://ca.account.sony.com/api/v1/ssocookie
and paste the `npsso` value into the site. It is used once and is not stored.
This uses the unofficial `psn-api` library, so Sony may change things without notice.

## Adding games, trophies and guides (Admin)
1. Open /admin/, sign in, tap Add a game.
2. Type the game name exactly as it appears on PSN (this is how your progress is matched).
3. Add a picture (upload or link).
4. Paste trophies into the Platinum / Gold / Silver / Bronze boxes, one per line.
   Optional description: `Trophy name | what to do`.
5. Save, then use Add guide under any trophy. Fill in the author and the link to the original so credit is shown.
Re-saving the lists keeps existing guides for trophies whose names did not change.

## Hosting
Needs a server that runs Node (Render, Railway, Fly.io, a VPS). Set ADMIN_PASSWORD as an
environment variable. Use HTTPS. Everything is stored in data/games.json (back it up).
