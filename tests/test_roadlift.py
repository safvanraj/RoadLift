# Playwright tests for RoadLift (Python + pytest).
# How to run (simple steps):
#   1. pip install pytest pytest-playwright
#   2. playwright install chromium
#   3. In the project folder, start a server:  python -m http.server 8000
#   4. In a second terminal:  pytest tests -v
import re
from playwright.sync_api import Page, expect

URL = "http://localhost:8000/"


def test_page_loads_with_a_price(page: Page):
    page.goto(URL)
    expect(page).to_have_title(re.compile("RoadLift"))
    expect(page.locator("#price")).to_contain_text("$")


def test_price_goes_up_when_distance_goes_up(page: Page):
    page.goto(URL)
    page.fill("#distance", "10")
    low_10 = page.locator("#price").inner_text()
    page.fill("#distance", "80")
    low_80 = page.locator("#price").inner_text()
    assert low_10 != low_80


def test_winching_adds_a_line(page: Page):
    page.goto(URL)
    page.get_by_label(re.compile("Winching")).check()
    expect(page.locator("#lines")).to_contain_text("Winching")


def test_bad_distance_is_flagged(page: Page):
    page.goto(URL)
    page.fill("#distance", "5000")
    expect(page.locator("#distance")).to_have_attribute("aria-invalid", "true")


def test_clear_button_resets_storage(page: Page):
    page.goto(URL)
    page.fill("#storage", "3")
    expect(page.locator("#lines")).to_contain_text("Storage")
    page.click("#reset")
    expect(page.locator("#storage")).to_have_value("0")


def test_find_tow_companies_button(page: Page):
    # Fake answers from the map services, so this test does not depend on
    # the free servers being up. The first Overpass server fails on purpose
    # to check that the app moves on to the next one.
    page.route("https://maps.mail.ru/**", lambda r: r.fulfill(status=504, body="busy"))
    page.route("https://overpass-api.de/**", lambda r: r.fulfill(
        json={"elements": [
            {"type": "node", "lat": 43.66, "lon": -79.39, "tags": {"name": "Ace Auto Repair", "shop": "car_repair"}},
            {"type": "node", "lat": 43.65, "lon": -79.38, "tags": {"name": "Town Centre Gas", "amenity": "fuel"}},
        ]}))
    page.route("https://nominatim.openstreetmap.org/**", lambda r: r.fulfill(
        json=[{"name": "Fast Lane Towing", "lat": "43.655", "lon": "-79.385",
               "extratags": {"phone": "+1 416 555 0100"}, "address": {"road": "King St"}}]))
    page.goto(URL)
    page.click("#find-tow")
    expect(page.locator("#plist")).to_contain_text("Fast Lane Towing", timeout=20000)
    expect(page.locator("#plist")).not_to_contain_text("Town Centre Gas")  # "Town" is not "tow"
    expect(page.locator("#plist a[href^='tel:']")).to_have_count(1)
    page.click("[data-filter=all]")
    expect(page.locator("#plist li")).to_have_count(3)
