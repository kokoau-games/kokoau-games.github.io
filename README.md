# KOKOAU website

The website of KOKOAU, a one-person indie game studio from Slovakia: games, devlog, about and contact.
Built with [Astro](https://astro.build/). Based on the [Adelheid Software website](https://github.com/adelheidsoftware/adelheid-website) (MIT, see `LICENSE`).

## Run locally

```
npm install
npm run dev      # http://localhost:4321
npm run build    # static site in dist/
```

## Where things are

- `src/data/games.json`: name, status, platforms, itch.io links for every game
- `src/data/gameDetails.ts`: images, description and features for every game page
- `src/assets/images/games/<game>/`: game images (copies; the game projects are not touched)
- `src/content/posts/`: devlog posts in Markdown
- `src/data/company.json`, `social.json`, `site.json`: studio info and links
- `src/lib/ui/tokens/_reference.scss`: brand colors (amber `#f2c14e`)
