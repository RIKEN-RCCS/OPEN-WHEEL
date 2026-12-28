import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, setName, createFileWithContent, selectValue, addInOutFile, connect, connectFile, projectState, saveAndRun, cleanProject, fileArea } from "./workflowScreen.js";

//S1 (documentMD/design/testing.md): create a workflow of 2 tasks on the screen, run it on localhost, reload, and clean.
//Also replaces job-execute (localhost), file-area (reload), link-connect and all-components-graph
//(drag on the real screen) of the old Cypress E2E (removed).

test("S1 basic workflow: create, run, reload and clean", async ({ page, wheel })=>{
  test.setTimeout(180000);
  const project = await wheel.createProject("S1");
  await openProject(page, project.path);

  //2. place 2 tasks by drag and drop
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await dropComponent(page, "task", { x: 450, y: 450 }, "task1");

  //3. name, script file and its content
  await openProperty(page, "task0");
  await setName(page, "producer");
  //the new name is applied when the panel is closed. A file edited before that was lost (fixed on main)
  await closeProperty(page);
  await openProperty(page, "producer");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho hello from producer\necho data > result.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  //4. output file
  await addInOutFile(page, "output", "result.txt");
  await closeProperty(page);

  await openProperty(page, "task1");
  await setName(page, "consumer");
  //the new name is applied when the panel is closed. A file edited before that was lost (fixed on main)
  await closeProperty(page);
  await openProperty(page, "consumer");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\ncat result.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await addInOutFile(page, "input", "result.txt");
  await closeProperty(page);

  //4. file link and control link by dragging
  await connectFile(page, "producer", 0, "consumer", 0);
  await connect(page, "producer", "consumer");
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(2);

  //open the log screen before the run (it shows the logs received after it is opened)
  const logToggle = page.locator("footer [type=\"button\"]").first();
  await logToggle.click();
  await expect(page.locator("footer")).toContainText("Log screen initialized");

  //5, 6. save and run, wait for the end
  await saveAndRun(page);
  await expect(projectState(page)).toContainText(/running|finished/i, { timeout: 30000 });
  await expect(projectState(page)).toContainText("finished", { timeout: 120000 });

  //the file is delivered to the consumer
  await openProperty(page, "consumer");
  await expect((await fileArea(page)).getByText("result.txt", { exact: true })).toBeVisible();
  await closeProperty(page);

  //stdout of the script is shown in the log screen
  await expect(page.locator("footer")).toContainText("hello from producer", { timeout: 10000 });
  await logToggle.click();

  //7. reload: properties, graph and state are kept
  await page.reload();
  await expect(projectState(page)).toContainText("finished");
  await expect(component(page, "producer")).toHaveCount(1);
  await expect(component(page, "consumer")).toHaveCount(1);
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(2);
  await openProperty(page, "producer");
  await expect(page.locator("[data-cy=\"component_property-script-autocomplete\"] input").first()).toHaveValue("run.sh");
  await closeProperty(page);

  //8. clean: state goes back to not-started and the files made by the run are removed
  await cleanProject(page);
  await expect(projectState(page)).toContainText("not-started", { timeout: 30000 });
  await openProperty(page, "consumer");
  const area = await fileArea(page);
  await expect(area.getByText("run.sh", { exact: true })).toBeVisible();
  await expect(area.getByText("result.txt", { exact: true })).toHaveCount(0);
  await closeProperty(page);
});
