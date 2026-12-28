import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, setName, createFileWithContent, replaceEditorContent, selectValue, connect, projectState, saveAndRun, cleanProject, fileArea } from "./workflowScreen.js";

//E2 (documentMD/design/testing.md): a task fails during the run, the user sees it, fixes the script, cleans and runs again.
//Then a long task is stopped during the run.

test("E2 failure during the run and recovery", async ({ page, wheel })=>{
  test.setTimeout(240000);
  const project = await wheel.createProject("E2");
  await openProject(page, project.path);

  //1. a task which exits with 1, and the task after it
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await dropComponent(page, "task", { x: 450, y: 450 }, "task1");
  await openProperty(page, "task0");
  await setName(page, "failing");
  //the new name is applied when the panel is closed. A file edited before that was lost (fixed on main)
  await closeProperty(page);
  await openProperty(page, "failing");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho something wrong >&2\nexit 1\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await openProperty(page, "task1");
  await setName(page, "next");
  //the new name is applied when the panel is closed. A file edited before that was lost (fixed on main)
  await closeProperty(page);
  await openProperty(page, "next");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho next > next.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await connect(page, "failing", "next");
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(1);

  const logToggle = page.locator("footer [type=\"button\"]").first();
  await logToggle.click();
  await expect(page.locator("footer")).toContainText("Log screen initialized");
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("failed", { timeout: 120000 });

  //the failed task is failed, the next one did not run
  const wf = await wheel.getWorkflow(project);
  const states = Object.fromEntries(wf.descendants.map((e)=>{
    return [e.name, e.state];
  }));
  expect(states).toEqual({ failing: "failed", next: "not-started" });

  //2. stderr is shown in the log screen
  await expect(page.locator("footer")).toContainText("something wrong", { timeout: 10000 });
  await logToggle.click();

  //3. fix the script, clean and run again
  await cleanProject(page);
  await expect(projectState(page)).toContainText("not-started", { timeout: 30000 });
  await openProperty(page, "failing");
  const area = await fileArea(page);
  await area.getByText("run.sh", { exact: true }).click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await replaceEditorContent(page, "run.sh", "#!/bin/bash\necho fixed\n");
  await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
  await page.getByRole("button", { name: /Keep changes/i }).click();
  await closeProperty(page);
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 120000 });
  await openProperty(page, "next");
  await expect((await fileArea(page)).getByText("next.txt", { exact: true })).toBeVisible();
  await closeProperty(page);
});

test("E2 stop a running project", async ({ page, wheel })=>{
  test.setTimeout(180000);
  const project = await wheel.createProject("E2stop");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\nsleep 60\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);

  await saveAndRun(page);
  await expect(projectState(page)).toContainText("running", { timeout: 60000 });
  await expect(component(page, "task0")).toHaveCount(1);
  //4. stop
  await page.locator("button:has(.mdi-stop)").click();
  await page.locator("[data-cy=\"versatile_dialog_stopProject-ok-btn\"]").click();
  await expect(projectState(page)).toContainText("stopped", { timeout: 60000 });
});
