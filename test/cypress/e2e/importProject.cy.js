describe("import project", { testIsolation: false }, ()=>{
  const PROJECT_NAME = "WHEEL_IMPORT_TEST_PROJECT";
  const PROJECT_DESCRIPTION = "TestDescription";
  const PROJECT_PATH = "/root/WHEEL_IMPORT_TEST_PROJECT.wheel";
  const ARCHIVE_FILENAME = "cypress/fixtures/importProjectE2Etest.tgz";

  before(()=>{
    return cy.goHome();
  });
  after(()=>{
    return cy.removeAllProjects();
  });
  it("should import project from tar archive", ()=>{
    cy.get("[data-cy=\"home-import-btn\"]").click();
    cy.get("[data-cy=\"import_dialog-file_browser\"]").contains("div", "./")
      .click({ force: true });
    cy.get("[data-cy=\"import_dialog-upload_file-input\"]").find("input")
      .selectFile(ARCHIVE_FILENAME, { force: true });
    cy.get("[data-cy=\"import_dialog-ok-btn\"]").click();

    cy.get("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-title\"]").contains("IMPORTED PROJECT WARNING");
    cy.get("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-message\"]").contains("Depending on");
    cy.get("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();
    cy.get("[data-cy=\"hostmap_dialog-dialog\"]").should("be.visible");
    cy.get("[data-cy=\"hostmap_dialog-header_oldname-text_field\"]").contains("hostname in project archive");
    cy.get("[data-cy=\"hostmap_dialog-header_newname-text_field\"]").contains("newly assigned host");
    cy.get("[data-cy=\"hostmap_dialog-dialog\"]").find("input")
      .eq(0)
      .should("have.value", "testServer");
    cy.get("[data-cy=\"hostmap_dialog-dialog\"]").find("input")
      .eq(1)
      .type("localhost");
    cy.get("[data-cy=\"versatile_dialog_Hostmapping-ok-btn\"]").click();
    cy.get("[data-cy=\"home-project_name-btn\"]").contains(PROJECT_NAME);
    cy.get("[data-cy=\"home-project_description-btn\"]").contains(PROJECT_DESCRIPTION);
    cy.get("[data-cy=\"home-path-span\"]").contains(PROJECT_PATH);
  });

  /**
  実行済みのプロジェクトのインポート
  試験確認内容：状態を戻す確認ダイアログで、文章が省略されずに表示され、対象の一覧の表が文章と同じ位置から表示されることを確認
   */
  it("should show the table of the rewind dialog aligned with its message", ()=>{
    const FINISHED_ARCHIVE = "cypress/fixtures/importFinishedProjectE2Etest.tgz";
    cy.get("[data-cy=\"home-import-btn\"]").click();
    cy.get("[data-cy=\"import_dialog-file_browser\"]").contains("div", "./")
      .click({ force: true });
    cy.get("[data-cy=\"import_dialog-upload_file-input\"]").find("input")
      .selectFile(FINISHED_ARCHIVE, { force: true });
    cy.get("[data-cy=\"import_dialog-ok-btn\"]").click();
    cy.get("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();

    const message = "are you sure you want to change project/component state and read-only mode";
    cy.contains(message).should("be.visible");
    cy.screenshot("import-rewind_state_dialog", { capture: "viewport" });
    cy.contains(message).then(($message)=>{
      const element = $message[0];
      //the whole message is shown (not cut off)
      expect(element.scrollWidth).to.be.at.most(element.clientWidth);
      const textLeft = element.getBoundingClientRect().left + parseFloat(element.ownerDocument.defaultView.getComputedStyle(element).paddingLeft);
      cy.contains("td", "task0").closest(".v-table")
        .then(($table)=>{
          expect($table[0].getBoundingClientRect().left).to.be.closeTo(textLeft, 2);
        });
    });
    cy.get("[data-cy=\"versatile_dialog_change_project/component_status-cancel-btn\"]").click();
  });

  /**
  実行済みのプロジェクトのインポート
  試験確認内容：状態を戻す確認ダイアログの対象一覧で、ルートワークフローの行のパスが "./" と表示されることを確認 (aicshud/WHEEL#1075)
   */
  it("should show the path of the root workflow in the rewind dialog", ()=>{
    const FINISHED_ARCHIVE = "cypress/fixtures/importFinishedProjectE2Etest.tgz";
    cy.get("[data-cy=\"home-import-btn\"]").click();
    cy.get("[data-cy=\"import_dialog-file_browser\"]").contains("div", "./")
      .click({ force: true });
    cy.get("[data-cy=\"import_dialog-upload_file-input\"]").find("input")
      .selectFile(FINISHED_ARCHIVE, { force: true });
    cy.get("[data-cy=\"import_dialog-ok-btn\"]").click();
    cy.get("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();

    cy.contains("td", "task0").should("be.visible");
    cy.screenshot("import-rewind_state_dialog-root_path", { capture: "viewport" });
    cy.contains("td", "task0").closest("tbody")
      .find("tr")
      .then(($rows)=>{
        const paths = [...$rows].map((row)=>{
          return row.querySelector("td").textContent.trim();
        });
        //the order of the components depends on glob
        expect(paths).to.have.members(["project", "./", "task0"]);
      });
    cy.get("[data-cy=\"versatile_dialog_change_project/component_status-cancel-btn\"]").click();
  });
});
