# 1TIPaDAY — Dagelijkse ICT Ochtendbriefing

[![Watch the video](https://img.youtube.com/vi/iISCeZgx1ag/maxresdefault.jpg)](https://youtu.be/iISCeZgx1ag?si=nkCvoxqLNtse2E8z)


Een goed leesbare **Paste-up zine-website** die elke ochtend om **07:30 (`Europe/Brussels`)** één complete ochtendbriefing toont met **6 categorieën**:

1. ⚡ **Tech-nieuws** (België/EU + broncheck)
2. 🛠️ **ICT-coördinatortip** (Vlaams onderwijs / Digisprong / Digiplan / EU AI Act)
3. 🎧 **Muziektip**
4. 🎬 **Filmtip**
5. 📱 **App-tip** (praktisch / open-source)
6. 📚 **Boekentip** (non-fictie, tech/retro-gaming, outdoor/reizen, graphic novel)

## Lokaal starten

```bash
npm install
npm run dev
```

De site werkt meteen zonder Firebase-configuratie via de ingebouwde fallback `public/editions.json` (met de **11 bestaande edities van 19 t/m 29 december 2026**).

## Firebase koppelen (Hosting + Firestore)

1. Vervang `your-firebase-project-id` in `.firebaserc` en vul je webconfig in via `.env` (zie `.env.example`) of rechtstreeks in `src/firebase.js`.
2. Deploy de Firestore rules:
   ```bash
   npx -y firebase-tools@latest deploy --only firestore:rules
   ```
3. Upload de 11 bestaande edities eenmalig naar Firestore:
   ```bash
   export GOOGLE_APPLICATION_CREDENTIALS=/pad/naar/service-account.json
   npm run seed:firestore
   ```
4. Bouw en deploy naar Firebase Hosting:
   ```bash
   npm run build
   npx -y firebase-tools@latest deploy --only hosting
   ```

## Dagelijkse automatisering (07:30, zomer- & wintertijd gratis)

De workflow `.github/workflows/daily-tips.yml` draait op `30 5 * * *` en `30 6 * * *` (UTC) en controleert als eerste stap `TZ="Europe/Brussels" date +%H == 07`. Zo draait `scripts/generate-tips.mjs` het hele jaar door gratis exact om **07:30 Belgische tijd**.

Stel in GitHub (**Settings → Secrets and variables → Actions**) deze secrets in:
- `GEMINI_API_KEY`
- `FIREBASE_PROJECT_ID`
- `FIREBASE_SERVICE_ACCOUNT` (volledige JSON van je service account)
- Optioneel voor de live Firestore-lezer in de frontend: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`.
