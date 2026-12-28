import { randomUUID } from "node:crypto";
import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, expandPanel, selectValue, addInOutFile, addListItem } from "./workflowScreen.js";

//the fields of the property panel of each component type are edited on the screen and saved on
//the server. The old E2E (test/cypress/e2e/components/*.cy.js) edited them one by one.

/**
 * fill a text field or a text area of the opened property panel
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the field
 * @param {string} value - value
 */
async function fill(page, dataCy, value) {
  const field = page.locator(`[data-cy="${dataCy}"]`).locator("input, textarea:not([readonly])")
    .first();
  await field.scrollIntoViewIfNeeded();
  await field.fill(value);
  await field.press("Tab");
}

/**
 * turn a switch of the opened property panel
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the switch
 */
async function toggle(page, dataCy) {
  const input = page.locator(`[data-cy="${dataCy}"] input`);
  await input.scrollIntoViewIfNeeded();
  await input.click();
}

/**
 * rename an item of a list form with its inline editor
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the list form
 * @param {string} oldName - current name
 * @param {string} newName - new name
 */
async function renameItem(page, dataCy, oldName, newName) {
  const form = page.locator(`[data-cy="${dataCy}"]`);
  await form.locator("[data-cy=\"list_form_property-btn\"]", { hasText: oldName }).click();
  const input = page.locator("[data-cy=\"list_form_property-text_field\"] input");
  await input.fill(newName);
  await input.press("Enter");
  await expect(form.locator("[data-cy=\"list_form_property-btn\"]", { hasText: newName })).toBeVisible();
}

/**
 * remove an item of a list form
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the list form
 * @param {string} name - name of the item
 */
async function removeItem(page, dataCy, name) {
  const form = page.locator(`[data-cy="${dataCy}"]`);
  await form.locator("tbody tr", { hasText: name }).locator("[data-cy=\"action_row-delete-btn\"]")
    .click();
  await expect(form.locator("tbody tr", { hasText: name })).toHaveCount(0);
}

/**
 * the component on the server
 * @param {object} wheel - API fixture
 * @param {object} project - project
 * @param {string} name - component name
 * @returns {Promise<object>} - component
 */
async function onServer(wheel, project, name) {
  return (await wheel.getWorkflow(project)).descendants.find((e)=>{
    return e.name === name;
  });
}

//labels of the hosts made by the tests
const hostLabels = [];
test.afterEach(async ({ wheel })=>{
  const hosts = await wheel.call("getHostList");
  for (const host of hosts.filter((e)=>{
    return hostLabels.includes(e.name);
  })) {
    await wheel.call("removeHost", host.id);
  }
  hostLabels.splice(0);
});

test("task: fields of the basic, advanced, files and remote file panels", async ({ page, wheel })=>{
  test.setTimeout(120000);
  const label = `fieldsHost_${randomUUID().slice(0, 8)}`;
  hostLabels.push(label);
  await wheel.call("addHost", { name: label, host: "wheel_release_test_server", port: 22, user: "testuser", path: "/home/testuser", jobScheduler: "PBSPro", queue: ["workq"] });
  const project = await wheel.createProject("fields");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");

  await fill(page, "component_property-description-textarea", "description of task0");
  await selectValue(page, "component_property-host-select", label);
  await toggle(page, "component_property-job_scheduler-switch");
  await fill(page, "component_property-submit_option-text_field", "-l walltime=1:00");
  await fill(page, "component_property-source_script-text_field", "env.sh");

  await expandPanel(page, "component_property-advanced-panel_title");
  await fill(page, "component_property-checker-autocomplete", "check.sh");
  await fill(page, "component_property-number_or_retry-text_field", "2");
  await fill(page, "component_property-task_use_javascript-autocomplete", "retry.sh");
  await toggle(page, "component_property-task_use_javascript-switch");
  await fill(page, "component_property-task_use_javascript-textarea", "return false;");
  await toggle(page, "component_property-ignore_failure-switch");

  //input and output files are renamed and removed
  await addInOutFile(page, "input", "in0");
  await addInOutFile(page, "input", "in1");
  await renameItem(page, "component_property-input_files-list_form", "in0", "renamedIn");
  await removeItem(page, "component_property-input_files-list_form", "in1");
  await addInOutFile(page, "output", "out0");
  await addInOutFile(page, "output", "out1");
  await renameItem(page, "component_property-output_files-list_form", "out0", "renamedOut");
  await removeItem(page, "component_property-output_files-list_form", "out1");

  await expandPanel(page, "component_property-remote_file-panel_title");
  await addListItem(page, "component_property-include-list_form", "inc0");
  await renameItem(page, "component_property-include-list_form", "inc0", "renamedInc");
  await addListItem(page, "component_property-exclude-list_form", "exc0");
  await addListItem(page, "component_property-exclude-list_form", "exc1");
  await removeItem(page, "component_property-exclude-list_form", "exc1");
  await page.locator("[data-cy=\"component_property-keep-radio\"] input").click();
  await page.locator("[data-cy=\"component_property-remove-radio\"] input").click();
  await closeProperty(page);

  await expect.poll(async ()=>{
    const task0 = await onServer(wheel, project, "task0");
    return {
      description: task0.description,
      host: task0.host,
      useJobScheduler: task0.useJobScheduler,
      submitOption: task0.submitOption,
      sourceScript: task0.sourceScript,
      checker: task0.checker,
      retry: task0.retry,
      retryCondition: task0.retryCondition,
      ignoreFailure: task0.ignoreFailure,
      inputFiles: task0.inputFiles.map((e)=>{
        return e.name;
      }),
      outputFiles: task0.outputFiles.map((e)=>{
        return e.name;
      }),
      include: task0.include,
      exclude: task0.exclude,
      cleanupFlag: task0.cleanupFlag
    };
  }).toEqual({
    description: "description of task0",
    host: label,
    useJobScheduler: true,
    submitOption: "-l walltime=1:00",
    sourceScript: "env.sh",
    checker: "check.sh",
    retry: 2,
    retryCondition: "return false;",
    ignoreFailure: true,
    inputFiles: ["renamedIn"],
    outputFiles: ["renamedOut"],
    include: ["renamedInc"],
    exclude: ["exc0"],
    cleanupFlag: 0
  });

  //a condition which is not a file name is shown as javascript when the panel is opened again
  await openProperty(page, "task0");
  await expandPanel(page, "component_property-advanced-panel_title");
  await expect(page.locator("[data-cy=\"component_property-task_use_javascript-textarea\"] textarea").first()).toHaveValue("return false;");
  await closeProperty(page);
});

/**
 * open a new project and drop a component
 * @param {object} page - Playwright page
 * @param {object} wheel - API fixture
 * @param {string} type - component type
 * @param {string} name - name given by the server
 * @returns {Promise<object>} - project
 */
async function projectWith(page, wheel, type, name) {
  const project = await wheel.createProject("fields");
  await openProject(page, project.path);
  await dropComponent(page, type, { x: 450, y: 150 }, name);
  await openProperty(page, name);
  return project;
}

/**
 * values of the given properties of a component on the server
 * @param {object} wheel - API fixture
 * @param {object} project - project
 * @param {string} name - component name
 * @param {string[]} props - property names
 * @returns {Promise<object>} - values
 */
async function propsOnServer(wheel, project, name, props) {
  const c = await onServer(wheel, project, name);
  return Object.fromEntries(props.map((p)=>{
    return [p, c[p]];
  }));
}

test("for: step, keep and the list of files not copied", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "for", "for0");
  await expandPanel(page, "component_property-loop_set_for-panel_title");
  await fill(page, "component_property-start_for-text_field", "1");
  await fill(page, "component_property-end_for-text_field", "5");
  await fill(page, "component_property-step_for-text_field", "2");
  await fill(page, "component_property-keep_for-text_field", "3");
  await addListItem(page, "component_property-skip_copy_for-list_form", "skip0");
  await renameItem(page, "component_property-skip_copy_for-list_form", "skip0", "renamedSkip");
  await closeProperty(page);
  await expect.poll(async ()=>{
    const c = await propsOnServer(wheel, project, "for0", ["start", "end", "step", "keep", "skipCopy"]);
    return c;
  }).toEqual({ start: 1, end: 5, step: 2, keep: 3, skipCopy: ["renamedSkip"] });
});

test("foreach: the index list is edited", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "foreach", "foreach0");
  await expandPanel(page, "component_property-loop_set_foreach-panel_title");
  await addListItem(page, "component_property-index_foreach-list_form", "a");
  await addListItem(page, "component_property-index_foreach-list_form", "b");
  await addListItem(page, "component_property-index_foreach-list_form", "c");
  await renameItem(page, "component_property-index_foreach-list_form", "a", "x");
  await removeItem(page, "component_property-index_foreach-list_form", "b");
  //a name which is already in the list is not accepted
  await page.locator("[data-cy=\"component_property-index_foreach-list_form\"] [data-cy=\"list_form_property-btn\"]", { hasText: /^\s*x\s*$/ }).click();
  const input = page.locator("[data-cy=\"list_form_property-text_field\"] input");
  await input.fill("c");
  await input.press("Enter");
  await expect(page.locator("[data-cy=\"component_property-index_foreach-list_form\"] [data-cy=\"list_form_property-btn\"]")).toHaveText(["x", "c"]);
  await fill(page, "component_property-keep_foreach-text_field", "1");
  await closeProperty(page);
  await expect.poll(async ()=>{
    return propsOnServer(wheel, project, "foreach0", ["indexList", "keep"]);
  }).toEqual({ indexList: ["x", "c"], keep: 1 });
});

for (const type of ["while", "if"]) {
  test(`${type}: the condition is given by a file name or by javascript`, async ({ page, wheel })=>{
    const project = await projectWith(page, wheel, type, `${type}0`);
    await expandPanel(page, "component_property-condition-setting_title");
    await fill(page, "component_property-condition_use_javascript-autocomplete", "cond.sh");
    await toggle(page, "component_property-condition_use_javascript-switch");
    await fill(page, "component_property-condition_use_javascript-textarea", "return true;");
    if (type === "while") {
      await fill(page, "component_property-keep_while-text_field", "2");
    }
    await closeProperty(page);
    await expect.poll(async ()=>{
      return (await propsOnServer(wheel, project, `${type}0`, ["condition"])).condition;
    }).toBe("return true;");
  });
}

test("source: the name of the source file", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "source", "source0");
  await expandPanel(page, "component_property-upload_setting-panel_title");
  const field = page.locator("[data-cy=\"component_property-source_file_name-text_field\"] input");
  await field.fill("input.dat");
  await field.press("Enter");
  await closeProperty(page);
  await expect.poll(async ()=>{
    return (await onServer(wheel, project, "source0")).outputFiles.map((e)=>{
      return e.name;
    });
  }).toEqual(["input.dat"]);
});

test("viewer: input files are added, renamed and removed", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "viewer", "viewer0");
  await expandPanel(page, "component_property-input_file_setting-panel_title");
  await addListItem(page, "component_property-input_files_viewer-list_form", "a.png");
  await addListItem(page, "component_property-input_files_viewer-list_form", "b.png");
  await renameItem(page, "component_property-input_files_viewer-list_form", "a.png", "c.png");
  await removeItem(page, "component_property-input_files_viewer-list_form", "b.png");
  await closeProperty(page);
  await expect.poll(async ()=>{
    return (await onServer(wheel, project, "viewer0")).inputFiles.map((e)=>{
      return e.name;
    });
  }).toEqual(["c.png"]);
});

test("parameter study: switches of the PS setting", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "parameterStudy", "PS0");
  await expandPanel(page, "component_property-ps-panel_title");
  await fill(page, "component_property-parameter_file-autocomplete", "params.json");
  await toggle(page, "component_property-force_overwrite-switch");
  await toggle(page, "component_property-delete_all_instances-switch");
  await closeProperty(page);
  await expect.poll(async ()=>{
    return propsOnServer(wheel, project, "PS0", ["parameterFile", "forceOverwrite", "deleteLoopInstance"]);
  }).toEqual({ parameterFile: "params.json", forceOverwrite: true, deleteLoopInstance: true });
});

test("bulkjobTask: bulk number, parameter file and finish condition", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "bulkjobTask", "bjTask0");
  await expandPanel(page, "component_property-bulijob_task-panel_title");
  //the parameter file is used by default; the bulk number range is used instead of it
  await fill(page, "component_property-parameter_file_bulkjob-autocomplete", "bulk.json");
  await toggle(page, "component_property-bulk_number-switch");
  await fill(page, "component_property-start_bulkjob-text_field", "1");
  await fill(page, "component_property-end_bulkjob-text_field", "3");
  await toggle(page, "component_property-manual_finish_condition-switch");
  await fill(page, "component_property-balkjob_use_javascript-autocomplete", "finished.sh");
  await toggle(page, "component_property-balkjob_use_javascript-switch");
  await fill(page, "component_property-balkjob_use_javascript-textarea", "return true;");
  await closeProperty(page);
  await expect.poll(async ()=>{
    return propsOnServer(wheel, project, "bjTask0", ["startBulkNumber", "endBulkNumber", "manualFinishCondition", "condition", "usePSSettingFile", "parameterFile"]);
  }).toEqual({ startBulkNumber: 1, endBulkNumber: 3, manualFinishCondition: true, condition: "return true;", usePSSettingFile: false, parameterFile: "bulk.json" });
});

test("stepjob and stepjobTask: dependency of the step", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "stepjob", "stepjob0");
  await closeProperty(page);
  //stepjobTask is in the library only inside a stepjob
  await expect(page.locator("#stepjobTask")).toHaveCount(0);
  await component(page, "stepjob0").locator("[data-cy=\"text-title\"]", { hasText: /^\s*stepjob0\s*$/ })
    .dblclick();
  await dropComponent(page, "stepjobTask", { x: 450, y: 150 }, "sjTask0");
  await openProperty(page, "sjTask0");
  await expandPanel(page, "component_property-stepjob_task-panel_title");
  await toggle(page, "component_property-use_dependency-switch");
  await fill(page, "component_property-dependency_form-text_field", "sd=ec==0");
  await closeProperty(page);
  const stepjob = await onServer(wheel, project, "stepjob0");
  await expect.poll(async ()=>{
    const c = (await wheel.getWorkflow(project, stepjob.ID)).descendants.find((e)=>{
      return e.name === "sjTask0";
    });
    return { useDependency: c.useDependency, dependencyForm: c.dependencyForm };
  }).toEqual({ useDependency: true, dependencyForm: "sd=ec==0" });
});

test("storage and hpciss: path and memo", async ({ page, wheel })=>{
  const project = await projectWith(page, wheel, "storage", "storage0");
  await fill(page, "component_property-directory_path-text_field", "/tmp/storage0");
  await closeProperty(page);
  await dropComponent(page, "hpciss", { x: 450, y: 450 }, "HPCI-SS0");
  await openProperty(page, "HPCI-SS0");
  await fill(page, "component_property-memo-textarea", "memo of hpciss0");
  await closeProperty(page);
  await expect.poll(async ()=>{
    return [(await onServer(wheel, project, "storage0")).storagePath, (await onServer(wheel, project, "HPCI-SS0")).memo];
  }).toEqual(["/tmp/storage0", "memo of hpciss0"]);
});
