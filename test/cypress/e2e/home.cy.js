/**
 * ホーム画面テスト
 */
describe("home", { testIsolation: false }, ()=>{
  const PROJECT_NAME = `WHEEL_TEST_${Date.now().toString()}`;
  const PROJECT_DESCRIPTION = "TestDescription";
  const EXTENSION = ".wheel";

  before(()=>{
    return cy.goToScreen("home");
  });

  /**
  構成要素の機能動作確認
  OPENボタン押下
  試験確認内容：ワークフロー画面が表示されることを確認
   */
  it("構成要素の機能動作確認-ボタン押下時の確認-OPENボタン押下-ワークフロー画面が表示されることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[type=\"checkbox\"]").eq(1)
      .check();
    cy.get("[data-cy=\"home-open-btn\"]").click();
    cy.contains("workflow").should("exist");
    cy.get("[data-cy=\"workflow-project_name-text\"]").should("have.text", PROJECT_NAME);
    cy.removeAllProjects();
    cy.goHome(); //Navigate back to home for subsequent tests
  });

  /**
  構成要素の機能動作確認
  NEWボタン押下
  試験確認内容：新規プロジェクト作成ダイアログが表示されることを確認
   */
  it("構成要素の機能動作確認-ボタン押下時の確認-NEWボタン押下-新規プロジェクト作成ダイアログが表示されることを確認", ()=>{
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-create_new_project-title\"]").should("have.text", "create new project");
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close dialog so subsequent tests start clean
  });

  /**
  構成要素の表示確認
  IMPORTボタン押下
  試験確認内容：インポートダイアログのOK/CANCELボタンにアイコンが表示されていることを確認
   */
  it("構成要素の表示確認-IMPORTボタン押下-インポートダイアログのボタンにアイコンが表示されていることを確認", ()=>{
    const icons = {};
    cy.get("[data-cy=\"home-import-btn\"]").click();
    cy.get("[data-cy=\"import_dialog-ok-btn\"]").should("be.visible");
    cy.screenshot("home-import_dialog-buttons", { capture: "viewport" });

    for (const name of ["ok", "cancel"]) {
      cy.get(`[data-cy="import_dialog-${name}-btn"]`).then(($btn)=>{
        icons[name] = $btn.find(".v-btn__prepend .v-icon").length;
      });
    }
    cy.get("[data-cy=\"import_dialog-cancel-btn\"]").click(); //Close dialog so subsequent tests start clean
    cy.then(()=>{
      expect(icons).to.deep.equal({ ok: 1, cancel: 1 });
    });
  });

  /**
  構成要素の機能動作確認
  BATCH MODE押下
  試験確認内容：複数プロジェクトが選択可能であることを確認
   */
  it("構成要素の機能動作確認-ボタン押下時の確認-BATCH MODE押下-複数プロジェクトが選択可能であることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.createProject("TestProject2", "TestDescription2");
    cy.waitProjectList();
    cy.get("[data-cy=\"home-batch_mode-btn\"]").click();
    cy.get("[type=\"checkbox\"]").as("projectCheckbox");
    cy.get("@projectCheckbox").eq(2)
      .check()
      .should("be.checked");
    cy.get("@projectCheckbox").eq(3)
      .check()
      .should("be.checked");
    cy.removeAllProjects();
    cy.get("[data-cy=\"home-batch_mode-btn\"]").click(); //Disable batch mode for subsequent tests
  });

  /**
  構成要素の機能動作確認
  ボタン押下時の確認
  ハンバーガーボタン押下
  試験確認内容：ドロワーが表示されることを確認
   */
  it("構成要素の機能動作確認-ボタン押下時の確認-ハンバーガーボタン押下-ドロワーが表示されることを確認", ()=>{
    cy.get("[data-cy=\"tool_bar-navi-icon\"]").click();
    cy.get("[data-cy=\"navigation-manage_remote_host-btn\"]").should("be.visible");
    cy.get("[data-cy=\"navigation-user_guide_editor-btn\"]").should("be.visible");
    cy.get("body").click(0, 0); //Close the nav drawer for subsequent tests
  });

  /**
  構成要素の機能動作確認
  プロジェクト名押下
  試験確認内容：プロジェクト名変更ダイアログが表示されることを確認
   */
  it("構成要素の機能動作確認-プロジェクト名押下-プロジェクト名変更ダイアログが表示されることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_name-btn\"]").click();
    cy.get("[data-cy=\"home-project_name-text_field\"]").should("be.visible");
    cy.removeAllProjects(); //removeAllProjects calls goHome internally; editor is gone with the project
  });

  /**
  機能利用フローの確認
  新規プロジェクトの作成
  プロジェクトデータ作成場所選択
  試験確認内容：ディレクトリツリーでプロジェクトデータ作成場所が選択できることを確認
   */
  it("機能利用フローの確認-新規プロジェクトの作成-プロジェクトデータ作成場所選択-ディレクトリツリーでプロジェクトデータ作成場所が選択できることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-project_list-data_table\"]", { timeout: 5000 })
      .should("contain.text", PROJECT_NAME);
    cy.get("[data-cy=\"home-file_browser-file_browser\"]")
      .contains(PROJECT_NAME + EXTENSION)
      .click();
    cy.get("[data-cy=\"home-file_browser-file_browser\"]")
      .contains("prj.wheel.json")
      .should("exist");
    cy.removeAllProjects();
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close NEW dialog without page reload
  });

  /**
  機能利用フローの確認
  新規プロジェクトの作成
  プロジェクト名入力
  試験確認内容：プロジェクト名が入力できることを確認
   */
  it("機能利用フローの確認-新規プロジェクトの作成-プロジェクト名入力-プロジェクト名が入力できることを確認", ()=>{
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-project_name-text_field\"]").type(PROJECT_NAME);
    cy.get("[data-cy=\"home-project_name-text_field\"]").find("input")
      .should("have.value", PROJECT_NAME);
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close dialog so subsequent tests start clean
  });

  /**
  機能利用フローの確認
  新規プロジェクトの作成
  プロジェクト説明入力
  試験確認内容：プロジェクト説明が入力できることを確認
   */
  it("機能利用フローの確認-新規プロジェクトの作成-プロジェクト説明入力-プロジェクト説明が入力できることを確認", ()=>{
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-project_description-textarea\"]").type(PROJECT_DESCRIPTION);
    cy.get("[data-cy=\"home-project_description-textarea\"]").find("textarea")
      .should("have.value", PROJECT_DESCRIPTION);
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close dialog so subsequent tests start clean
  });

  /**
  機能利用フローの確認
  新規プロジェクトの作成
  createボタン押下
  試験確認内容：プロジェクトが作成できていることを確認
   */
  it("機能利用フローの確認-新規プロジェクトの作成-createボタン押下-プロジェクトが作成できていることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_name-btn\"]").contains(PROJECT_NAME)
      .should("exist");
    cy.get("[data-cy=\"home-project_description-btn\"]").contains(PROJECT_DESCRIPTION)
      .should("exist");
    cy.get("[data-cy=\"home-path-span\"]").contains(PROJECT_NAME + EXTENSION)
      .should("exist");
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクトを開く
  プロジェクト名チェックボックス押下
  試験確認内容：複数プロジェクトを選択できないことを確認
   */
  it("機能利用フローの確認-プロジェクトを開く-プロジェクト名チェックボックス押下-複数プロジェクトを選択できないことを確認", ()=>{
    cy.createProjectMultiple(PROJECT_NAME, PROJECT_DESCRIPTION, 2);
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .as("openCheckbox");
    cy.get("@openCheckbox").first()
      .check();
    cy.get("@openCheckbox").eq(1)
      .check();
    cy.get("@openCheckbox").first()
      .should("not.be.checked");
    cy.get("@openCheckbox").eq(1)
      .should("be.checked");
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクト名変更
  プロジェクト名押下
  試験確認内容：プロジェクト名変更ダイアログが表示されることを確認
   */
  it("機能利用フローの確認-プロジェクト名変更-プロジェクト名押下-プロジェクト名変更ダイアログが表示されることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_name-btn\"]").contains(PROJECT_NAME)
      .click();
    cy.get("[data-cy=\"home-project_name-text_field\"]").should("not.be.visible");
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクト名変更
  プロジェクト名押下
  試験確認内容：プロジェクト名が入力できることを確認
   */
  it("機能利用フローの確認-プロジェクト名変更-プロジェクト名押下-プロジェクト名が入力できることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_name-btn\"]").contains(PROJECT_NAME)
      .click();
    cy.get("[data-cy=\"home-project_name-text_field\"]").clear();
    cy.get("[data-cy=\"home-project_name-text_field\"]").type("change-" + PROJECT_NAME);
    cy.get("[data-cy=\"home-project_name-text_field\"]").find("input")
      .should("have.value", "change-" + PROJECT_NAME);
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクト名変更
  プロジェクト名押下
  試験確認内容：変更後のプロジェクト名で一覧に表示されていることを確認
   */
  it("機能利用フローの確認-プロジェクト名変更-プロジェクト名押下-変更後のプロジェクト名で一覧に表示されていることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_name-btn\"]").contains(PROJECT_NAME)
      .click();
    cy.get("[data-cy=\"home-project_name-text_field\"]").clear();
    cy.get("[data-cy=\"home-project_name-text_field\"]").type("changeProjectName");
    cy.get("[data-cy=\"home-project_name-text_field\"]").type("{enter}");
    cy.get("[data-cy=\"home-project_name-btn\"]").contains("changeProjectName");

    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクト名変更
  プロジェクト説明押下
  試験確認内容：プロジェクト説明変更ダイアログが表示されることを確認
   */
  it("機能利用フローの確認-プロジェクト名変更-プロジェクト説明押下-プロジェクト説明変更ダイアログが表示されることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_description-btn\"]").contains(PROJECT_DESCRIPTION)
      .click();
    cy.get("[data-cy=\"home-project_description-textarea\"]").should("not.be.visible");
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクト名変更
  プロジェクト説明押下
  試験確認内容：プロジェクト説明が入力できることを確認
   */
  it("機能利用フローの確認-プロジェクト名変更-プロジェクト説明押下-プロジェクト説明が入力できることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_description-btn\"]").contains(PROJECT_DESCRIPTION)
      .click();
    cy.get("[data-cy=\"home-project_description-textarea\"]").clear();
    cy.get("[data-cy=\"home-project_description-textarea\"]").type("change-" + PROJECT_DESCRIPTION);
    cy.get("[data-cy=\"home-project_description-textarea\"]").find("textarea")
      .should("have.value", "change-" + PROJECT_DESCRIPTION);
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクト名変更
  プロジェクト説明押下
  試験確認内容：変更後のプロジェクト説明で一覧に表示されていることを確認
   */
  it("機能利用フローの確認-プロジェクト名変更-プロジェクト説明押下-変更後のプロジェクト説明で一覧に表示されていることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_description-btn\"]").contains(PROJECT_DESCRIPTION)
      .click();
    cy.get("[data-cy=\"home-project_description-textarea\"]").clear();
    cy.get("[data-cy=\"home-project_description-textarea\"]").type("change-" + PROJECT_DESCRIPTION);
    cy.get("[data-cy=\"home-project_description_textarea_ok-btn\"]").click();
    cy.get("[data-cy=\"home-project_description-btn\"]").contains("change-" + PROJECT_DESCRIPTION)
      .should("exist");
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  プロジェクトを削除
  REMOVEボタン押下
  試験確認内容：一覧にプロジェクトが表示されていない且つ、実体ファイルが削除されていることを確認
   */
  it("機能利用フローの確認-プロジェクトを削除-REMOVEボタン押下-一覧にプロジェクトが表示されていない且つ、実体ファイルが削除されていることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .check();
    cy.get("[data-cy=\"home-remove-btn\"]").click();
    cy.get("[data-cy=\"buttons-remove-btn\"]").click();
    cy.contains(PROJECT_NAME).should("not.be.visible");
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-file_browser-file_browser\"]").contains(PROJECT_NAME + EXTENSION)
      .should("not.exist");
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close NEW dialog without page reload
  });

  /**
  機能利用フローの確認
  プロジェクトを削除
  REMOVE FROM LISTボタン押下
  試験確認内容：一覧にプロジェクトが表示されていない且つ、実体ファイルは削除されていないことを確認
   */
  it("機能利用フローの確認-プロジェクトを削除-REMOVE FROM LISTボタン押下-一覧にプロジェクトが表示されていない且つ、実体ファイルは削除されていないことを確認", ()=>{
    const PROJECT_NAME_RANDOM = Math.random().toString(32)
      .substring(2);
    cy.createProject(PROJECT_NAME_RANDOM, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .check();
    cy.get("[data-cy=\"home-remove_from_list-btn\"]").click();
    cy.get("[data-cy=\"buttons-remove-btn\"]").click();
    cy.contains(PROJECT_NAME_RANDOM).should("not.be.visible");
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-file_browser-file_browser\"]").contains(PROJECT_NAME_RANDOM + EXTENSION)
      .should("exist");
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close NEW dialog without page reload
  });

  /**
  機能利用フローの確認
  プロジェクトを削除
  REMOVEボタン押下
  BATCH MODE選択
  試験確認内容：一覧にプロジェクトが表示されていない且つ、実体ファイルは削除されていないことを確認
   */
  it("機能利用フローの確認-プロジェクトを削除-REMOVEボタン押下-BATCH MODE選択-一覧にプロジェクトが表示されていない且つ、実体ファイルが削除されていることを確認", ()=>{
    cy.createProject(PROJECT_NAME, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-batch_mode-btn\"]").click();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .check();
    cy.get("[data-cy=\"home-remove-btn\"]").click();
    cy.get("[data-cy=\"buttons-remove-btn\"]").click();
    cy.contains(PROJECT_NAME).should("not.be.visible");
    cy.get("[data-cy=\"home-batch_mode-btn\"]").click();
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-file_browser-file_browser\"]").contains(PROJECT_NAME + EXTENSION)
      .should("not.exist");
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close NEW dialog without page reload
  });

  /**
  機能利用フローの確認
  プロジェクトを削除
  REMOVE FROM LISTボタン押下
  BATCH MODE選択
  試験確認内容：一覧にプロジェクトが表示されていない且つ、実体ファイルは削除されていないことを確認
   */
  it("機能利用フローの確認-プロジェクトを削除-REMOVE FROM LISTボタン押下-BATCH MODE選択-一覧にプロジェクトが表示されていない且つ、実体ファイルは削除されていないことを確認", ()=>{
    const PROJECT_NAME_RANDOM = Math.random().toString(32)
      .substring(2);
    cy.createProject(PROJECT_NAME_RANDOM, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-batch_mode-btn\"]").click();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .check();
    cy.get("[data-cy=\"home-remove_from_list-btn\"]").click();
    cy.get("[data-cy=\"buttons-remove-btn\"]").click();
    cy.contains(PROJECT_NAME_RANDOM).should("not.be.visible");
    cy.get("[data-cy=\"home-batch_mode-btn\"]").click();
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-file_browser-file_browser\"]").contains(PROJECT_NAME_RANDOM + EXTENSION)
      .should("exist");
    cy.get("[data-cy=\"buttons-cancel-btn\"]").click(); //Close NEW dialog without page reload
  });

  /**
  機能利用フローの確認
  プロジェクトのチェックを外す
  試験確認内容：一覧のプロジェクトのチェックを外しても、例外が発生しないことを確認 (aicshud/WHEEL#1055)
   */
  it("機能利用フローの確認-プロジェクトのチェックを外す-例外が発生しないことを確認", ()=>{
    const PROJECT_NAME_RANDOM = Math.random().toString(32)
      .substring(2);
    cy.createProject(PROJECT_NAME_RANDOM, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    //Vue reports an exception in a watcher with console.error in the production build
    cy.window().then((win)=>{
      cy.spy(win.console, "error").as("consoleError");
    });
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .check();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .uncheck();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .should("not.be.checked");
    cy.get("@consoleError").then((spy)=>{
      const messages = spy.getCalls().map((call)=>{
        return call.args.map(String).join(" ");
      });
      expect(messages.filter((message)=>{
        return /Cannot read properties of null/.test(message);
      })).to.deep.equal([]);
    });
    cy.removeAllProjects();
  });

  /**
  機能利用フローの確認
  新規プロジェクトの作成
  一覧のプロジェクトにチェックを入れたままNEWで作成
  試験確認内容：作成場所を選ばなければ、チェックしたプロジェクトの中ではなくホームディレクトリに作成されることを確認 (aicshud/WHEEL#1059)
   */
  it("機能利用フローの確認-新規プロジェクトの作成-チェックを入れたままNEW-ホームディレクトリに作成されることを確認", ()=>{
    const CHECKED_PROJECT = `checked_${Math.random().toString(32)
      .substring(2)}`;
    const NEW_PROJECT = `new_${Math.random().toString(32)
      .substring(2)}`;
    cy.createProject(CHECKED_PROJECT, PROJECT_DESCRIPTION);
    cy.waitProjectList();
    cy.get("[data-cy=\"home-project_list-data_table\"]").find("[type=\"checkbox\"]")
      .first()
      .check();
    cy.get("[data-cy=\"home-new-btn\"]").click();
    cy.get("[data-cy=\"home-project_name-text_field\"]").type(NEW_PROJECT);
    cy.get("[data-cy=\"buttons-create-btn\"]").click();
    cy.waitProjectAppear(NEW_PROJECT);
    cy.contains("[data-cy=\"home-path-span\"]", NEW_PROJECT + EXTENSION).should("be.visible");
    cy.screenshot("home-new_project_with_checked_project", { capture: "viewport" });
    cy.contains("[data-cy=\"home-path-span\"]", NEW_PROJECT + EXTENSION).invoke("text")
      .then((text)=>{
        expect(text.trim()).to.equal(`/root/${NEW_PROJECT}${EXTENSION}`);
      });
    cy.removeAllProjects();
  });
});
