# KOKOAU web – stav (2026-12-13)

Hotové: Adelheid obsah, logá, analytika (Cloudflare) a dev nástroje odstránené; farby amber #f2c14e;
nové logo „K“ (src/assets/svg/logo.svg, public/favicon.png, thumbnail-*.png); stránky Home, Games,
detail hry (/games/zasah, /games/sky-pilot-3d, /games/ticho), Devlog (2 články), About, Contact, Privacy, 404.
`npm run build` a `npm test` prechádzajú (Node 24 funguje).

## Ešte treba (rozhodnutie autora)
- Ticho: nahradiť zástupný obrázok (src/assets/images/games/ticho/capsule.jpg) skutočným screenshotom.
- Dátumy článkov v src/content/posts/ sú zatiaľ 2026-12-13 – upraviť podľa skutočnosti.
- Doména: astro.config.mjs `site` = https://kokoau-games.github.io (zmeniť pri vlastnej doméne).
- Nasadenie: GitHub Pages alebo Netlify (`npm run build` → `dist/`), pridať vlastný `origin`.
- Voliteľne: slovenská verzia (/sk/), ďalšie sociálne siete do src/data/social.json.
- Nič nie je commitnuté.

## Team sekcia (2026-12-15)
Kód je hotový a otestovaný (/team, šifrovaný roadmap, mind map, chat, pozvánky). Aby fungovala,
treba Supabase projekt – postup je v supabase/README.md. Kým nie sú v GitHube nastavené premenné
SUPABASE_URL a SUPABASE_ANON_KEY, odkaz „Team“ sa v menu nezobrazuje.
