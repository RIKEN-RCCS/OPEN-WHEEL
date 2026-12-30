/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * collab_core - plain-Japanese notices of who changed a shared document and how.
 * No WHEEL imports. The GUI shows `text`; `author`, `summary` and `revision`
 * are kept separately for a short history list.
 *
 *   describeChange(entry, { agentName, user })     one RevisionLog entry -> notice
 *   describeRejection(error, { actor, agentName, operations }) a refused agent edit -> notice
 */

//Operation names used by the MCP tools and by WHEEL's GUI handlers.
const LABELS = {
  add_component: "部品を{n}件追加",
  createNewComponent: "部品を{n}件追加",
  pasteComponent: "部品を{n}件貼り付け",
  remove_component: "部品を{n}件削除",
  removeComponent: "部品を{n}件削除",
  update_component: "部品の設定を{n}件変更",
  updateComponent: "部品の設定を{n}件変更",
  move_component: "部品を{n}件移動",
  updateComponentPos: "部品を{n}件移動",
  add_link: "接続を{n}件追加",
  addLink: "接続を{n}件追加",
  remove_link: "接続を{n}件削除",
  removeLink: "接続を{n}件削除",
  removeAllLink: "接続を削除",
  add_file_link: "ファイルの受け渡しを{n}件追加",
  addFileLink: "ファイルの受け渡しを{n}件追加",
  remove_file_link: "ファイルの受け渡しを{n}件削除",
  removeFileLink: "ファイルの受け渡しを{n}件削除",
  add_input_file: "入力ファイルを{n}件追加",
  addInputFile: "入力ファイルを{n}件追加",
  add_output_file: "出力ファイルを{n}件追加",
  addOutputFile: "出力ファイルを{n}件追加",
  remove_input_file: "入力ファイルを{n}件削除",
  removeInputFile: "入力ファイルを{n}件削除",
  remove_output_file: "出力ファイルを{n}件削除",
  removeOutputFile: "出力ファイルを{n}件削除",
  renameInputFile: "入力ファイル名を変更",
  renameOutputFile: "出力ファイル名を変更",
  toggleInputFileMandatory: "入力ファイルの設定を変更",
  toggleOutputFileForceCopy: "出力ファイルの設定を変更",
  write_file: "ファイルを{n}件書き込み",
  saveFile: "ファイルを保存",
  uploadFile: "ファイルをアップロード",
  createNewFile: "ファイルを作成",
  createNewDir: "フォルダを作成",
  renameFile: "ファイル名を変更",
  removeFile: "ファイルを削除",
  commitFiles: "ファイルを確定",
  importComponent: "部品を{n}件読み込み",
  cleanProject: "保存した状態に戻す",
  cleanKeepingEdits: "変更を残して、実行の結果だけを消す",
  revertProject: "保存した状態に戻す",
  cleanComponent: "部品を保存した状態に戻す",
  updateEnv: "環境変数を変更",
  updateWebhook: "Webhook の設定を変更",
  project_update: "プロジェクトの情報を変更",
  renameProject: "プロジェクト名を変更",
  updateProjectDescription: "プロジェクトの説明を変更"
};

const MAX_NAME = 40;

/**Trim an agent-supplied client name to one short printable line. */
export function cleanName(name) {
  if (typeof name !== "string")
    return "";
  const flat = name.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ")
    .trim();
  return flat.length > MAX_NAME ? flat.slice(0, MAX_NAME - 1) + "…" : flat;
}

/**Who made the change, in the words the GUI shows. */
export function authorLabel(actor, { agentName, user } = {}) {
  if (typeof actor === "string" && actor.startsWith("mcp:")) {
    const name = cleanName(agentName) || actor.slice(4);
    return `エージェント ${name}`;
  }
  return cleanName(user) || "別の画面の利用者";
}

/**"部品を3件追加、接続を2件追加" from operation names, in first-seen order. */
export function summarizeOperations(ops) {
  const counts = new Map();
  for (const op of ops ?? [])
    counts.set(op, (counts.get(op) ?? 0) + 1);
  const parts = [];
  for (const [op, n] of counts) {
    const label = (LABELS[op] ?? "変更を{n}件").replace("{n}", String(n));
    if (!parts.includes(label))
      parts.push(label);
  }
  return parts.join("、");
}

function operationsOf(entry) {
  const ops = entry?.detail?.ops;
  return Array.isArray(ops) && ops.length ? ops : [entry?.op];
}

/**
 * @param {{revision:number, actor:string, op:string, at?:string, detail?:object}} entry - RevisionLog entry
 * @param {{agentName?:string, user?:string}} [who] - display names known to the caller
 * @returns {{kind:"change", actor:string, author:string, summary:string, text:string, revision:number, at:string}}
 */
export function describeChange(entry, who = {}) {
  const author = authorLabel(entry.actor, who);
  const summary = summarizeOperations(operationsOf(entry));
  return {
    kind: "change",
    actor: entry.actor,
    author,
    summary,
    revision: entry.revision,
    at: entry.at ?? new Date().toISOString(),
    text: `${author} がワークフローを変更しました（${summary}）`
  };
}

const REASONS = {
  REVISION_CONFLICT: (e)=>{
    return e.beforeStart
      ? "WHEEL の再起動前に読んだ内容にもとづくため反映されませんでした"
      : "競合のため反映されませんでした（ほかの変更が先に保存されています）";
  },
  EDIT_IN_PROGRESS: ()=>{ return "画面で編集中の部品に関わるため反映されませんでした"; },
  NOT_EDITABLE: ()=>{ return "実行中などで編集できない状態のため反映されませんでした"; },
  PROJECT_MOVED: ()=>{ return "プロジェクトが移動されたため反映されませんでした"; },
  FILE_CHANGED: ()=>{ return "画面で保存されたばかりのファイルに関わるため反映されませんでした"; },
  UNDO_INCOMPLETE: ()=>{ return "エラーで中断し、元に戻せなかったファイルがあります。ワークフローを確認してください"; }
};

/**
 * Notice for an agent edit that was refused before or during the batch.
 * Nothing was saved, so `revision` is the version that stays current.
 * @param {Error & {code?:string, currentRevision?:number}} error - rejection
 * @param {{actor:string, agentName?:string, operations?:string[], revision?:number}} context - attempt
 */
export function describeRejection(error, { actor, agentName, operations, revision } = {}) {
  const author = authorLabel(actor, { agentName });
  const reason = REASONS[error?.code]?.(error) ?? "エラーのため、すべて取り消されました（何も変更されていません）";
  const summary = summarizeOperations(operations);
  return {
    kind: "rejected",
    actor,
    author,
    summary,
    code: error?.code ?? "ERROR",
    revision: Number.isSafeInteger(error?.currentRevision) ? error.currentRevision : revision,
    at: new Date().toISOString(),
    text: `${author} の変更は${reason}`
  };
}
