/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
<template>
  <v-app>
    <nav-drawer
      v-model="drawer"
      @open-remotehost-manager="remoteHostDialog=true"
    />
    <application-tool-bar
      title="home"
      density="comfortable"
      data-cy="home-home-application_tool_bar"
      @nav-icon-click="drawer=!drawer"
      @show-toast="showSnackbar"
    />
    <v-main>
      <v-toolbar
        color="background"
      >
        <v-btn
          :disabled="batchMode"
          prepend-icon="mdi-pencil"
          text="OPEN"
          data-cy="home-open-btn"
          @click="openProject"
        />
        <v-btn
          :disabled="batchMode"
          prepend-icon="mdi-plus"
          text="NEW"
          data-cy="home-new-btn"
          @click="dialogMode='newProject';dialogTitle = 'create new project'; dialog=true"
        />
        <v-btn
          :disabled="batchMode"
          prepend-icon="mdi-import"
          text="IMPORT"
          data-cy="home-import-btn"
          @click="importDialog=true"
        />
        <v-btn
          prepend-icon="mdi-text-box-remove-outline"
          text="REMOVE FROM LIST"
          data-cy="home-remove_from_list-btn"
          :disabled="selectedInTable.length === 0"
          @click="openDeleteProjectDialog(true)"
        />
        <v-btn
          prepend-icon="mdi-trash-can-outline"
          text="REMOVE"
          data-cy="home-remove-btn"
          :disabled="selectedInTable.length === 0"
          @click="openDeleteProjectDialog(false)"
        />
        <v-btn
          prepend-icon="mdi-export"
          text="EXPORT"
          data-cy="home-export-btn"
          :disabled="selectedInTable.length === 0 || batchMode"
          @click="openExportProjectDialog"
        />
        <v-spacer />
        <v-switch
          v-model="batchMode"
          label="BATCH MODE"
          color="primary"
          class="mt-6"
          data-cy="home-batch_mode-btn"
        />
      </v-toolbar>
      <div class="text-center">
        <v-progress-circular
          v-if="loading"
          indeterminate
          :size="70"
          :width="6"
          data-cy="home-project_list-progress_bar"
        />
      </div>
      <v-data-table
        v-if="!loading"
        v-model="selectedInTable"
        :show-select="true"
        :return-object="true"
        :select-strategy="batchMode?'page':'single'"
        :headers="headers"
        :items="projectList"
        data-cy="home-project_list-data_table"
      >
        <template #item.name="props">
          <inline-editor
            :key="'name-' + props.item.id + '-' + props.item.editRevision"
            :current-value="props.item.name"
            data-cy-prefix="home-project_name"
            :additional-rules="[required, isValidName]"
            @confirmed="renameProject(props.item, $event)"
          />
        </template>
        <template #item.description="props">
          <inline-editor
            :key="'description-' + props.item.id + '-' + props.item.editRevision"
            :current-value="props.item.description"
            text-area
            data-cy-prefix="home-project_description"
            :additional-rules="[required]"
            @confirmed="changeDescription(props.item, $event)"
          />
        </template>
        <template #item.path="{item}">
          <span
            class="d-inline-block text-truncate trancated-row"
            data-cy="home-path-span"
          >
            {{ item.path }}
          </span>
        </template>
      </v-data-table>
      <v-dialog
        v-model="dialog"
        max-width="70%"
        scrollable
      >
        <v-card>
          <v-card-title data-cy="home-create_new_project-title">
            {{ dialogTitle }}
          </v-card-title>
          <v-card-actions>
            <v-spacer />
            <buttons
              :buttons="buttons"
              @open="openProject"
              @create="createProject"
              @cancel="closeDialog"
            />
          </v-card-actions>
          <v-card-actions v-if="dialogMode === 'newProject'">
            <v-text-field
              v-model="newProjectName"
              label="project name"
              variant="outlined"
              :rules="[required]"
              data-cy="home-project_name-text_field"
            />
            <v-textarea
              v-model="newProjectDescription"
              label="project description"
              rows="2"
              auto-grow
              data-cy="home-project_description-textarea"
            />
          </v-card-actions>
          <v-card-text>
            <file-browser
              data-cy="home-file_browser-file_browser"
              @update="(a)=>{selectedInTree=a}"
            />
          </v-card-text>
        </v-card>
      </v-dialog>
      <remove-confirm-dialog
        v-model="rmDialog"
        title="remove project"
        :message="removeProjectMessage"
        :remove-candidates="removeCandidates"
        @remove="commitRemoveProjects"
      />
      <export-dialog
        v-model="exportDialog"
        :project-json="exportProject"
      />
      <import-dialog
        v-model="importDialog"
        @imported="forceUpdateProjectList"
      />
      <v-snackbar
        v-model="openSnackbar"
        multi-line
        :timeout="snackbarTimeout"
        centered
        variant="outlined"
      >
        {{ snackbarMessage }}
        <template #actions>
          <v-btn
            class="justify-end"
            variant="outlined"
            text="Close"
            @click="closeSnackbar"
          />
        </template>
      </v-snackbar>
    </v-main>
    <v-dialog
      v-model="remoteHostDialog"
      max-width="90vw"
      persistent
    >
      <v-card>
        <v-card-title>
          Remote Host Management
        </v-card-title>
        <v-card-text>
          <remotehost-manager
            :show-snackbar-func="showSnackbar"
          />
        </v-card-text>
        <v-card-actions>
          <v-btn
            prepend-icon="mdi-close"
            text="Close"
            data-cy="home-remote_host_close-btn"
            @click="remoteHostDialog=false"
          />
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-app>
</template>
<script>
"use strict";
import { mapState, mapActions, mapMutations } from "vuex";
import Debug from "debug";
const debug = Debug("wheel:home");
import navDrawer from "../components/common/NavigationDrawer.vue";
import applicationToolBar from "../components/common/applicationToolBar.vue";
import fileBrowser from "../components/common/fileBrowserLite.vue";
import removeConfirmDialog from "../components/common/removeConfirmDialog.vue";
import exportDialog from "../components/exportDialog.vue";
import importDialog from "../components/importDialog.vue";
import buttons from "../components/common/buttons.vue";
import inlineEditor from "./common/inlineEditor.vue";
import remotehostManager from "../components/remotehost/remotehostManager.vue";
import { readCookie } from "../lib/utility.js";
import SIO from "../lib/socketIOWrapper.js";
import { required } from "../lib/validationRules.js";
import { isValidName } from "../lib/utility.js";

//it should be get from server
const projectJsonFilename = "prj.wheel.json";
const reProjectJsonFilename = new RegExp(`/${projectJsonFilename}$`);

export default {
  name: "Home",
  components: {
    navDrawer,
    applicationToolBar,
    fileBrowser,
    buttons,
    removeConfirmDialog,
    exportDialog,
    importDialog,
    inlineEditor,
    remotehostManager
  },
  data: ()=>{
    return {
      loading: true,
      batchMode: false,
      drawer: false,
      dialog: false,
      rmDialog: false,
      exportDialog: false,
      importDialog: false,
      remoteHostDialog: false,
      removeFromList: false,
      dialogMode: "default",
      selectedInTree: null,
      selectedInTable: [],
      projectList: [],
      headers: [
        { title: "Project Name", key: "name", width: "20vw" },
        { title: "Description", key: "description", width: "20vw" },
        { title: "Path", key: "path", width: "20vw" },
        { title: "Create time", key: "ctime" },
        { title: "Last modified time", key: "mtime" },
        { title: "State", key: "state" }
      ],
      dialogTitle: "",
      newProjectName: "",
      newProjectDescription: "",
      removeCandidates: [],
      pathSep: "/",
      home: "/",
      newVal: null,
      exportDialogButtons: [
        { icon: "mdi-close", label: "close" }
      ],
      downloadURL: null,
      isProjectArchiveReady: false
    };
  },
  computed: {
    ...mapState([
      "openSnackbar",
      "snackbarMessage",
      "snackbarTimeout"
    ]),
    selected() {
      if (this.selectedInTree) {
        return this.selectedInTree.replace(reProjectJsonFilename, "");
      }
      return this.selectedInTable.length > 0 ? this.selectedInTable[0].path : this.home;
    },
    //parent directory of a new project: the directory selected in the dialog, or the home directory.
    //the project checked in the list is not used, so that a project is not created in another project
    newProjectParentDir() {
      if (this.selectedInTree) {
        return this.selectedInTree.replace(reProjectJsonFilename, "");
      }
      return this.home;
    },
    buttons() {
      const open = { icon: "mdi-check", label: "open" };
      const create = { icon: "mdi-plus", label: "create", disabled: this.hasError };
      const cancel = { icon: "mdi-close", label: "cancel" };
      const rt = [cancel];
      switch (this.dialogMode) {
        case "newProject":
          rt.unshift(create);
          break;
        default:
          rt.unshift(open);
          break;
      }
      return rt;
    },
    removeProjectMessage() {
      return this.removeFromList ? "remove following projects from list" : "remove following project files";
    },
    hasError() {
      return this.required(this.newProjectName) !== true;
    },
    exportProject() {
      return this.selectedInTable[0] || null;
    }

  },
  watch: {
    batchMode(newMode) {
      if (!newMode) {
        this.selectedInTable.splice(0, this.selectedInTable.length);
      }
    }
  },
  mounted: function () {
    this.pathSep = readCookie("pathSep");
    this.home = readCookie("home");
    const baseURL = readCookie("socketIOPath");
    debug(`beseURL=${baseURL}`);
    SIO.init(null, baseURL);
    SIO.onGlobal("projectList", this.onProjectList);
    this.forceUpdateProjectList();
    SIO.onGlobal("logERR", this.onLogErr);
    SIO.onGlobal("hostList", this.commitRemoteHost);
    SIO.emitGlobal("getHostList", (hostList)=>{
      this.commitRemoteHost(hostList);
    });
  },
  beforeUnmount() {
    SIO.off("projectList", this.onProjectList);
    SIO.off("logERR", this.onLogErr);
    SIO.off("hostList", this.commitRemoteHost);
  },
  methods: {
    ...mapMutations({
      commitRemoteHost: "remoteHost"
    }),
    ...mapActions({
      showSnackbar: "showSnackbar",
      closeSnackbar: "closeSnackbar"
    }),

    /**
     * Handle incoming project list from server.
     * @param {Array} data - Array of project objects
     */
    onProjectList(data) {
      this.loading = false;
      this.projectList.splice(0, this.projectList.length, ...data);
    },

    /**
     * Handle error log message from server.
     * @param {string} message - Error message string
     */
    onLogErr(message) {
      const rt = /^\[.*ERROR\].*- *(.*?)$/m.exec(message);
      const output = rt ? rt[1] || rt[0] : message;
      this.showSnackbar(output);
    },
    required,
    isValidName,
    forceUpdateProjectList() {
      this.loading = true;
      SIO.emitGlobal("getProjectList", (data)=>{
        if (!Array.isArray(data)) {
          console.log("unexpected projectlist recieved", data);
          return;
        }
        this.loading = false;
        this.projectList.splice(0, this.projectList.length, ...data);
      });
    },
    closeDialog() {
      this.dialog = false;
      this.dialogMode = "default";
      this.selectedInTree = null;
      this.newProjectName = "";
      this.newProjectDescription = "";
      this.dialogTitle = "";
    },
    createProject() {
      const path = `${this.newProjectParentDir || "."}/${this.newProjectName}`;
      this.loading = true;
      SIO.emitGlobal("addProject", path, this.newProjectDescription, (rt)=>{
        if (!rt) {
          console.log("create project failed", this.newProjectParentDir, this.newProjectName, this.newProjectDescription, path);
          this.forceUpdateProjectList();
          return;
        }
      });
      this.closeDialog();
    },
    openProject() {
      if (this.selected === this.home) {
        this.dialogTitle = "select project path";
        this.dialogMode = "default";
        this.dialog = true;
        return;
      }
      sessionStorage.setItem("projectRootDir", "not-set");
      const form = document.createElement("form");
      form.setAttribute("action", "./workflow");
      form.setAttribute("method", "post");
      form.style.display = "none";
      document.body.appendChild(form);
      const input = document.createElement("input");
      input.setAttribute("type", "hidden");
      input.setAttribute("name", "project");
      input.setAttribute("value", this.selected);
      form.appendChild(input);
      form.submit();
    },
    changeDescription(item, newVal) {
      if (newVal === item.description) {
        console.log("project name not changed");
      } else {
        const description = newVal.trimEnd();
        SIO.emitGlobal("updateProjectDescription", item.path, description, { id: item.id, revision: item.editRevision }, (rt)=>{
          if (!rt) {
            this.showSnackbar({ message: "Project changed. Review the latest version before saving again.", timeout: 6000 });
          }
          this.forceUpdateProjectList();
        });
      }
    },
    renameProject(item, newVal) {
      if (newVal === item.name) {
        console.log("project name not changed");
      } else {
        SIO.emitGlobal("renameProject", item.id, newVal, item.path, { id: item.id, revision: item.editRevision }, (rt)=>{
          console.log("renameProject called", item.id, newVal, item.path);
          if (!rt) {
            this.showSnackbar({ message: "Project changed. Review the latest version before saving again.", timeout: 6000 });
            this.forceUpdateProjectList();
            return;
          }
        });
      }
    },
    openExportProjectDialog() {
      if (this.exportProject === null) {
        return;
      }
      this.exportDialog = true;
    },
    openDeleteProjectDialog(fromListOnly) {
      this.removeFromList = fromListOnly;
      this.removeCandidates = this.selectedInTable.map((e)=>{
        return e.name;
      });
      this.rmDialog = true;
    },
    commitRemoveProjects() {
      const removeIDs = this.selectedInTable
        .map((e)=>{
          return e.id;
        });
      const eventName = this.removeFromList ? "removeProjectsFromList" : "removeProjects";
      this.loading = true;
      SIO.emitGlobal(eventName, removeIDs, (rt)=>{
        if (!rt) {
          console.log("remove failed", eventName, removeIDs);
          this.forceUpdateProjectList();
        }
        this.selectedInTable = [];
        this.loading = false;
      });
    }
  }
};
</script>
<style>
.trancated-row{
  max-width: 20vw;
}
</style>
<style>
.v-btn__content {
  text-transform: none !important;
}
</style>
