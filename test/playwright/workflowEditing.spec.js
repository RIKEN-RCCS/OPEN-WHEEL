import { test, expect, openProject } from "./fixtures.js";

//representative E2E for the migration base: real drag and drop from the library onto the graph,
//and an edit in the property panel, checked against the data on the server.

test.describe("workflow editing", ()=>{
  test("a task dropped from the library appears on the graph and on the server", async ({ page, wheel })=>{
    const project = await wheel.createProject();
    await openProject(page, project.path);

    await page.locator("#task [data-cy=\"component_library-component-avatar\"]").dragTo(page.locator("svg#component-graph-svg"), { targetPosition: { x: 300, y: 200 } });

    await expect(page.locator("[data-cy=\"component-component_group-g\"]")).toHaveCount(1);
    await expect.poll(async ()=>{
      const wf = await wheel.getWorkflow(project);
      return wf.descendants.map((e)=>{
        return e.type;
      });
    }).toEqual(["task"]);
  });

  test("a name changed in the property panel is saved on the server", async ({ page, wheel })=>{
    const project = await wheel.createProject();
    await openProject(page, project.path);
    await page.locator("#task [data-cy=\"component_library-component-avatar\"]").dragTo(page.locator("svg#component-graph-svg"), { targetPosition: { x: 300, y: 200 } });
    const component = page.locator("[data-cy=\"component-component_group-g\"]");
    await expect(component).toHaveCount(1);

    await component.click();
    const name = page.locator("[data-cy=\"component_property-name-text_field\"] input");
    await name.fill("renamedTask");
    await page.locator("[data-cy=\"component_property-close-btn\"]").click();

    await expect(component).toContainText("renamedTask");
    await expect.poll(async ()=>{
      const wf = await wheel.getWorkflow(project);
      return wf.descendants.map((e)=>{
        return e.name;
      });
    }).toEqual(["renamedTask"]);
  });
});
