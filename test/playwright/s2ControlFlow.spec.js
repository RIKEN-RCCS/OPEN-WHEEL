import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, setName, createFileWithContent, selectValue, expandPanel, addListItem, connect, projectState, saveAndRun, fileArea } from "./workflowScreen.js";

//S2 (documentMD/design/testing.md): a workflow with if, for (with a nested workflow), foreach, while and parameterStudy is
//created on the screen and run. Also replaces breadcrumb of the old Cypress E2E (removed).

/**
 * create a task with a script in the current level
 * @param {object} page - Playwright page
 * @param {{x: number, y: number}} position - position on the graph
 * @param {string} defaultName - name given by the server
 * @param {string} name - name of the task
 * @param {string} script - content of run.sh
 */
async function createTask(page, position, defaultName, name, script) {
  await dropComponent(page, "task", position, defaultName);
  await openProperty(page, defaultName);
  await setName(page, name);
  //the new name is applied when the panel is closed. A file edited before that was lost (fixed on main)
  await closeProperty(page);
  await openProperty(page, name);
  await createFileWithContent(page, "run.sh", script);
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
}

/**
 * breadcrumb items
 * @param {object} page - Playwright page
 * @returns {object} - locator
 */
function breadcrumb(page) {
  return page.locator("header .v-breadcrumbs-item, .v-toolbar .v-breadcrumbs-item");
}

/**
 * images in the header of a component (type icon, and the state icon once it has started)
 * @param {object} page - Playwright page
 * @param {string} name - component name
 * @returns {object} - locator
 */
function headerImages(page, name) {
  return component(page, name).locator("g:has(> [data-cy=\"component_header-rect_rect\"])")
    .first()
    .locator("image");
}

/**
 * go into a component by double click
 * @param {object} page - Playwright page
 * @param {string} name - component name
 */
async function enter(page, name) {
  //during the run the graph is drawn again on each state change, so a double click can land on
  //another component; go back and try again in that case
  const depth = await breadcrumb(page).count();
  await expect(async ()=>{
    if (await breadcrumb(page).count() > depth) {
      await breadcrumb(page).nth(depth - 1)
        .locator("button")
        .click();
    }
    await expect(breadcrumb(page)).toHaveCount(depth);
    await component(page, name).locator("[data-cy=\"text-title\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) })
      .dblclick();
    await expect(breadcrumb(page)).toHaveCount(depth + 1, { timeout: 2000 });
    await expect(breadcrumb(page).last()).toContainText(name, { timeout: 1000 });
  }).toPass({ timeout: 20000 });
}

/**
 * go back to the root by the breadcrumb
 * @param {object} page - Playwright page
 */
async function backToRoot(page) {
  await breadcrumb(page).first()
    .locator("button")
    .click();
  await expect(breadcrumb(page)).toHaveCount(1);
}

test("S2 control flow and hierarchy", async ({ page, wheel })=>{
  test.setTimeout(300000);
  const project = await wheel.createProject("S2");
  await openProject(page, project.path);

  //if: condition script exits 0, so only the if side runs
  await dropComponent(page, "if", { x: 400, y: 60 }, "if0");
  await openProperty(page, "if0");
  await createFileWithContent(page, "check.sh", "#!/bin/bash\nexit 0\n");
  await expandPanel(page, "component_property-condition-setting_title");
  await selectValue(page, "component_property-condition_use_javascript-autocomplete", "check.sh");
  await closeProperty(page);
  await createTask(page, { x: 400, y: 240 }, "task0", "yes", "#!/bin/bash\necho yes > yes.txt\n");
  await createTask(page, { x: 700, y: 240 }, "task0", "no", "#!/bin/bash\necho no > no.txt\n");
  await connect(page, "if0", "yes");
  await connect(page, "if0", "no", { isElse: true });

  //for (1 to 3) with a workflow in it, and a task in the workflow
  await dropComponent(page, "for", { x: 400, y: 420 }, "for0");
  await openProperty(page, "for0");
  await expandPanel(page, "component_property-loop_set_for-panel_title");
  await page.locator("[data-cy=\"component_property-start_for-text_field\"] input").fill("1");
  await page.locator("[data-cy=\"component_property-end_for-text_field\"] input").fill("3");
  await page.locator("[data-cy=\"component_property-step_for-text_field\"] input").fill("1");
  await closeProperty(page);
  await enter(page, "for0");
  await expect(breadcrumb(page)).toHaveCount(2);
  await dropComponent(page, "workflow", { x: 400, y: 120 }, "workflow0");
  await enter(page, "workflow0");
  await expect(breadcrumb(page)).toHaveCount(3);
  await createTask(page, { x: 400, y: 120 }, "task0", "inner", "#!/bin/bash\nsleep 2\necho ${WHEEL_CURRENT_INDEX} >> index.txt\n");
  //breadcrumb goes back to the root
  await backToRoot(page);
  await expect(component(page, "for0")).toHaveCount(1);

  //foreach over a and b
  await dropComponent(page, "foreach", { x: 740, y: 420 }, "foreach0");
  await openProperty(page, "foreach0");
  await expandPanel(page, "component_property-loop_set_foreach-panel_title");
  await addListItem(page, "component_property-index_foreach-list_form", "a");
  await addListItem(page, "component_property-index_foreach-list_form", "b");
  await closeProperty(page);
  await enter(page, "foreach0");
  await createTask(page, { x: 400, y: 120 }, "task0", "each", "#!/bin/bash\necho ${WHEEL_CURRENT_INDEX} >> index.txt\n");
  await backToRoot(page);

  //while the condition script succeeds (index 0 and 1)
  await dropComponent(page, "while", { x: 400, y: 600 }, "while0");
  await openProperty(page, "while0");
  await createFileWithContent(page, "cond.sh", "#!/bin/bash\ntest ${WHEEL_CURRENT_INDEX} -lt 2\n");
  await expandPanel(page, "component_property-condition-setting_title");
  await selectValue(page, "component_property-condition_use_javascript-autocomplete", "cond.sh");
  await closeProperty(page);
  await enter(page, "while0");
  await createTask(page, { x: 400, y: 120 }, "task0", "repeat", "#!/bin/bash\necho ${WHEEL_CURRENT_INDEX} >> index.txt\n");
  await backToRoot(page);

  //parameter study over x and y, gathering the results
  await dropComponent(page, "parameterStudy", { x: 740, y: 600 }, "PS0");
  await enter(page, "PS0");
  await createTask(page, { x: 400, y: 120 }, "task0", "calc", "#!/bin/bash\ncat ../param.txt > out.txt\n");
  await backToRoot(page);
  const ps = (await wheel.getWorkflow(project)).descendants.find((e)=>{
    return e.name === "PS0";
  });
  const calcID = (await wheel.getWorkflow(project, ps.ID)).descendants.find((e)=>{
    return e.name === "calc";
  }).ID;
  await openProperty(page, "PS0");
  await createFileWithContent(page, "param.txt", "{{ p }}\n");
  //the setting file is written in the text editor, as a user can do instead of the parameter editor
  await createFileWithContent(page, "ps.json", JSON.stringify({
    version: 2,
    targetFiles: [{ targetName: "param.txt" }],
    params: [{ keyword: "p", type: "list", list: ["x", "y"] }],
    scatter: [],
    gather: [{ srcName: "out.txt", srcNode: calcID, dstName: "results/{{ p }}.txt" }]
  }));
  await expandPanel(page, "component_property-ps-panel_title");
  await selectValue(page, "component_property-parameter_file-autocomplete", "ps.json");
  await closeProperty(page);

  //run, and look at the lower level during the run
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("running", { timeout: 30000 });
  await enter(page, "for0");
  await expect(component(page, "workflow0")).toHaveCount(1);
  await expect(projectState(page)).toContainText("finished", { timeout: 180000 });
  //the lower level which was shown during the run was not updated at the end (several clients showing different levels: the update did not reach some of them),
  //so the state is checked after showing the level again
  await backToRoot(page);
  await enter(page, "for0");
  await expect(headerImages(page, "workflow0")).toHaveCount(2);
  await backToRoot(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 180000 });

  //if: only the if side ran
  const root = await wheel.getWorkflow(project);
  const states = Object.fromEntries(root.descendants.map((e)=>{
    return [e.name, e.state];
  }));
  expect(states).toMatchObject({ if0: "finished", yes: "finished", no: "not-started", for0: "finished", foreach0: "finished", while0: "finished", PS0: "finished" });

  //the number of the runs
  const indexOf = async (path)=>{
    await openProperty(page, path[path.length - 1]);
    const area = await fileArea(page);
    await area.getByText("index.txt", { exact: true }).click();
    await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
    const lines = page.locator("#editor .ace_line");
    await expect(lines.first()).not.toHaveText("");
    const text = (await lines.allTextContents()).filter((e)=>{
      return e !== "";
    });
    await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
    await closeProperty(page);
    return text;
  };
  await enter(page, "for0");
  await enter(page, "workflow0");
  expect(await indexOf(["for0", "workflow0", "inner"])).toEqual(["1", "2", "3"]);
  await backToRoot(page);
  await enter(page, "foreach0");
  expect(await indexOf(["foreach0", "each"])).toEqual(["a", "b"]);
  await backToRoot(page);
  await enter(page, "while0");
  expect(await indexOf(["while0", "repeat"])).toEqual(["0", "1"]);
  await backToRoot(page);

  //parameter study: the state icons of PS0 and the task in it, and the gathered files
  await expect(headerImages(page, "PS0")).toHaveCount(2);
  await enter(page, "PS0");
  await expect(headerImages(page, "calc")).toHaveCount(2);
  await backToRoot(page);
  await openProperty(page, "PS0");
  const area = await fileArea(page);
  await area.getByText("results", { exact: true }).click();
  await expect(area.getByText("x.txt", { exact: true })).toBeVisible();
  await expect(area.getByText("y.txt", { exact: true })).toBeVisible();
  await closeProperty(page);
});
