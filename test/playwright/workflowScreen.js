/*global document*/
import { expect } from "./fixtures.js";

//operations on the workflow screen, used by the E2E scenarios (documentMD/design/testing.md). Every operation is done
//through the screen as a user does.

const graph = "svg#component-graph-svg";

/**
 * locator of a component on the graph
 * @param {object} page - Playwright page
 * @param {string} name - component name
 * @returns {object} - locator
 */
export function component(page, name) {
  return page.locator("[data-cy=\"component-component_group-g\"]").filter({ has: page.locator("[data-cy=\"text-title\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) }) });
}

/**
 * drop a component from the library onto the graph and wait until it appears
 * @param {object} page - Playwright page
 * @param {string} type - component type (id of the library item)
 * @param {{x: number, y: number}} position - position on the graph
 * @param {string} expectedName - name given by the server
 */
export async function dropComponent(page, type, position, expectedName) {
  //wait until the overlay of the property panel which was closed before has gone
  await expect(page.locator(".v-overlay__scrim")).toHaveCount(0);
  await page.locator(`#${type} [data-cy="component_library-component-avatar"]`).dragTo(page.locator(graph), { targetPosition: position });
  await expect(component(page, expectedName)).toHaveCount(1);
}

/**
 * open the property panel of a component
 * @param {object} page - Playwright page
 * @param {string} name - component name
 */
export async function openProperty(page, name) {
  //during the run the graph is drawn again on each state change, so a click can land on another
  //component; close it and try again in that case
  await expect(async ()=>{
    const drawer = page.locator("[data-cy=\"component_property-property-navigation_drawer\"]");
    if (await drawer.count() > 0) {
      await closeProperty(page);
    }
    await component(page, name).locator("[data-cy=\"text-title\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) })
      .click();
    await expect(drawer).toBeVisible({ timeout: 2000 });
    await expect(page.locator("[data-cy=\"component_property-name-text_field\"] input")).toHaveValue(name, { timeout: 1000 });
  }).toPass({ timeout: 20000 });
}

/**
 * close the property panel
 * @param {object} page - Playwright page
 */
export async function closeProperty(page) {
  await page.locator("[data-cy=\"component_property-close-btn\"]").click();
  await expect(page.locator("[data-cy=\"component_property-property-navigation_drawer\"]")).toHaveCount(0);
  await expect(page.locator(".v-overlay__scrim")).toHaveCount(0);
}

/**
 * set the name in the opened property panel
 * @param {object} page - Playwright page
 * @param {string} name - new name
 */
export async function setName(page, name) {
  const input = page.locator("[data-cy=\"component_property-name-text_field\"] input");
  await input.fill(name);
  await input.press("Enter");
}

/**
 * open a panel in the property panel if it is closed
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the panel title
 */
export async function expandPanel(page, dataCy) {
  const title = page.locator(`[data-cy="${dataCy}"]`);
  await title.scrollIntoViewIfNeeded();
  if (await title.getAttribute("aria-expanded") !== "true") {
    await title.click();
  }
}

/**
 * create a file in the file area of the opened property panel and write its content in the editor
 * @param {object} page - Playwright page
 * @param {string} filename - file name
 * @param {string} content - file content
 */
export async function createFileWithContent(page, filename, content) {
  await expandPanel(page, "component_property-files-panel_title");
  await page.locator("[data-cy=\"file_browser-new_file-btn\"]").click();
  const dialog = page.locator("[data-cy=\"file_browser-dialog-dialog\"]");
  await dialog.locator("[data-cy=\"file_browser-input-text_field\"] input").fill(filename);
  await dialog.locator("button")
    .first()
    .click();
  await expect(dialog).toHaveCount(0);
  const item = page.locator("[data-cy=\"file_browser-treeview-treeview\"]").getByText(filename, { exact: true });
  await item.click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await replaceEditorContent(page, filename, content);
  await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
  await page.getByRole("button", { name: /Keep changes/i }).click();
  await expect(page.locator("[data-cy=\"component_property-property-navigation_drawer\"]")).toBeVisible();
}

/**
 * replace the content of the file opened in the text editor (ace)
 * @param {object} page - Playwright page
 * @param {string} filename - file name shown in the tab
 * @param {string} content - new content
 */
export async function replaceEditorContent(page, filename, content) {
  await expect(page.getByRole("tab", { name: filename })).toBeVisible();
  await page.locator("#editor .ace_content").click();
  //typing goes through the auto-pairing of brackets and quotes of the editor, which changes JSON
  //and scripts, so the text is put in through the editor's API as a paste does
  await page.evaluate((text)=>{
    document.querySelector("#editor").env.editor.setValue(text, 1);
  }, content);
  await expect(page.locator("#editor .ace_line").first()).toHaveText(content.split("\n")[0]);
}

/**
 * select a value in a v-autocomplete or v-select of the property panel
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the field
 * @param {string} value - value to be selected
 */
export async function selectValue(page, dataCy, value) {
  await page.locator(`[data-cy="${dataCy}"]`).click();
  await page.locator(".v-overlay-container [role=\"listbox\"]").getByText(value, { exact: true })
    .click();
  await expect(page.locator(`[data-cy="${dataCy}"] input`).first()).toHaveValue(value);
}

/**
 * add an input or output file in the opened property panel
 * @param {object} page - Playwright page
 * @param {"input"|"output"} kind - input or output
 * @param {string} filename - file name
 */
export async function addInOutFile(page, kind, filename) {
  await expandPanel(page, "component_property-in_out_files-panel_title");
  const form = page.locator(`[data-cy="component_property-${kind}_files-list_form"]`);
  const input = form.locator("[data-cy=\"list_form-add-text_field\"] input");
  await input.fill(filename);
  await input.press("Enter");
  await expect(form.getByText(filename, { exact: true })).toBeVisible();
}

/**
 * add an item to a list form in the opened property panel
 * @param {object} page - Playwright page
 * @param {string} dataCy - data-cy of the list form
 * @param {string} value - item to be added
 */
export async function addListItem(page, dataCy, value) {
  const form = page.locator(`[data-cy="${dataCy}"]`);
  const input = form.locator("[data-cy=\"list_form-add-text_field\"] input");
  await input.fill(value);
  await input.press("Enter");
  await expect(form.getByText(value, { exact: true })).toBeVisible();
}

/**
 * drag from an element to another with the real mouse
 * @param {object} page - Playwright page
 * @param {object} from - locator of the start
 * @param {object} to - locator of the end
 */
export async function dragWithMouse(page, from, to) {
  await expect(from).toBeVisible();
  await expect(to).toBeVisible();
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  expect(a, "start of the drag").not.toBeNull();
  expect(b, "end of the drag").not.toBeNull();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2 + a.width / 2, (a.y + b.y) / 2 + a.height / 2, { steps: 5 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
}

/**
 * draw a control link from a component to another by dragging the sender
 * @param {object} page - Playwright page
 * @param {string} src - source component name
 * @param {string} dst - destination component name
 * @param {object} [options] - options
 * @param {boolean} [options.isElse] - use the else sender of if component
 */
export async function connect(page, src, dst, { isElse = false } = {}) {
  const sender = component(page, src).locator(`[data-cy$="${isElse ? "-else-sender" : "-sender"}"] polygon`)
    .first();
  await dragWithMouse(page, sender, component(page, dst).locator("[data-cy=\"component_header-rect_rect\"]"));
}

/**
 * draw a file link from an output file to an input file
 * @param {object} page - Playwright page
 * @param {string} src - source component name
 * @param {number} outputIndex - index of the output file
 * @param {string} dst - destination component name
 * @param {number} inputIndex - index of the input file
 */
export async function connectFile(page, src, outputIndex, dst, inputIndex) {
  const sender = component(page, src).locator(`[data-cy$="-fsender-${outputIndex}"] polygon`)
    .first();
  //input file receivers (the header of the component is also a drop area, which has data-cy)
  const receiver = component(page, dst).locator("rect[data-droparea=\"true\"]:not([data-cy])")
    .nth(inputIndex);
  await dragWithMouse(page, sender, receiver);
}

/**
 * state shown on the project state button
 * @param {object} page - Playwright page
 * @returns {object} - locator
 */
export function projectState(page) {
  return page.locator("[data-cy=\"workflow-project_state-btn\"]");
}

/**
 * save the project and run it
 * @param {object} page - Playwright page
 */
export async function saveAndRun(page) {
  const save = page.locator("[data-cy=\"workflow-save-text\"]");
  if (await save.isEnabled()) {
    await save.click();
  }
  await page.locator("[data-cy=\"workflow-play-btn\"]").click();
}

/**
 * clean the project
 * @param {object} page - Playwright page
 */
export async function cleanProject(page) {
  await page.locator("[data-cy=\"workflow-cleanup_project-btn\"]").click();
  await page.locator("[data-cy=\"versatile_dialog_cleanProject-ok-btn\"]").click();
}

/**
 * names of the files shown in the file area of the opened property panel
 * @param {object} page - Playwright page
 * @returns {object} - locator of the tree view
 */
export async function fileArea(page) {
  await expandPanel(page, "component_property-files-panel_title");
  return page.locator("[data-cy=\"file_browser-treeview-treeview\"]");
}
