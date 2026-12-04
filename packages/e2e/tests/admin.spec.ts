import { expect, test } from "@playwright/test";
import { personas } from "../src/config";
import { signIn, visibleNavLink } from "../src/project";

test.describe("demo-samoa project admin @admin", () => {
  test("an admin can open the seeded data, geography, sketch class, and report", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, request, personas.admin);
    await page.goto("/demo-samoa");
    await page.getByRole("button", { name: "Project Admin Dashboard" }).click();
    await expect(page).toHaveURL(/\/demo-samoa\/admin/);

    await visibleNavLink(page, "Data Layers").click();
    await expect(page).toHaveURL(/\/demo-samoa\/admin\/data/);
    await page.getByText("Overlay Layers", { exact: true }).click();
    const folder = page.getByRole("treeitem", { name: "Geography layers" });
    await expect(folder).toBeVisible();
    await folder.getByRole("button", { name: "Expand" }).click();
    await expect(
      page.getByRole("treeitem", { name: "Exclusive Economic Zone" })
    ).toBeVisible();
    await expect(page.getByRole("treeitem", { name: "Land" })).toBeVisible();
    await expect(
      page.getByRole("treeitem", { name: "Territorial Seas" })
    ).toBeVisible();

    await visibleNavLink(page, "Geography").click();
    await expect(page).toHaveURL(/\/demo-samoa\/admin\/geography/);
    await expect(
      page.getByText("Exclusive Economic Zone").first()
    ).toBeVisible();
    await expect(page.getByText("Territorial Seas").first()).toBeVisible();
    await expect(page.getByText("Offshore").first()).toBeVisible();

    await visibleNavLink(page, "Sketch Classes").click();
    await expect(page).toHaveURL(/\/demo-samoa\/admin\/sketching/);
    await expect(visibleNavLink(page, "Marine Protected Area")).toBeVisible();

    await visibleNavLink(page, "Reports").click();
    await expect(page).toHaveURL(/\/demo-samoa\/admin\/reports/);
    await expect(visibleNavLink(page, "Default report")).toBeVisible();
  });

  test("a normal admin can choose a data-library polygon for a custom geography", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, request, personas.admin);
    await page.goto("/demo-samoa/admin/geography");
    await page.getByRole("button", { name: "Create a New Geography" }).click();
    await page.getByRole("button", { name: /Use a Custom Layer/ }).click();
    await expect(
      page.getByRole("heading", { name: "Choose a Polygon Layer" })
    ).toBeVisible();
    await expect(page.getByText("No valid polygon layers found")).toHaveCount(
      0
    );
    await expect(page.getByText("more than one row returned")).toHaveCount(0);
    await page.locator(".react-select").click();
    await expect(
      page.getByText("Exclusive Economic Zone (MultiPolygon)", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Territorial Seas (MultiPolygon)", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Land (MultiPolygon)", { exact: true })
    ).toBeVisible();
  });

  test("an admin opens admin urls directly, including a draft layer link", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, request, personas.admin);
    for (const path of [
      "/demo-samoa/admin",
      "/demo-samoa/admin/users",
      "/demo-samoa/admin/surveys",
      "/demo-samoa/admin/forums",
      "/demo-samoa/survey-editor/1",
      "/demo-samoa/edit-basemap/1",
    ]) {
      await test.step(path, async () => {
        await page.goto(path);
        await expect(page).toHaveURL(path);
        await expect(page.getByRole("heading", { name: "Admins Only" })).toHaveCount(0);
        await expect(page.getByRole("heading", { name: "Private Project" })).toHaveCount(0);
      });
    }

    await page.goto(
      "/demo-samoa/admin/data?layerLink=a08be40c-ee04-45c8-9288-8c7e3a55a7e3"
    );
    await expect(page).toHaveURL(/layerLink=a08be40c-ee04-45c8-9288-8c7e3a55a7e3/);
    await expect(visibleNavLink(page, "Data Layers")).toBeVisible();
    await expect(page.getByText("This link is no longer available.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Admins Only" })).toHaveCount(0);
  });

  test("an admin opens the layer inventory export modal and downloads the csv", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, request, personas.admin);
    await page.goto("/demo-samoa/admin/data");
    await page.getByText("Overlay Layers", { exact: true }).click();
    await expect(page.getByRole("treeitem", { name: "Geography layers" })).toBeVisible();

    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page
      .getByRole("menuitem", { name: "Export layer inventory CSV..." })
      .click();

    const dialog = page.getByRole("dialog", {
      name: "Export layer inventory CSV",
    });
    const heading = dialog.getByRole("heading", {
      name: "Export layer inventory CSV",
    });
    await expect(heading).toBeVisible();
    await expect(
      dialog.getByText(/The layer inventory contains information about all layers/)
    ).toBeVisible();
    await expect(dialog.getByText("?api_key=abc123")).toBeVisible();
    await expect(
      dialog.getByRole("link", { name: "project settings screen" })
    ).toHaveAttribute("href", "/demo-samoa/admin#api-keys");

    const downloadPromise = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("demo-samoa-layers.csv");

    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(heading).toHaveCount(0);
  });
});
