/*global document*/
import { test, expect, openProject } from "./fixtures.js";
import { dropComponent, openProperty, fileArea } from "./workflowScreen.js";

//individual checks of the parameter study editor which need a real browser: the text typed
//in the editor of the target file, the text selected by double click and by dragging, and the
//placeholder written into the target file when a parameter is added.
//Replaces ps.cy.js lines 756, 815, 900, 973 and 1042 of the old E2E (ps-setting and ps-text-drag).

const editor = "[data-cy=\"rapid-tab-tab_editor\"]";

/**
 * open the parameter setting file of PS0 and add run.sh as the target file
 * @param {object} page - Playwright page
 * @param {object} wheel - API fixture
 */
async function openTargetFile(page, wheel) {
  const project = await wheel.createProject("PSedit");
  await openProject(page, project.path);
  await dropComponent(page, "parameterStudy", { x: 450, y: 150 }, "PS0");
  await openProperty(page, "PS0");
  const area = await fileArea(page);
  await area.getByText("parameterSetting.json", { exact: true }).click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await page.locator("[data-cy=\"target_files-add_target_file-btn\"]").click();
  await page.locator("[data-cy=\"target_files-target_file_name-text_field\"] input").fill("run.sh");
  await page.locator("[data-cy=\"target_files-ok-btn\"]").click();
  await expect(page.locator("[data-cy=\"target_files-data-data_table\"]")).toContainText("run.sh");
  await page.locator(`${editor} .ace_content`).click();
}

/**
 * position on the screen of a character in the editor of the target file
 * @param {object} page - Playwright page
 * @param {number} row - row
 * @param {number} column - column
 * @returns {Promise<{x: number, y: number}>} - center of the character
 */
async function screenPosition(page, row, column) {
  return page.evaluate(({ selector, row, column })=>{
    const aceEditor = document.querySelector(`${selector} .ace_editor`).env.editor;
    const p = aceEditor.renderer.textToScreenCoordinates(row, column);
    return { x: p.pageX + aceEditor.renderer.characterWidth / 2, y: p.pageY + aceEditor.renderer.lineHeight / 2 };
  }, { selector: editor, row, column });
}

/**
 * type VALUE=value in the target file and select "value" by double click
 * @param {object} page - Playwright page
 */
async function selectValueText(page) {
  await page.keyboard.type("VALUE=value");
  await expect(page.locator(`${editor} .ace_line`).first()).toHaveText("VALUE=value");
  //the text layer of the editor is under its input layer, so the mouse is used at the position of the word
  const p = await screenPosition(page, 0, 8);
  await page.mouse.dblclick(p.x, p.y);
  await expect(page.locator("[data-cy=\"parameter-selected_text-text_field\"] input")).toHaveValue("value");
}

test.describe("parameter study editor", ()=>{
  test("the text typed in the target file is shown (ps.cy.js 756)", async ({ page, wheel })=>{
    await openTargetFile(page, wheel);
    await page.keyboard.type("test");
    await expect(page.locator(`${editor} .ace_line`).first()).toHaveText("test");
  });

  test("the text selected by double click and by dragging is shown as the current selected text (ps.cy.js 815)", async ({ page, wheel })=>{
    await openTargetFile(page, wheel);
    await selectValueText(page);
    //select "VALUE" by dragging over it
    const start = await screenPosition(page, 0, 0);
    const end = await screenPosition(page, 0, 5);
    //from the left edge of the first character to the right edge of the fifth
    await page.mouse.move(start.x - 3, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x - 3, end.y, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator("[data-cy=\"parameter-selected_text-text_field\"] input")).toHaveValue("VALUE");
  });

  for (const [kind, line, fill] of [
    ["min-max-step", 900, async (page)=>{
      await page.locator("[data-cy=\"parameter-min-text_field\"] input").fill("1");
      await page.locator("[data-cy=\"parameter-max-text_field\"] input").fill("3");
      await page.locator("[data-cy=\"parameter-step-text_field\"] input").fill("2");
    }],
    ["list", 973, async (page)=>{
      const input = page.locator("[data-cy=\"parameter-list-list_form\"] input").first();
      await input.fill("10");
      await input.press("Enter");
    }],
    ["files", 1042, async (page)=>{
      const input = page.locator("[data-cy=\"parameter-files-list_form\"] input").first();
      await input.fill("10");
      await input.press("Enter");
    }]
  ]) {
    test(`the placeholder is written in the target file when a ${kind} parameter is added (ps.cy.js ${line})`, async ({ page, wheel })=>{
      await openTargetFile(page, wheel);
      await selectValueText(page);
      await page.locator("[data-cy=\"parameter-add_new_parameter_btn\"]").click();
      if (kind !== "min-max-step") {
        await page.locator("[data-cy=\"parameter-parameter_setting-select\"]").click();
        await page.locator(".v-overlay-container [role=\"listbox\"]").getByText(kind, { exact: true })
          .click();
      }
      await fill(page);
      await page.locator("[data-cy=\"parameter-ok-btn\"]").click();
      await expect(page.locator(`${editor} .ace_line`).first()).toHaveText("VALUE={{ value }}");
    });
  }
});
