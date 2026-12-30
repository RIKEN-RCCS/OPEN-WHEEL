/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * The part of the signer page that takes an existing key file: choose the file, ask for the
 * passphrase when the key has one, say what happened. Reading and storing: keyfile.mjs, signer.mjs.
 */
const MAX_READ = 128 * 1024; // a private key is a few kilobytes: never read a large file by mistake

const $ = (id) => {
  return document.getElementById(id);
};

/**
 *
 * @param text
 * @param cls
 */
function show(text, cls = "") {
  const el = $("import-status");
  el.hidden = !text;
  el.textContent = text;
  el.className = cls;
}

/**
 * shows or hides the passphrase field; empty in both cases
 * @param on
 */
function askPassphrase(on) {
  $("passphrase-row").hidden = !on;
  $("passphrase").value = "";
}

/**
 * @param root0
 * @param {boolean} root0.usable              false: WebCrypto is not available on this page
 * @param {() => boolean} root0.hasKey        a key is stored that would be replaced
 * @param {(text: string, passphrase: string) => Promise} root0.importKey
 */
export function wireKeyFile({ usable, hasKey, importKey }) {
  $("key-file").disabled = !usable;
  $("key-file").onchange = () => {
    askPassphrase(false);
    show("");
    $("import").disabled = !$("key-file").files.length;
  };
  $("import").onclick = async () => {
    const [file] = $("key-file").files;
    if (!file || (hasKey() && !window.confirm("今の鍵を、選んだ鍵に置き換えますか？ 今の鍵は、このブラウザーから消えます。"))) {
      return;
    }
    const passphrase = $("passphrase").value;
    $("import").disabled = true;
    show("読み込んでいます…");
    try {
      await importKey(await file.slice(0, MAX_READ).text(), passphrase);
      askPassphrase(false);
      $("key-file").value = "";
      show("読み込みました。", "ok");
    }
    catch (err) {
      if (err.code === "passphrase" || err.code === "wrong") {
        askPassphrase(true);
        $("passphrase").focus();
      }
      show(err.message, "bad");
      $("import").disabled = false;
    }
  };
  $("passphrase").onkeydown = (ev) => {
    if (ev.key === "Enter" && !ev.isComposing) {
      $("import").click();
    }
  };
}
