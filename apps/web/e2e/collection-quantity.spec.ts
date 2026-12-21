import { expect, finishCollectionEdits, test, type Page } from "./fixtures";

async function editCopies(page: Page) {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("2 Sol Ring\n1 Arcane Signet");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("region", { name: "Saved collection" }).getByRole("link", { name: "Browse your collection" }).click();
  await page.getByRole("button", { name: "Edit collection" }).click({ timeout: 30_000 });
  return page.getByRole("list", { name: "Artifacts" }).getByRole("textbox", { name: /copies of Sol Ring/ });
}

test("typing a count supports cancel, validation, and undoing only the removal", async ({ page }) => {
  const count = await editCopies(page);
  await count.fill("14");
  await count.press("Escape");
  await expect(count).toHaveValue("2");
  // A blank box mid-retyping is not finished yet, not wrong: no error until Enter asks for the number.
  await count.fill("");
  await expect(count).not.toHaveAttribute("aria-invalid", "true");
  await expect(count).not.toHaveAccessibleDescription(/whole number/);
  await count.press("Escape");
  await expect(count).toHaveValue("2");
  for (const bad of ["", "-1", "1.5", "1e3", "100001"]) {
    await count.fill(bad);
    await count.press("Enter");
    await expect(count).toHaveAttribute("aria-invalid", "true");
    await expect(count).toHaveAccessibleDescription(/whole number from 0 to 100,000/);
    await count.press("Tab");
    await expect(count).toHaveValue("2");
  }

  await count.fill("12");
  await count.press("Enter");
  await expect(count).toHaveAccessibleName("12 copies of Sol Ring");
  await count.fill("0");
  await count.press("Enter");
  await expect(page.getByRole("button", { name: "Add Sol Ring back" })).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(count).toHaveValue("12");
  await finishCollectionEdits(page);
  await page.reload();
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("×12")).toBeVisible({ timeout: 30_000 });
});

test("an owned search result edits the same total and fits at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const count = await editCopies(page);
  await page.getByRole("searchbox", { name: "Card to add" }).fill("Sol Ring");
  const results = page.getByRole("list", { name: "Cards to add" });
  const result = results.getByRole("textbox", { name: /copies of Sol Ring/ });
  await result.fill("100000");
  await result.press("Tab");
  await expect(count).toHaveValue("100000");
  await expect(results.getByRole("button", { name: "One more Sol Ring" })).toBeDisabled();
  for (const input of [count, result]) {
    const fits = await input.evaluate((field) => {
      const item = field.closest("li")!;
      const bounds = item.getBoundingClientRect();
      return (
        field.scrollWidth <= field.clientWidth &&
        Array.from(item.querySelectorAll("button, input")).every((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left >= bounds.left && rect.right <= bounds.right;
        })
      );
    });
    expect(fits).toBe(true);
  }
  await results.getByRole("button", { name: "One fewer Sol Ring" }).click();
  await expect(count).toHaveValue("99999");
});
