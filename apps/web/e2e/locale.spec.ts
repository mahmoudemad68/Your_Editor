import { expect, test, type Page } from "@playwright/test";
import { editorArabicCopy, type EditorCopyKey } from "../src/presentation/editor/copy";

const demoOrigin = process.env.EDITAGENT_LOCALE_DEMO_URL ?? "http://127.0.0.1:3034";
const sample = "/demo/projects/demo_project_mixed_language";
const editor = `${sample}/editor`;

async function setLocale(page: Page, locale: "en" | "ar") {
  await page.context().addCookies([{ name: "editagent_locale", value: locale, url: demoOrigin }]);
}

for (const width of [1440, 390]) {
  test(`Arabic time moves right and transport order stays LTR at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await setLocale(page, "ar");
    await page.goto(demoOrigin + editor);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const ruler = page.getByRole("slider", { name: editorArabicCopy["Timeline scrubber"] });
    await expect(ruler).toBeEnabled();
    await expect(ruler).toHaveCSS("direction", "ltr");

    const marks = await ruler
      .locator("..")
      .locator("span.timecode")
      .evaluateAll((labels) =>
        labels.map((label) => ({
          text: label.textContent,
          x: label.getBoundingClientRect().x,
        })),
      );
    expect(marks.length).toBeGreaterThan(1);
    for (let i = 1; i < marks.length; i++) {
      expect(marks[i]!.text! > marks[i - 1]!.text!).toBe(true);
      expect(marks[i]!.x).toBeGreaterThan(marks[i - 1]!.x);
    }

    const frame = () => ruler.evaluate((control: HTMLInputElement) => Number(control.value));
    await ruler.press("Home");
    const start = await frame();
    await ruler.press("ArrowRight");
    expect(await frame()).toBe(start + 1);
    const box = (await ruler.boundingBox())!;
    await ruler.click({ position: { x: box.width * 0.2, y: box.height / 2 } });
    const left = await frame();
    await ruler.click({ position: { x: box.width * 0.6, y: box.height / 2 } });
    expect(await frame()).toBeGreaterThan(left);

    const previous = (await page
      .getByRole("button", { name: editorArabicCopy["Previous frame"] })
      .boundingBox())!;
    const play = (await page
      .getByRole("button", { name: editorArabicCopy["Play"], exact: true })
      .boundingBox())!;
    const next = (await page
      .getByRole("button", { name: editorArabicCopy["Next frame"] })
      .boundingBox())!;
    expect(previous.x).toBeLessThan(play.x);
    expect(play.x).toBeLessThan(next.x);
  });

  for (const locale of ["en", "ar"] as const) {
    test(`a blocked switch preserves the ${locale} editor draft at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const name = (key: EditorCopyKey) => (locale === "ar" ? editorArabicCopy[key] : key);
      await setLocale(page, locale);
      await page.goto(demoOrigin + editor);
      await expect(page.getByRole("slider", { name: name("Timeline scrubber") })).toBeEnabled();
      await page
        .getByRole(width === 390 ? "tab" : "button", { name: name("Captions"), exact: true })
        .first()
        .click();
      await page.getByRole("button", { name: name("Correct selected cue · Demo") }).click();
      const draft = page.getByRole("textbox", { name: name("Sample caption text") });
      await draft.fill("Draft العربية with selection");
      await draft.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 13));
      const toggle = page.getByRole("button", {
        name: locale === "ar" ? /change interface language/ : /تغيير لغة الواجهة/,
      });
      await toggle.click();
      const keep = page.getByRole("button", {
        name: locale === "ar" ? "متابعة التحرير" : "Keep editing",
      });
      await expect(keep).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue("Draft العربية with selection");
      expect(
        await draft.evaluate((element: HTMLTextAreaElement) => [
          element.selectionStart,
          element.selectionEnd,
        ]),
      ).toEqual([6, 13]);
      await keep.click();
      await expect(toggle).toBeVisible();
      await expect(draft).toBeFocused();
    });
  }
}

test("a client-side 404 keeps the localized document and URLs stay unprefixed", async ({
  page,
}) => {
  await setLocale(page, "ar");
  await page.goto(demoOrigin + sample + "/runs");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  const links = await page
    .locator("a[href]")
    .evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")));
  for (const href of links) expect(href).not.toMatch(/^\/(?:ar|en)(?:\/|$)/);

  const missing = sample + "/runs/bogus";
  await page.evaluate((href) => {
    const app = window as typeof window & { next: { router: { push(path: string): void } } };
    const marker = document.createElement("meta");
    marker.name = "locale-navigation-check";
    document.head.append(marker);
    app.next.router.push(href);
  }, missing);
  await expect(page).toHaveURL(demoOrigin + missing);
  await expect(page.getByRole("heading", { name: "الصفحة غير متاحة" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator('meta[name="locale-navigation-check"]')).toBeAttached();
});
