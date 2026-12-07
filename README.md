# RoadLift — Towing Cost Estimator

A website that:
1. **Calculates** a towing price range (hook-up fee + price per km + extras + tax).
2. **Shows the route** from pick-up (A) to drop-off (B) on a map, with the real driving distance.
3. **Finds nearby help**: tow companies, repair garages and gas stations.

Everything uses **free** services (OpenStreetMap). No API keys and no credit card needed.

---

## How to run it (step by step)

You need Python (you already have it).

1. Unzip the folder.
2. Open the folder in VS Code.
3. Open the terminal in VS Code (**Terminal → New Terminal**).
4. Type this and press Enter:
   ```
   python -m http.server 8000
   ```
5. Open your browser and go to: **http://localhost:8000**

Done! 🎉

> Why not just double-click `index.html`? Because the browser blocks some
> features (modules, location) on files opened directly. A small local
> server fixes that.

---

## What each file does

| File | What it does |
|------|--------------|
| `index.html` | The page: header, form, result box, map, tips, footer |
| `css/styles.css` | All the colours, fonts and layout (also phone layout) |
| `js/pricing.js` | **Only the math.** Change prices here |
| `js/api.js` | Talks to the map services (address search, route, nearby places) |
| `js/app.js` | Connects everything: form → math → page, and the map |
| `vendor/leaflet/` | The map library (saved locally, so no outside script is loaded) |
| `_headers` | Security settings for when you put the site online |
| `tests/test_roadlift.py` | Playwright tests (Python) |

---

## How the price is calculated

```
Tow cost   = (base fee + km × price per km) × vehicle factor
Time extra = tow cost × % for night / weekend / holiday
Total      = tow cost + time extra + extra services + storage + tax
```

⚠️ The rates in `js/pricing.js` are **sample numbers** for learning.
Before going live, replace them with real rates from tow companies, or
your province's published maximum rates (Ontario: Ontario.ca/TowStorageRates).

---

## Security — what is built in

1. **Content Security Policy (CSP)**: the browser only runs our own scripts. This
   stops most hacking tricks (XSS).
2. **No `innerHTML` with outside data**: business names and addresses are shown
   with `textContent`, so harmful code shows as plain text and never runs.
3. **Safe links**: website links must start with `http`/`https`; phone links keep
   only digits. `rel="noopener noreferrer"` on outside links.
4. **Input checks**: distance 0–1000 km, storage 0–30 days, address max 200 characters.
   The math only accepts known options.
5. **Timeouts**: every request stops after 15 seconds, so the page never freezes.
6. **Rate limit**: address search waits 1 second between requests (the free service's rule).
7. **No cookies sent** to other sites (`credentials: 'omit'`).
8. **Privacy**: your location is NOT saved. Only your province and vehicle type are
   remembered, on your own browser.
9. **Map library saved locally**, so a hacked outside server can't change it.
10. **`_headers` file**: adds HTTPS-only, anti-clickjacking and other headers when hosted.

---

## Run the tests

```
pip install pytest pytest-playwright
playwright install chromium
python -m http.server 8000        (terminal 1)
pytest tests -v                   (terminal 2)
```

---

## Put it online (free)

- **Netlify** or **Cloudflare Pages**: drag-and-drop the folder. The `_headers` file
  is used automatically.
- **GitHub Pages** also works (but it ignores `_headers`; the CSP in `index.html`
  still protects you).

---

## Ideas for version 2

- ASP.NET Web API back end to save real tow companies and their rates.
- Tow companies log in and set their own prices.
- Book a tow and track the truck live.
- French language (for Quebec).

---

## Free services used (please respect their rules)

- Map tiles and data: © OpenStreetMap contributors
- Address search: Nominatim (max 1 request per second)
- Route: OSRM demo server (for testing; for a busy real site, use a paid plan or your own server)
- Nearby places: Overpass API (tries several free servers in turn, because they are often busy)
- Tow companies by name: Nominatim, plus a "Search on Google Maps" link for more listings
