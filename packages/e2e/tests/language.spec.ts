import { expect, test } from "@playwright/test";
import { personas } from "../src/config";
import { signIn, visibleButton } from "../src/project";

const samoanForums = "Fa'atalanoaga Lautele";

test.describe("demo-samoa language @enduser @language", () => {
  test("an anonymous visitor can switch the project between English and Samoan", async ({
    page,
  }) => {
    await page.goto("/demo-samoa/app");
    await expect(visibleButton(page, "Discussion Forums")).toBeVisible();

    await visibleButton(page, "English").click();
    const dialog = page.getByRole("dialog", { name: "Select a language" });
    await expect(dialog.getByRole("button", { name: /English/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Samoan/ })).toBeVisible();
    await dialog.getByRole("button", { name: /Samoan/ }).click();

    await expect(visibleButton(page, samoanForums)).toBeVisible();

    await visibleButton(page, "Samoan").click();
    await page.getByRole("dialog").getByRole("button", { name: /English/ }).click();
    await expect(visibleButton(page, "Discussion Forums")).toBeVisible();
  });
});

test.describe("demo-samoa supported languages settings @admin @language", () => {
  test("an admin can search, add, persist, and remove supported languages via the combobox", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, request, personas.admin);
    await page.goto("/demo-samoa/admin");

    const input = page.getByRole("textbox", { name: "Enabled languages" });
    await expect(input).toBeVisible();

    // English is always pinned as a non-removable default chip
    const englishChip = page.getByTestId("language-chip-EN");
    await expect(englishChip).toBeVisible();
    await expect(englishChip.getByRole("button")).toHaveCount(0);
    await expect(page.getByTestId("language-chip-sm")).toBeVisible();

    // Add Spanish via diacritic-insensitive native name search + Enter
    await input.click();
    await input.fill("espanol");
    await expect(page.getByTestId("language-option-es")).toBeVisible();
    await input.press("Enter");
    await expect(page.getByTestId("language-chip-es")).toBeVisible();

    // Add Arabic (RTL) via ISO code search + Enter
    await input.fill("ar");
    const arabicOption = page.getByTestId("language-option-ar");
    await expect(arabicOption).toBeVisible();
    await expect(arabicOption).toContainText("RTL");
    await input.press("Enter");
    const arabicChip = page.getByTestId("language-chip-ar");
    await expect(arabicChip).toBeVisible();
    await expect(arabicChip).toContainText("RTL");

    // Reload to verify persistence in the database
    await page.reload();
    await expect(page.getByTestId("language-chip-es")).toBeVisible();
    await expect(page.getByTestId("language-chip-ar")).toBeVisible();

    // Verify end-user sidebar language selector reflects the newly enabled languages
    await page.goto("/demo-samoa/app");
    await visibleButton(page, "English").click();
    const dialog = page.getByRole("dialog", { name: "Select a language" });
    await expect(dialog.getByRole("button", { name: /Español/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /AR/ })).toBeVisible();

    // Return to admin settings and remove both added languages cleanly
    await page.goto("/demo-samoa/admin");
    const adminInput = page.getByRole("textbox", { name: "Enabled languages" });
    await adminInput.click();
    await adminInput.fill("spanish");
    await page
      .getByTestId("language-already-enabled-es")
      .getByRole("button", { name: "Remove" })
      .click();
    await expect(page.getByTestId("language-chip-es")).toHaveCount(0);

    // Backspace on empty input removes the remaining added chip (Arabic)
    await adminInput.press("Backspace");
    await expect(page.getByTestId("language-chip-ar")).toHaveCount(0);
    await expect(page.getByTestId("language-chip-EN")).toBeVisible();
    await expect(page.getByTestId("language-chip-sm")).toBeVisible();
  });
});
