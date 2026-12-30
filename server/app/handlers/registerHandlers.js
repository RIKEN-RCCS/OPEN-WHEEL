/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { onCreateNewFile, onCreateNewDir, onGetFileList, onGetSNDContents, onRenameFile, onCommitFiles, onRemoveFile, onUploadFileSaved, onDownload, onRemoveDownloadFile, onDownloadFullLog } from "./fileManager.js";
import { onUploadFileSaved2 } from "./fileManager2.js";
import { receiveChatFile } from "../mcp/personMessage.js";
import { onTryToConnect, onTryToConnectById } from "./tryToConnect.js";
import { onAddProject, onGetProjectList, onRenameProject, onReorderProjectList, onRemoveProjectsFromList, onRemoveProjects } from "./projectList.js";
import { onGetProjectJson, onGetWorkflow, onProjectOperation, onUpdateProjectDescription, onUpdateProjectROStatus, onCleanComponent } from "./projectController.js";
import { onOpenFile } from "./rapid.js";
import { saveEditorFile as onSaveFile } from "../mcp/editorSave.js";
import { sourceInput } from "../mcp/sourceInput.js";
import { fileManagerEdit } from "../mcp/fileManagerEdit.js";
import { onAddHost, onCopyHost, onGetHostList, onUpdateHost, onRemoveHost } from "./remoteHost.js";
import { onGetJobSchedulerList, onGetJobSchedulerLabelList } from "./jobScheduler.js";
import { validateComponents } from "../core/validateComponents.js";
import {
  onCreateNode,
  onUpdateComponent,
  onUpdateComponentPos,
  onRemoveNode,
  onAddInputFile,
  onAddOutputFile,
  onRenameInputFile,
  onRenameOutputFile,
  onToggleInputFileMandatory,
  onToggleOutputFileForceCopy,
  onAddLink,
  onAddFileLink,
  onRemoveInputFile,
  onRemoveOutputFile,
  onRemoveLink,
  onRemoveAllLink,
  onRemoveFileLink,
  onRemoveAllFileLink,
  onGetEnv,
  onUpdateEnv,
  onGetWebhook,
  onUpdateWebhook,
  onPasteComponent
} from "./workflowEditor.js";
import { onAddJobScriptTemplate, onUpdateJobScriptTemplate, onRemoveJobScriptTemplate, onGetJobScriptTemplates } from "./jobScript.js";
import { onGetResultFiles } from "./resultFiles.js";
import { sendTaskStateList, sendComponentTree, sendWorkflow, sendProjectJson } from "./senders.js";
import { getLogger, notifyUser } from "../logSettings.js";
import {
  onCreateNewRemoteFile,
  onCreateNewRemoteDir,
  onRequestRemoteConnection,
  onGetRemoteGfarmFileList,
  onGetRemoteFileList,
  onGetRemoteSNDContents,
  onRemoteDownload,
  onRenameRemoteFile,
  onRemoveRemoteFile,
  onCreateNewGfarmDir,
  onRemoveGfarmFile,
  onRenameGfarmFile,
  onGetRemoteGfarmTarFileList,
  onGetGfarmXattr
} from "./remoteFileBrowser.js";
import { aboutWheel } from "../core/versionInfo.js";
import { onImportProject, onExportProject } from "./projectArchive.js";
import { onExportComponent, onImportComponent } from "./componentArchive.js";
import { getTempdRoot } from "../core/tempd.js";
import { removeParentDirsOfClient } from "../core/global.js";

const registerHandlers = (socket, Siofu)=>{
  socket.on("disconnect", ()=>{
    removeParentDirsOfClient(socket.id);
  });

  //
  //read information
  //
  socket.on("getComponentTree", sendComponentTree);
  socket.on("getTaskStateList", sendTaskStateList);

  //
  //projectController
  //
  socket.on("projectOperation", onProjectOperation.bind(null, socket.id));

  //
  //workflow editor
  //
  //create
  socket.on("createNode", onCreateNode);
  socket.on("addInputFile", onAddInputFile);
  socket.on("addOutputFile", onAddOutputFile);
  socket.on("addLink", onAddLink);
  socket.on("addFileLink", onAddFileLink);
  //read
  socket.on("getEnv", onGetEnv);
  socket.on("getWebhook", onGetWebhook);
  //update
  socket.on("renameInputFile", onRenameInputFile);
  socket.on("renameOutputFile", onRenameOutputFile);
  socket.on("toggleInputFileMandatory", onToggleInputFileMandatory);
  socket.on("toggleOutputFileForceCopy", onToggleOutputFileForceCopy);
  socket.on("updateComponent", onUpdateComponent);
  socket.on("updateComponentPos", onUpdateComponentPos);
  socket.on("updateEnv", onUpdateEnv);
  socket.on("updateWebhook", onUpdateWebhook);
  socket.on("pasteComponent", onPasteComponent);
  //delete
  socket.on("removeNode", onRemoveNode);
  socket.on("removeInputFile", onRemoveInputFile);
  socket.on("removeOutputFile", onRemoveOutputFile);
  socket.on("removeLink", onRemoveLink);
  socket.on("removeAllLink", onRemoveAllLink);
  socket.on("removeFileLink", onRemoveFileLink);
  socket.on("removeAllFileLink", onRemoveAllFileLink);
  socket.on("cleanComponent", onCleanComponent.bind(null, socket.id));

  //
  //filemanager
  ///
  const uploader = new Siofu();
  uploader.listen(socket);
  uploader.dir = getTempdRoot();
  uploader.on("start", (event)=>{
    const projectRootDir = event.file.meta.projectRootDir;
    getLogger(projectRootDir).debug("upload request recieved", event.file.name);
  });
  uploader.on("saved", async (event)=>{
    if (event.file.meta.sourceRequest !== undefined) return sourceInput.receive(socket, event.file);
    if (event.file.meta.chatFile !== undefined) return receiveChatFile(event, socket, onUploadFileSaved);
    //Handle component import uploads specially
    if (event.file.meta.isComponentImport) {
      if (!event.file.success) {
        notifyUser(event.file.meta.projectRootDir, "component import upload failed", event.file.name);
        return;
      }
      //Call importComponent with the uploaded file path
      const { projectRootDir, targetParentID, pos } = event.file.meta;
      try {
        const newComponentID = await onImportComponent(event.file.pathName, projectRootDir, targetParentID, pos);
        getLogger(projectRootDir).info("component imported successfully", newComponentID);

        //Send updates to client
        await sendProjectJson(projectRootDir);
        await sendComponentTree(projectRootDir, projectRootDir);

        //Get the parent component directory and send workflow update
        const getComponentDir = (await import("../core/componentJsonIO.js")).getComponentDir;
        const parentDir = await getComponentDir(projectRootDir, targetParentID, true);
        await sendWorkflow(null, projectRootDir, parentDir);
      } catch (e) {
        notifyUser(projectRootDir, "component import failed", e);
      }
      return;
    }
    if (typeof event.file.meta.projectRootDir !== "string") {
      return onUploadFileSaved2(event);
    }
    return onUploadFileSaved(event, socket);
  });
  uploader.on("error", (event)=>{
    const projectRootDir = event.file.meta.projectRootDir;
    notifyUser(projectRootDir, "file upload failed", event.file && event.file.name, event.error);
  });
  //create
  socket.on("createNewFile", fileManagerEdit("createNewFile", onCreateNewFile, null));
  socket.on("createNewDir", fileManagerEdit("createNewDir", onCreateNewDir, null));
  //read
  socket.on("getFileList", onGetFileList);
  socket.on("getSNDContents", onGetSNDContents);
  socket.on("download", onDownload);
  socket.on("downloadFullLog", onDownloadFullLog);
  //update
  socket.on("renameFile", fileManagerEdit("renameFile", onRenameFile, false));
  socket.on("commitFiles", fileManagerEdit("commitFiles", onCommitFiles, false));
  //delete
  socket.on("removeFile", fileManagerEdit("removeFile", onRemoveFile, false));
  socket.on("removeDownloadFile", onRemoveDownloadFile);
  //
  //rapid (to be merged with filemanager handlers)
  //
  //update
  socket.on("saveFile", onSaveFile);
  socket.on("openFile", onOpenFile.bind(null, socket.id));

  //
  //remote file browser
  //
  //create
  socket.on("createNewRemoteFile", onCreateNewRemoteFile);
  socket.on("createNewRemoteDir", onCreateNewRemoteDir);
  socket.on("createGfarmDir", onCreateNewGfarmDir);
  //read
  socket.on("getRemoteGfarmFileList", onGetRemoteGfarmFileList);
  socket.on("getRemoteFileList", onGetRemoteFileList);
  socket.on("getRemoteSNDContents", onGetRemoteSNDContents);
  socket.on("downloadRemote", onRemoteDownload);
  socket.on("getRemoteGfarmTarFileList", onGetRemoteGfarmTarFileList);
  socket.on("getGfarmXattr", onGetGfarmXattr);
  //update
  socket.on("renameRemoteFile", onRenameRemoteFile);
  socket.on("renameGfarmFile", onRenameGfarmFile);
  //delete
  socket.on("removeRemoteFile", onRemoveRemoteFile);
  socket.on("removeGfarmFile", onRemoveGfarmFile);

  //
  //projectList
  //
  //create
  socket.on("addProject", onAddProject.bind(null, socket));
  socket.on("importProject", onImportProject.bind(null, socket.id));
  //read
  socket.on("getProjectList", onGetProjectList.bind(null, socket));
  socket.on("renameProject", onRenameProject.bind(null, socket));
  socket.on("exportProject", onExportProject);
  socket.on("exportComponent", onExportComponent);
  socket.on("importComponent", onImportComponent);
  //update
  socket.on("reorderProjectList", onReorderProjectList.bind(null, socket));
  //delete
  socket.on("removeProjectsFromList", onRemoveProjectsFromList.bind(null, socket));
  socket.on("removeProjects", onRemoveProjects.bind(null, socket));

  //
  //projectFiles
  //read
  socket.on("getProjectJson", onGetProjectJson);
  socket.on("getWorkflow", onGetWorkflow.bind(null, socket.id));
  //update
  socket.on("updateProjectDescription", onUpdateProjectDescription);
  socket.on("updateProjectROStatus", onUpdateProjectROStatus);

  //
  //remotehost
  //
  //create
  socket.on("addHost", onAddHost.bind(null, socket));
  socket.on("copyHost", onCopyHost.bind(null, socket));
  //read
  socket.on("getHostList", onGetHostList);
  //update
  socket.on("updateHost", onUpdateHost.bind(null, socket));
  //delete
  socket.on("removeHost", onRemoveHost.bind(null, socket));

  //
  //JobScheduler
  //
  //read
  socket.on("getJobSchedulerList", onGetJobSchedulerList);
  socket.on("getJobSchedulerLabelList", onGetJobSchedulerLabelList);

  //
  //JobScriptTemplate
  //
  //create
  socket.on("addJobScriptTemplate", onAddJobScriptTemplate.bind(null, socket));
  //read
  socket.on("getJobscriptTemplates", onGetJobScriptTemplates.bind(null, socket));
  //update
  socket.on("updateJobScriptTemplate", onUpdateJobScriptTemplate.bind(null, socket));
  //delete
  socket.on("removeJobScriptTemplate", onRemoveJobScriptTemplate.bind(null, socket));

  //
  //result files (read only)
  //
  socket.on("getResultFiles", onGetResultFiles.bind(null, socket.id));

  //auxiliary
  socket.on("tryToConnect", onTryToConnect.bind(null, socket.id));
  socket.on("tryToConnectById", onTryToConnectById.bind(null, socket.id));
  socket.on("requestRemoteConnection", onRequestRemoteConnection.bind(null, socket));
  socket.on("aboutWheel", aboutWheel);
  socket.on("checkComponents", async (projectRootDir, parentComponentID, ack)=>{
    const rt = await validateComponents(projectRootDir, parentComponentID);
    ack(rt);
  });

  //
  //deprecated APIs which are left for DEBUG
  //
  socket.on("runProject", (clientID, projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] runProject API is no longer available");
  });
  socket.on("pauseProject", (projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] pauseProject API is no longer available");
  });
  socket.on("stopProject", (projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] stopProject API is no longer available");
  });
  socket.on("cleanProject", (clientID, projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] cleanProject API is no longer available");
  });
  socket.on("saveProject", (projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] saveProject API is no longer available");
  });
  socket.on("revertProject", (clientID, projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] revertProject API is no longer available");
  });
  socket.on("updateNode", (projectRootDir)=>{
    getLogger(projectRootDir).error("[deprecated] updateNode API is no longer available");
  });
};

export {
  registerHandlers
};
