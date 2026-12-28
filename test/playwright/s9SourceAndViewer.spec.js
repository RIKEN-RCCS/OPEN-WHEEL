/*global DataTransfer*/
import { test, expect, openProject } from "./fixtures.js";
import { dropComponent, openProperty, closeProperty, createFileWithContent, selectValue, expandPanel, addInOutFile, addListItem, connectFile, projectState, saveAndRun, fileArea } from "./workflowScreen.js";

//S9 (documentMD/design/testing.md): a file is uploaded to a source component when the run starts, a task makes an image
//from it, and the viewer screen shows the image. A project made again with the same name does not
//show the old result (#948). Also replaces source-viewer, tutorial-source and tutorial-demo (viewer)
//of the old Cypress E2E (removed).

//1x1 PNG
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test.skip("S9 source and viewer", async ({ page, wheel, context })=>{
  test.setTimeout(240000);
  const project = await wheel.createProject("S9");
  await openProject(page, project.path);

  //source with upload on demand
  await dropComponent(page, "source", { x: 450, y: 100 }, "source0");
  await openProperty(page, "source0");
  await expandPanel(page, "component_property-upload_setting-panel_title");
  await page.locator("[data-cy=\"component_property-upload_on_demand-switch\"] input").check();
  await closeProperty(page);

  //task which reads the uploaded file and makes an image
  await dropComponent(page, "task", { x: 450, y: 300 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", `#!/bin/bash\ncat UPLOAD_ONDEMAND > result.txt\necho ${png} | base64 -d > photo.png\n`);
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await addInOutFile(page, "input", "UPLOAD_ONDEMAND");
  await addInOutFile(page, "output", "photo.png");
  await closeProperty(page);

  //viewer
  await dropComponent(page, "viewer", { x: 450, y: 520 }, "viewer0");
  await openProperty(page, "viewer0");
  await expandPanel(page, "component_property-input_file_setting-panel_title");
  await addListItem(page, "component_property-input_files_viewer-list_form", "./");
  await closeProperty(page);

  await connectFile(page, "source0", 0, "task0", 0);
  await connectFile(page, "task0", 0, "viewer0", 0);
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(2);

  //1. the upload dialog is shown when the run starts, and a file is dropped on it
  await saveAndRun(page);
  const dialogPrefix = "versatile_dialog_upload_source_file_for_source0";
  await expect(page.locator(`[data-cy="${dialogPrefix}-title"]`)).toBeVisible({ timeout: 30000 });
  const dataTransfer = await page.evaluateHandle(()=>{
    const dt = new DataTransfer();
    dt.items.add(new File(["Hello from an uploaded source file"], "uploaded.txt", { type: "text/plain" }));
    return dt;
  });
  await page.locator("#droparea").dispatchEvent("drop", { dataTransfer });
  await expect(page.locator("#droparea")).toContainText("uploaded.txt", { timeout: 10000 });
  await page.locator(`[data-cy="${dialogPrefix}-ok-btn"]`).click();
  await expect(projectState(page)).toContainText("finished", { timeout: 120000 });

  //2. the viewer screen shows the image
  const viewerDialog = page.locator("[data-cy=\"workflow-viewer_screen-dialog\"]");
  await expect(viewerDialog).toContainText("open viewer screen");
  const popupPromise = context.waitForEvent("page");
  await page.locator("[data-cy=\"versatile_dialog_open_viewer_screen-ok-btn\"]").click();
  const viewer = await popupPromise;
  await viewer.waitForLoadState();
  const image = viewer.locator("img.thumbnail-img");
  await expect(image).toHaveCount(1, { timeout: 30000 });
  await expect(image).toHaveAttribute("src", /photo\.png/);
  await expect.poll(async ()=>{
    return image.evaluate((img)=>{
      return img.naturalWidth;
    });
  }).toBe(1);
  await viewer.close();
  //the open viewer screen button is enabled once the viewer has data
  await expect(page.locator("[data-cy=\"workflow-open_viewer_screen-btn\"]")).toBeEnabled();

  //the uploaded file is passed to the task
  await openProperty(page, "task0");
  const area = await fileArea(page);
  await area.getByText("result.txt", { exact: true }).click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await expect(page.locator("#editor .ace_line").first()).toHaveText("Hello from an uploaded source file");
  await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
  await closeProperty(page);

  //3. remove the project, make a project with the same name again, and open it: the old result
  //is not offered (#948)
  await page.locator("[href=\"./home\"]").first()
    .click();
  await wheel.call("removeProjects", [project.id]);
  await wheel.call("addProject", project.path.replace(/\.wheel$/, ""), "made again");
  const list = await wheel.call("getProjectList");
  const again = list.find((e)=>{
    return e.path === project.path;
  });
  expect(again).toBeTruthy();

  try {
    await openProject(page, project.path);
    await expect(page.locator("[data-cy=\"workflow-open_viewer_screen-btn\"]")).toBeDisabled();
    await expect(viewerDialog).toHaveCount(0);
  } finally {
    await wheel.call("removeProjects", [again.id]);
  }
});
