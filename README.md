# Mattekampen

En lagbaserad mattequiz för klassrummet. Elever ansluter med en matchkod, lagen samlar poäng och resultattavlan uppdateras automatiskt.

## Publicera på Netlify

Netlify hostar webbgränssnittet och kör API:t som Netlify Functions. Supabase lagrar matchen och uppgiftsbanken så att de delas mellan alla enheter. **Kör inte `npm start` för en Netlify-publicering** – det kommandot startar bara den lokala utvecklingsservern.

1. Skapa ett Supabase-projekt.
2. Öppna projektets **SQL Editor**, klistra in innehållet i [`supabase/schema.sql`](./supabase/schema.sql) och kör det. Det skapar matchdatabasen och exempeluppgifterna.
3. I Supabase-projektets API-inställningar kopierar du projektets URL och `service_role`-nyckel. Nyckeln är hemlig och ska bara sparas som en Netlify-miljövariabel.
4. Publicera projektmappen till ett Git-repo och välj **Add new site → Import an existing project** i Netlify. `netlify.toml` anger automatiskt `public` som publiceringsmapp och `netlify/functions` som funktionsmapp. Inget byggkommando eller npm-paket behövs.
5. Lägg till följande under Netlifys miljövariabler för Functions:

   | Variabel | Värde |
   | --- | --- |
   | `SUPABASE_URL` | Projektets URL från Supabase |
   | `SUPABASE_SERVICE_ROLE_KEY` | Projektets hemliga `service_role`-nyckel |
   | `MATTEKAMPEN_ADMIN_PIN` | En lång, slumpmässig lärarkod (rekommenderat minst 16 tecken) |
   | `MATTEKAMPEN_ADMIN_SECRET` | En slumpmässig hemlighet för lärarsessioner |

   Skapa en hemlighet i PowerShell med `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Använd gärna en separat genererad kod för `MATTEKAMPEN_ADMIN_PIN`. Spara dem endast i Netlify, inte i källkoden eller i en `VITE_`-variabel.
6. Spara variablerna och starta en ny deploy. Öppna Netlify-adressen och logga in på **Lärare** med din `MATTEKAMPEN_ADMIN_PIN`.

API:t verifierar matchkod och svar på servern, låser samtidiga uppdateringar i databasen och lämnar aldrig rätta svar eller databasnyckeln till elevens webbläsare. Lärarsessioner gäller i åtta timmar. Alla spelare behöver använda samma Netlify-adress.

## Köra lokalt

Installera Node.js 18 eller senare och kör `npm start`. Lärarkoden skrivs ut i terminalen. Den lokala Node-servern använder `mattekampen-data.json` för att spara ett separat utvecklingsexempel. Vid Netlify-publicering används i stället Netlify Functions och Supabase.

## Matchflöde

- Läraren väljer antal lag, lagstorlek och uppgifter ur uppgiftsbanken.
- Eleverna anger matchkoden, sitt namn och lag innan matchstart.
- Rätt svar ger laget en poäng. Fel svar låser elevens svarsknapp i fem sekunder.
- Nästa uppgift visas när alla lag med anslutna spelare har svarat rätt, eller när läraren går vidare manuellt.
- Resultattavlan finns på `/board.html` och visar även vinnaren när matchen är slut.
