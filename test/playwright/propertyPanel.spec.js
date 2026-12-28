import { test, expect, openProject } from "./fixtures.js";

//property panel behaviour that needs a real browser (old Cypress E2E: the one prop-display case that T2 cannot check)

test.describe("property panel", ()=>{
  test("the add field of input files gets the focus when the input/output files panel is opened", async ({ page, wheel })=>{
    const project = await wheel.createProject();
    await openProject(page, project.path);
    await page.locator("#task [data-cy=\"component_library-component-avatar\"]").dragTo(page.locator("svg#component-graph-svg"), { targetPosition: { x: 300, y: 200 } });
    await page.locator("[data-cy=\"component-component_group-g\"]").click();

    await page.locator("[data-cy=\"component_property-in_out_files-panel_title\"]").click();

    await expect(page.locator("[data-cy=\"component_property-input_files-list_form\"] [data-cy=\"list_form-add-text_field\"] input")).toBeFocused();
  });
});
