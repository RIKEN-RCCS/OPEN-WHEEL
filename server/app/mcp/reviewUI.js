/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
const list = document.querySelector("section");
const statusLine = document.querySelector("[role=status]");
//Absent when WHEEL login is on: the login itself is the permission then.
const tokenField = document.querySelector("#token");
const labels = { create: "追加", update: "変更", delete: "削除" };
async function call(decision, request) {
  const res = await fetch(location.pathname, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(tokenField ? { Authorization: "Bearer " + tokenField.value.trim() } : {})
    },
    body: JSON.stringify({ decision, request })
  });
  if (!res.ok)
    throw new Error(({ 401: tokenField ? "承認用トークンを確認してください。" : "WHEEL にログインし直してください。", 404: "処理済みか期限切れです。", 409: "設定の競合または保存エラーです。現在の設定を確認してください。" })[res.status] || "処理に失敗しました。");
  return res.json();
}
async function refresh(message = "") {
  list.replaceChildren();
  const targets = document.querySelector("#hosts");
  targets.replaceChildren();
  statusLine.textContent = "";

  try {
    const [items, { hosts }] = await Promise.all([call("list"), call("hosts")]);
    for (const { snapshot, lastResult, ...host } of hosts) {
      const row = document.createElement("div");
      const details = document.createElement("pre");
      details.textContent = JSON.stringify(host, null, 2);
      const button = document.createElement("button");
      const allowed = Boolean(snapshot.generation);
      button.textContent = allowed ? "接続許可を取り消す" : "接続を許可";
      if (!allowed && host.invalid) {
        button.disabled = true;
        button.textContent = "接続先の設定を修正してください";
      }
      button.onclick = async ()=>{
        button.disabled = true;

        try {
          await call(allowed ? "revoke" : "allow", snapshot);
          await refresh(allowed ? "接続許可を取り消しました。" : "接続を許可しました。");
        } catch (err) {
          statusLine.textContent = err.message;
        }
      };
      row.append(details);
      if (allowed) {
        const result = document.createElement("p");
        const messages = {
          connected: "直近の認証に成功しました。",
          failed: "接続に失敗しました。接続先とホスト鍵、ssh-agent の登録状況を確認してください。",
          cancelled: "認証を取り消しました。"
        };
        result.textContent = messages[lastResult] ?? "この許可で完了した認証はありません。";
        row.append(result);
      }
      row.append(button);
      targets.append(row);
    }
    statusLine.textContent = message + " 承認待ち " + items.length + " 件";

    for (const item of items) {
      const card = document.createElement("article");
      function add(tag, text) {
        const node = document.createElement(tag);
        node.textContent = text;
        card.append(node);
        return node;
      }
      add("h2", labels[item.action] + " · 期限 " + new Date(item.expires).toLocaleTimeString());

      for (const [label, value] of [["現在", item.before], ["申請内容", item.after]]) {
        if (value) {
          add("strong", label);
          add("pre", JSON.stringify(value, null, 2));
        }
      }
      for (const [decision, label] of [["reject", "却下"], ["approve", "承認して適用"]]) {
        add("button", label).onclick = async ()=>{
          card.querySelectorAll("button").forEach((b)=>{
            b.disabled = true;
          });

          try {
            await call(decision, item.request);
            await refresh(decision === "approve" ? "適用しました。" : "却下しました。");
          } catch (err) {
            statusLine.textContent = err.message;
          }
        };
      }
      list.append(card);
    }
  } catch (err) {
    statusLine.textContent = err.message;
  }
}
document.querySelector("#refresh").onclick = ()=>{
  return refresh();
};
if (!tokenField)
  await refresh();
