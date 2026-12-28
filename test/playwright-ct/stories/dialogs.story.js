/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
/*eslint-disable vue/one-component-per-file -- a story file defines one story component per export*/
//stories of the dialogs (T3). The story id is "dialogs/<export name>".
import { defineComponent, h, ref, onBeforeUnmount } from "vue";
import { useStore } from "vuex";
import { VBtn } from "vuetify/components";
import importDialog from "@/components/importDialog.vue";
import addNewHostDialog from "@/components/remotehost/addNewHostDialog.vue";
import rewindStateDialog from "@/components/rewindStateDialog.vue";
import webhookSettingDialog from "@/components/webhookSettingDialog.vue";
import envSettingDialog from "@/components/envSettingDialog.vue";
import { fakeServer } from "./sio.js";

/**
 * a story which shows the dialog with an "open" button, so that a test can close and reopen it
 * @param {object} dialog - dialog component (v-model)
 * @param {object} [dialogProps] - props of the dialog
 * @returns {object} story component
 */
function reopenable(dialog, dialogProps = {}) {
  return defineComponent({
    setup() {
      const open = ref(false);
      return ()=>{
        return [
          h(VBtn, { "data-testid": "open", "onClick": ()=>{
            open.value = true;
          } }, ()=>{
            return "open";
          }),
          h(dialog, { ...dialogProps, "modelValue": open.value, "onUpdate:modelValue": (v)=>{
            open.value = v;
          } })
        ];
      };
    }
  });
}

/**
 * set the project in the store, as the workflow screen does
 */
function useProject() {
  const store = useStore();
  store.commit("projectRootDir", "/home/user/story.wheel");
  store.commit("rootComponentID", "rootID");
  store.commit("currentComponent", { ID: "rootID" });
  store.commit("readOnly", false);
}

//the ok and cancel buttons of the import dialog (their icons were not shown)
export const ImportDialog = defineComponent({
  setup() {
    //the file browser in the dialog shows the first entry's directory as its root
    onBeforeUnmount(fakeServer({ getFileList: ()=>{
      return [{ path: "/home/user", name: "story", type: "dir", islink: false }];
    } }));
    return ()=>{
      return h(importDialog, { modelValue: true });
    };
  }
});

//the OK button of the dialog to add a remote host (its icon was not shown)
export const AddNewHostDialog = defineComponent({
  setup() {
    onBeforeUnmount(fakeServer({}));
    return ()=>{
      return h(addNewHostDialog, { modelValue: true });
    };
  }
});

//the dialog to rewind the state of an imported project (its layout was broken)
export const RewindStateDialog = defineComponent({
  setup() {
    return ()=>{
      return h(rewindStateDialog, {
        modelValue: true,
        targets: [
          { path: "project", state: "finished", ID: "projectState" },
          { path: "./", state: "finished", ID: "rootID" },
          { path: "task0", state: "finished", ID: "task0ID" }
        ]
      });
    };
  }
});

//the webhook setting is read when the dialog is opened (the saved setting was not shown again)
export const WebhookSettingDialog = defineComponent({
  setup() {
    useProject();
    let saved = null;
    onBeforeUnmount(fakeServer({
      getWebhook: ()=>{
        return saved;
      },
      updateWebhook: (projectRootDir, webhook)=>{
        saved = webhook;
        return true;
      }
    }));
    const story = reopenable(webhookSettingDialog);
    return ()=>{
      return h(story);
    };
  }
});

//the environment variable setting (modelValue was not declared as a prop, and Vue warned)
export const EnvSettingDialog = defineComponent({
  setup() {
    useProject();
    onBeforeUnmount(fakeServer({
      getEnv: ()=>{
        return {};
      },
      updateEnv: ()=>{
        return true;
      }
    }));
    const story = reopenable(envSettingDialog);
    return ()=>{
      return h(story);
    };
  }
});
