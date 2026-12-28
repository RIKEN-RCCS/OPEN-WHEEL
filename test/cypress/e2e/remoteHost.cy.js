/**
 * リモートホスト画面テスト
 */

describe("remote host", ()=>{
  const LABEL = Math.random().toString(36)
    .substring(2, 10);
  const HOST_NAME = "TestHostName";
  const PORT_NUMBER = 20;
  const TEST_USER = "TestUser";
  const HOST_WORK_DIR = "$TESTHOME";
  const PRIVATE_KEY_FILE = "TestPrivate.key";
  const JOB_SCHEDULERS = "PBSPro";
  const MAX_NUMBER = 100;
  const AVAILABLE_QUEUES = "TestQueues";
  const BULKJOB_CHK_YES = true;
  const BULKJOB_CHK_NO = false;
  const STEPJOB_CHK_YES = true;
  const STEPJOB_CHK_NO = false;
  const SHARED_HOST = "TestSharedHost";
  const INTERVAL_MIN = 5;
  const STATUS_CHECK_SEC = 200;
  const HOST_MAX_NUMBER = 11;
  const EXECUTION_INTERVAL = 6;
  const TIMEOUT_DURING = 7;

  //cy.visitが失敗するため調査・修正の間 コメントアウト
  after(()=>{
    cy.restoreFile("remotehost.json");
  });
  after(()=>{
    cy.removeRemoteHost(LABEL);
  });

  /**
   * Load the remote host settings page once before all tests to avoid the Chrome 146
   * renderer crash that occurs after ~12 page navigations in the same renderer process.
   */
  describe("remote host tests", { testIsolation: false }, ()=>{
    before(()=>{
      cy.openRemoteHostMenu();
    });

    afterEach(()=>{
      //Close the add new host dialog if still open, and navigate back if a test left the page
      cy.get("body").then(($body)=>{
        if ($body.find("[data-cy=\"add_new_host-cancel-btn\"]").length) {
          cy.get("[data-cy=\"add_new_host-cancel-btn\"]").click({ force: true });
        }
        //Check the data table (not the button) to determine if the dialog is open.
        //The button can briefly detach during Vue re-renders while the dialog stays open.
        if (!$body.find("[data-cy=\"remotehost-items-data_table\"]").length) {
          cy.openRemoteHostMenu();
        }
      });
      //Remove the test host entry without navigating away
      cy.removeRemoteHostInPlace(LABEL);
    });

    /**
  リモートホスト設定画面への遷移
  試験確認内容：リモートホスト設定画面に遷移することを確認
     */
    it("リモートホスト設定画面に遷移することを確認", ()=>{
      //before() opened the remote host dialog via navigation; verify the data table is visible.
      cy.get("[data-cy=\"remotehost-items-data_table\"]").should("be.visible");
    });

    /**
  構成要素の表示確認
  「NEW REMOTE HOST SETTING」ボタン押下
  試験確認内容：リモートホスト設定作成ダイアログのOK/CANCELボタンにアイコンが表示されていることを確認
     */
    it("構成要素の表示確認-リモートホスト設定作成ダイアログのボタンにアイコンが表示されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").should("be.visible");
      cy.get("[data-cy=\"add_new_host-cancel-btn\"]").scrollIntoView();
      cy.screenshot("remotehost-add_new_host-buttons", { capture: "viewport" });
      cy.get("[data-cy=\"add_new_host-ok-btn\"]").find(".v-btn__prepend .v-icon")
        .should("exist");
      cy.get("[data-cy=\"add_new_host-cancel-btn\"]").find(".v-btn__prepend .v-icon")
        .should("exist");
    });

    /**
  構成要素の機能動作確認
  タイトル(WHEEL) ボタン押下
  試験確認内容：リモートホスト設定画面に遷移することを確認
     */
    it("構成要素の機能動作確認-ホーム画面が表示されていることを確認", ()=>{
      //Close the remote host dialog and verify the home screen is accessible
      cy.get("[data-cy=\"home-remote_host_close-btn\"]").click();
      cy.get("[data-cy=\"home-open-btn\"]").should("be.visible");
    });

    /**
  構成要素の機能動作確認
  「NEW REMOTE HOST SETTINGS」ボタン押下
  試験確認内容：リモートホスト設定作成ダイアログが表示されていることを確認
     */
    it("構成要素の機能動作確認-「NEW REMOTE HOST SETTINGS」ボタン押下-リモートホスト設定作成ダイアログが表示されていることを確認", ()=>{
      //Re-open the remote host dialog if Vuetify's overlay management closed it between
      //afterEach and this test. openRemoteHostMenu() skips the nav icon click when the
      //navigation drawer is already open to avoid toggling it closed accidentally.
      cy.openRemoteHostMenu();
      //Use native DOM .click() via .then() to bypass Cypress's synthetic pointer-event chain.
      //cy.click() fires pointerover/mouseenter which triggers Vuetify's ripple (reactive),
      //causing the button to repeatedly detach/re-attach and fail actionability checks.
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]")
        .then(($btn)=>{
          $btn.get(0).click();
        });
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").should("be.visible");
    });

    /**
  構成要素の機能動作確認
  「編集」ボタン押下
  試験確認内容：リモートホスト設定作成ダイアログが表示されていることを確認
     */
    it("構成要素の機能動作確認-「編集」ボタン押下-リモートホスト設定作成ダイアログが表示されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").type(LABEL);
      cy.get("[data-cy=\"add_new_host-hostname-text_field\"]").type(HOST_NAME);
      cy.get("[data-cy=\"add_new_host-port_number_label-text_field\"]").type(`{selectall}{backspace}${PORT_NUMBER}`);
      cy.get("[data-cy=\"add_new_host-user_id-text_field\"]").type(TEST_USER);
      //Click on dialog title to trigger blur from all fields
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").click();
      //Wait for OK button to be enabled
      cy.get("[data-cy=\"add_new_host-ok-btn\"]", { timeout: 1000 }).should("not.be.disabled")
        .click();
      cy.contains("tr", LABEL).find("[data-cy=\"action_row-edit-btn\"]")
        .click();
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").should("be.visible");
      //ダイアログ内のテキスト確認
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").find("input")
        .should("have.value", LABEL);
      //ダイアログ内のOKボタン
      cy.get("[data-cy=\"add_new_host-ok-btn\"]").click();
    });

    /**
  構成要素の機能動作確認
  「削除」ボタン押下
  削除キャンセル
  試験確認内容：該当データの削除が行われていないことを確認
     */
    it("構成要素の機能動作確認-「削除」ボタン押下-削除キャンセル-該当データの削除が行われていないことを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").type(LABEL);
      cy.get("[data-cy=\"add_new_host-hostname-text_field\"]").type(HOST_NAME);
      cy.get("[data-cy=\"add_new_host-port_number_label-text_field\"]").type(`{selectall}{backspace}${PORT_NUMBER}`);
      cy.get("[data-cy=\"add_new_host-user_id-text_field\"]").type(TEST_USER);
      //Click on dialog title to trigger blur from all fields
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").click();
      //Wait for OK button to be enabled
      cy.get("[data-cy=\"add_new_host-ok-btn\"]", { timeout: 1000 }).should("not.be.disabled")
        .click();
      //削除ボタン
      cy.contains("tr", LABEL).find("[data-cy=\"action_row-delete-btn\"]")
        .click();
      //削除確認ダイアログ内CANCELボタン
      cy.get("[data-cy=\"buttons-cancel-btn\"]").click();
      cy.get("[data-cy=\"remotehost-items-data_table\"]").contains(LABEL);
    });

    /**
  構成要素の機能動作確認
  「削除」ボタン押下
  削除実行
  試験確認内容：該当データの削除が行われていることを確認
     */
    it("構成要素の機能動作確認-「削除」ボタン押下-削除実行-該当データの削除が行われていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").type(LABEL);
      cy.get("[data-cy=\"add_new_host-hostname-text_field\"]").type(HOST_NAME);
      cy.get("[data-cy=\"add_new_host-port_number_label-text_field\"]").type(`{selectall}{backspace}${PORT_NUMBER}`);
      cy.get("[data-cy=\"add_new_host-user_id-text_field\"]").type(TEST_USER);
      //Click on dialog title to trigger blur from all fields
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").click();
      //Wait for OK button to be enabled
      cy.get("[data-cy=\"add_new_host-ok-btn\"]", { timeout: 1000 }).should("not.be.disabled")
        .click();
      //削除ボタン
      cy.contains("tr", LABEL).find("[data-cy=\"action_row-delete-btn\"]")
        .click();
      //cy.get('[data-cy="action_row-delete-btn"]').click();
      //削除確認ダイアログ内OKボタン
      cy.get("[data-cy=\"buttons-remove-btn\"]").click();
      cy.wait(500);
      cy.get(`[data-cy="remotehost-items-data_table"] tbody tr:contains("${LABEL}")`).should("not.exist");
    //cy.get('[data-cy="remotehost-items-data_table"]').contains('No data available');
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「label」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「label」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").type(LABEL);
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").find("input")
        .should("have.value", LABEL);
    });

    /**
   構成要素の設定入力確認
   テキスト入力
   「Hostname」テキストエリア
   試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「Hostname」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.get("[data-cy=\"add_new_host-hostname-text_field\"]").find("input")
        .should("have.value", HOST_NAME);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「Port number」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「Port number」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.get("[data-cy=\"add_new_host-port_number_label-text_field\"]").find("input")
        .should("have.value", PORT_NUMBER);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「User ID」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「User ID」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.get("[data-cy=\"add_new_host-user_id-text_field\"]").find("input")
        .should("have.value", TEST_USER);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「Host work dir」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「Host work dir」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-work_dir_label-text_field\"]").find("input")
        .should("have.value", HOST_WORK_DIR);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「private key path」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「private key path」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-private_key_path-text_field\"]").find("input")
        .should("have.value", PRIVATE_KEY_FILE);
    });

    /**
  構成要素の設定入力確認
  ファイル選択
  「private key path」テキストエリア
  試験確認内容：選択したファイルのパスが正しく表示されていることを確認
     */
    it("構成要素の設定入力確認-ファイル選択-「private key path」テキストエリア-選択したファイルのパスが正しく表示されていることを確認", ()=>{
      cy.createProject("testProject", "testDescription");
      cy.openRemoteHostMenu();
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.get("[data-cy=\"add_new_host-browse_btn\"]").click();
      cy.get("[data-cy=\"add_new_host-select_private_key_file-card_text\"]").contains("testProject.wheel")
        .click();
      cy.get("[data-cy=\"add_new_host-select_private_key_file_ok-btn\"]").click();
      const REG_VALUE = new RegExp("testProject.wheel");
      cy.get("[data-cy=\"add_new_host-private_key_path-text_field\"]").find("input")
        .should("have.attr", "value")
        .and("match", REG_VALUE);
      cy.removeAllProjects();
    });

    /**
  構成要素の設定入力確認
  セレクトボックス選択
  「job scheduler」セレクトボックス
  試験確認内容：選択した値が正しく反映されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「job scheduler」テキストエリア-選択した値が正しく反映されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-private_key_path-text_field\"]").click();
      cy.get("[data-cy=\"add_new_host-job_schedulers-select\"]").find("input")
        .should("have.value", JOB_SCHEDULERS);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「max number of jobs」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「max number of jobs」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.get("[data-cy=\"add_new_host-max_number_of_jobs-text_field\"]").type(MAX_NUMBER);
      cy.get("[data-cy=\"add_new_host-max_number_of_jobs-text_field\"]").find("input")
        .should("have.value", MAX_NUMBER);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「available queues」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「available queues」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-available_queues-combobox\"]")
        .should("contain.text", AVAILABLE_QUEUES);
    });

    /**
  構成要素の設定入力確認
  チェックボックス選択
  「use bulkjob」チェックボックス
  試験確認内容：正しくチェックが行われていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「use bulkjob」チェックボックス-正しくチェックが行われていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-use_bulkjob-checkbox\"]").find("[type=\"checkbox\"]")
        .uncheck();
      cy.get("[data-cy=\"add_new_host-use_bulkjob-checkbox\"]").find("[type=\"checkbox\"]")
        .check();
      cy.get("[data-cy=\"add_new_host-use_bulkjob-checkbox\"]").find("[type=\"checkbox\"]")
        .should("be.checked");
    });

    /**
  構成要素の設定入力確認
  チェックボックス選択
  「use stepjob」チェックボックス
  試験確認内容：正しくチェックが行われていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「use stepjob」チェックボックス-正しくチェックが行われていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-use_stepjob-checkbox\"]").find("[type=\"checkbox\"]")
        .uncheck();
      cy.get("[data-cy=\"add_new_host-use_stepjob-checkbox\"]").find("[type=\"checkbox\"]")
        .check();
      cy.get("[data-cy=\"add_new_host-use_stepjob-checkbox\"]").find("[type=\"checkbox\"]")
        .should("be.checked");
    });

    /**
  構成要素の設定入力確認
  セレクトボックス選択
  「shared host」セレクトボックス
  試験確認内容：選択した値が正しく反映されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「shared host」セレクトボックス-選択した値が正しく反映されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.get("[data-cy=\"add_new_host-ok-btn\"]").should("not.be.disabled")
        .click();
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      //Open the v-select dropdown then click the matching list item
      cy.get("[data-cy=\"add_new_host-shared_host-select\"]").click();
      cy.get(".v-list-item").contains(LABEL)
        .click();
      cy.get("[data-cy=\"add_new_host-shared_host-select\"]").find("input")
        .should("have.value", LABEL);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「shared path on shared host」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「shared path on shared host」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-shared_path_on_shared_host-text_field\"]").find("input")
        .should("have.value", SHARED_HOST);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「connection renewal interval (min.)」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「connection renewal interval (min.)」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.enterAdvancedRemoteHost(INTERVAL_MIN, STATUS_CHECK_SEC, HOST_MAX_NUMBER, EXECUTION_INTERVAL, TIMEOUT_DURING);
      cy.get("[data-cy=\"add_new_host-connection_renewal-text_field\"]").find("input")
        .should("have.value", INTERVAL_MIN);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「status check interval (sec.)」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「status check interval (sec.)」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.enterAdvancedRemoteHost(INTERVAL_MIN, STATUS_CHECK_SEC, HOST_MAX_NUMBER, EXECUTION_INTERVAL, TIMEOUT_DURING);
      cy.get("[data-cy=\"add_new_host-status_check-text_field\"]").find("input")
        .should("have.value", STATUS_CHECK_SEC);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「max number of status check error allowed」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「max number of status check error allowed」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.enterAdvancedRemoteHost(INTERVAL_MIN, STATUS_CHECK_SEC, HOST_MAX_NUMBER, EXECUTION_INTERVAL, TIMEOUT_DURING);
      cy.get("[data-cy=\"add_new_host-max_number-text_field\"]").find("input")
        .should("have.value", HOST_MAX_NUMBER);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「execution interval」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「execution interval」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.enterAdvancedRemoteHost(INTERVAL_MIN, STATUS_CHECK_SEC, HOST_MAX_NUMBER, EXECUTION_INTERVAL, TIMEOUT_DURING);
      cy.get("[data-cy=\"add_new_host-execution_interval-text_field\"]").find("input")
        .should("have.value", EXECUTION_INTERVAL);
    });

    /**
  構成要素の設定入力確認
  テキスト入力
  「timeout during handshake phase」テキストエリア
  試験確認内容：テキストが正しく入力されていることを確認
     */
    it("構成要素の設定入力確認-テキスト入力-「timeout during handshake phase」テキストエリア-テキストが正しく入力されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.enterAdvancedRemoteHost(INTERVAL_MIN, STATUS_CHECK_SEC, HOST_MAX_NUMBER, EXECUTION_INTERVAL, TIMEOUT_DURING);
      cy.get("[data-cy=\"add_new_host-timeout_during-text_field\"]").find("input")
        .should("have.value", TIMEOUT_DURING);
    });

    /**
  設定入力後の反映確認
  一覧から確認
  試験確認内容：値が正しく反映されていることを確認
     */
    it("設定入力後の反映確認-一覧から確認-値が正しく反映されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_NO, STEPJOB_CHK_NO, SHARED_HOST);
      cy.get("[data-cy=\"add_new_host-ok-btn\"]").should("not.be.disabled")
        .click();
      cy.get("[data-cy=\"remotehost-items-data_table\"]").contains(LABEL);
      cy.get("[data-cy=\"remotehost-items-data_table\"]").contains(HOST_NAME);
      cy.get("[data-cy=\"remotehost-items-data_table\"]").contains(PORT_NUMBER);
      cy.get("[data-cy=\"remotehost-items-data_table\"]").contains(TEST_USER);
      cy.get("[data-cy=\"remotehost-items-data_table\"]").contains(PRIVATE_KEY_FILE);
    });

    /**
  設定入力後の反映確認
  編集ダイアログから確認
  基本設定確認
  試験確認内容：値が正しく反映されていることを確認
     */
    it("設定入力後の反映確認-編集ダイアログから確認-基本設定確認-値が正しく反映されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      //Click on dialog title to trigger blur from all fields
      cy.get("[data-cy=\"add_new_host-add_new_host-card_title\"]").click();
      //Wait for OK button to be enabled
      cy.get("[data-cy=\"add_new_host-ok-btn\"]", { timeout: 1000 }).should("not.be.disabled")
        .click();
      cy.contains("tr", LABEL).find("[data-cy=\"action_row-edit-btn\"]")
        .click();
      cy.get("[data-cy=\"add_new_host-label-text_field\"]").find("input")
        .should("have.value", LABEL);
      cy.get("[data-cy=\"add_new_host-hostname-text_field\"]").find("input")
        .should("have.value", HOST_NAME);
      cy.get("[data-cy=\"add_new_host-port_number_label-text_field\"]").find("input")
        .should("have.value", PORT_NUMBER);
      cy.get("[data-cy=\"add_new_host-user_id-text_field\"]").find("input")
        .should("have.value", TEST_USER);
      cy.get("[data-cy=\"add_new_host-work_dir_label-text_field\"]").find("input")
        .should("have.value", HOST_WORK_DIR);
      cy.get("[data-cy=\"add_new_host-private_key_path-text_field\"]").find("input")
        .should("have.value", PRIVATE_KEY_FILE);
      cy.get("[data-cy=\"add_new_host-job_schedulers-select\"]").find("input")
        .should("have.value", JOB_SCHEDULERS);
      cy.get("[data-cy=\"add_new_host-max_number_of_jobs-text_field\"]").find("input")
        .should("have.value", MAX_NUMBER);
      cy.get("[data-cy=\"add_new_host-available_queues-combobox\"]")
        .should("contain.text", AVAILABLE_QUEUES);
      cy.get("[data-cy=\"add_new_host-use_bulkjob-checkbox\"]").find("[type=\"checkbox\"]")
        .should("be.checked");
      cy.get("[data-cy=\"add_new_host-use_stepjob-checkbox\"]").find("[type=\"checkbox\"]")
        .should("be.checked");
      cy.get("[data-cy=\"add_new_host-shared_path_on_shared_host-text_field\"]").find("input")
        .should("have.value", SHARED_HOST);
    });

    /**
  設定入力後の反映確認
  編集ダイアログから確認
  詳細設定確認
  試験確認内容：値が正しく反映されていることを確認
     */
    it("設定入力後の反映確認-編集ダイアログから確認-詳細設定確認-値が正しく反映されていることを確認", ()=>{
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(LABEL, HOST_NAME, PORT_NUMBER, TEST_USER);
      cy.enterRemoteHost(HOST_WORK_DIR, PRIVATE_KEY_FILE, JOB_SCHEDULERS, MAX_NUMBER, AVAILABLE_QUEUES, BULKJOB_CHK_YES, STEPJOB_CHK_YES, SHARED_HOST);
      cy.enterAdvancedRemoteHost(INTERVAL_MIN, STATUS_CHECK_SEC, HOST_MAX_NUMBER, EXECUTION_INTERVAL, TIMEOUT_DURING);
      cy.get("[data-cy=\"add_new_host-ok-btn\"]").should("not.be.disabled")
        .click();
      cy.contains("tr", LABEL).find("[data-cy=\"action_row-edit-btn\"]")
        .click();
      cy.get("body").then(($body)=>{
        if (!$body.find("[data-cy=\"add_new_host-connection_renewal-text_field\"]").is(":visible")) {
          cy.get("[data-cy=\"add_new_host-advanced_settings-title\"]").click();
          cy.get("[data-cy=\"add_new_host-connection_renewal-text_field\"]").should("be.visible");
        }
      });
      cy.get("[data-cy=\"add_new_host-connection_renewal-text_field\"]").find("input")
        .should("have.value", INTERVAL_MIN);
      cy.get("[data-cy=\"add_new_host-status_check-text_field\"]").find("input")
        .should("have.value", STATUS_CHECK_SEC);
      cy.get("[data-cy=\"add_new_host-max_number-text_field\"]").find("input")
        .should("have.value", HOST_MAX_NUMBER);
      cy.get("[data-cy=\"add_new_host-execution_interval-text_field\"]").find("input")
        .should("have.value", EXECUTION_INTERVAL);
      cy.get("[data-cy=\"add_new_host-timeout_during-text_field\"]").find("input")
        .should("have.value", TIMEOUT_DURING);
    });
  }); //end describe("remote host tests")

  /**
   * Verify that the remote host management dialog can also be opened
   * from the workflow screen via the navigation drawer.
   */
  describe("remote host dialog from workflow screen", ()=>{
    it("ワークフロー画面からリモートホスト設定ダイアログが開けることを確認", ()=>{
      cy.createAndOpenProject();
      cy.get("[data-cy=\"workflow-project_name-text\"]").should("be.visible");
      cy.get("[data-cy=\"tool_bar-navi-icon\"]").click();
      cy.get("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
      cy.get("[data-cy=\"workflow-remote_host_management-title\"]").should("be.visible");
      cy.get("[data-cy=\"remotehost-items-data_table\"]").should("be.visible");
      cy.get("[data-cy=\"workflow-remote_host_close-btn\"]").click();
      cy.removeAllProjects();
    });

    /**
     * The connection check of a password-authenticated host opens only one password dialog
     * when the remote host management dialog is opened from the workflow screen (two dialogs were opened before).
     */
    it("ワークフロー画面から開いたリモートホスト設定で接続確認をすると、パスワード入力ダイアログが1つだけ開くことを確認", ()=>{
      const PW_LABEL = `pw_${Math.random().toString(36)
        .substring(2, 10)}`;
      cy.createAndOpenProject();
      cy.get("[data-cy=\"workflow-project_name-text\"]").should("be.visible");
      cy.get("[data-cy=\"tool_bar-navi-icon\"]").click();
      cy.get("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
      cy.get("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
      cy.enterRequiredRemoteHost(PW_LABEL, "wheel_release_test_server", 22, "testuser");
      cy.get("[data-cy=\"add_new_host-ok-btn\"]").click();
      cy.contains("[data-cy=\"remotehost-items-data_table\"] tr", PW_LABEL).find("[data-cy=\"remotehost-test-btn\"]")
        .click();
      //the dialogs which are open (laid out on the page). a dialog behind another one is counted too
      const openPasswordDialogs = ($body)=>{
        return $body.find(".v-overlay__content").filter((i, e)=>{
          return e.textContent.includes("input password for") && e.getClientRects().length > 0;
        });
      };
      cy.get("body", { timeout: 60000 }).should(($body)=>{
        expect(openPasswordDialogs($body).length).to.be.at.least(1);
      });
      //wait for a second dialog, if any
      cy.wait(3000);
      cy.screenshot("remotehost-connection_check-password_dialog", { capture: "viewport" });
      cy.get("body").then(($body)=>{
        cy.wrap(openPasswordDialogs($body).length).as("dialogCount");
      });
      //answer the open dialogs one by one so that the connection check ends
      const answerPasswordDialog = (rest)=>{
        cy.get("body").then(($body)=>{
          const $dialogs = openPasswordDialogs($body);
          if ($dialogs.length === 0 || rest === 0) {
            return;
          }
          cy.wrap($dialogs.last()).find("input[type=\"password\"]")
            .type(Cypress.env("WHEEL_TEST_REMOTE_PASSWORD"), { force: true });
          cy.get("body").then(($current)=>{
            const okButton = openPasswordDialogs($current).last()
              .find("button")
              .filter((i, e)=>{
                return e.textContent.trim() === "ok";
              });
            okButton[0].click();
          });
          cy.wait(1000);
          answerPasswordDialog(rest - 1);
        });
      };
      answerPasswordDialog(3);
      cy.get("@dialogCount").should("equal", 1);
      cy.removeRemoteHostInPlace(PW_LABEL);
      cy.get("[data-cy=\"workflow-remote_host_close-btn\"]").click();
      cy.removeAllProjects();
    });
  }); //end describe("remote host dialog from workflow screen")
});
