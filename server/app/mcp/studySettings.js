/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * The settings file of a parameter study, for an agent that writes it as a file.
 *
 * The screen has an editor for this file; an agent has to know the format. WHEEL checks it only at
 * the start of a run and then says no more than "does not have valid JSON data". Here the same
 * schema of WHEEL is used to name what is wrong.
 */
import path from "node:path";
import Ajv from "ajv";
import getSchema from "../db/jsonSchemas.js";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { readComponentJson } from "../core/componentJsonIO.js";
import { readProjectFile } from "./places.js";

export const STUDY_GUIDE = {
  parameterFile: "Settings file in the study's own directory; a new study has 'parameterSetting.json'. Overwrite that with write_file, in a batch after the one that adds the tasks: ids in file content must be real ids, '$ref' is not replaced there.",
  example: {
    version: 2,
    targetFiles: [{ targetNode: "<id of the task inside the study>", targetName: "run.sh" }],
    params: [{ keyword: "n", type: "list", list: ["10", "20"] }, { keyword: "t", type: "min-max-step", min: 0, max: 1, step: 0.5 }]
  },
  notes: "In the target files write {{ n }} where the value goes. Without targetNode the file is one of the study itself. list takes strings; every combination of the params is one case."
};

/**For the tools that write files. In their description, because parameter descriptions do not reach the client. */
export const STUDY_POINTER = " Before you write the settings file of a PS (parameterSetting.json), see the example under PS in workflow_component_types.";

const SCHEMA = getSchema("psSettingFile");
const validate = new Ajv({ allErrors: true }).compile(SCHEMA);
const HOW = "See PS in workflow_component_types for a correct example.";

/**for people: the pointer /params/0/list becomes params[0].list */
const place = (pointer)=>{
  return pointer.slice(1).replace(/\/(\d+)/g, "[$1]")
    .replaceAll("/", ".") || "the file";
};
function sentence({ instancePath, keyword, params, message }) {
  if (keyword === "required")
    return `${instancePath ? place(instancePath) : "the file"} has no '${params.missingProperty}'`;
  if (keyword === "enum")
    return `${place(instancePath)} must be ${params.allowedValues.map((v)=>{
      return JSON.stringify(v);
    }).join(" or ")}`;
  return `${place(instancePath)} ${message}`;
}

/**What is wrong with a parsed settings file, one short sentence each. */
export function studyProblems(settings) {
  if (validate(settings))
    return [];
  const problems = [];
  const params = new Set();
  for (const error of validate.errors) {
    const inParams = /^\/params\/(\d+)/.exec(error.instancePath);
    if (inParams)
      params.add(Number(inParams[1]));
    else problems.push(sentence(error));
  }
  //Each param must fit one of several forms, and the errors come for all of them. Report only the
  //form that its type names.
  const forms = SCHEMA.properties.params.items.oneOf;
  for (const i of [...params].sort((a, b)=>{
    return a - b;
  })) {
    const param = settings.params[i];
    const form = forms.find(({ properties })=>{
      return properties.type.enum.includes(param?.type);
    });
    if (!form) {
      problems.push(`params[${i}].type must be ${forms.flatMap(({ properties })=>{
        return properties.type.enum;
      }).map((v)=>{
        return JSON.stringify(v);
      })
        .join(" or ")}`);
      continue;
    }
    const check = new Ajv({ allErrors: true }).compile(form);
    check(param);
    problems.push(...(check.errors ?? []).map((error)=>{
      return sentence({ ...error, instancePath: `/params/${i}${error.instancePath}` });
    }));
  }
  return [...new Set(problems)];
}

/**
 * WHEEL's reasons for refusing a run, with the wrong fields named for a study's settings file.
 * @param {string} root - project root
 * @param {*} detail - what WHEEL answered: for a failed validation a list of {ID, name, errors: [{message}]}
 * @returns {Promise<*>} the same, never less
 */
export async function explainRefusal(root, detail) {
  if (!Array.isArray(detail))
    return detail;
  return Promise.all(detail.map(async (entry)=>{
    if (!entry?.errors?.some?.(({ message })=>{
      return /^parameter setting file /.test(message);
    }))
      return entry;
    const found = await problemsOf(root, entry.ID).catch(()=>{
      return [];
    });
    if (found.length === 0)
      return entry;
    return { ...entry, errors: entry.errors.map((error)=>{
      return !/^parameter setting file /.test(error.message)
        ? error
        : { ...error, message: `${error.message}: ${found.join("; ")}. ${HOW}` };
    }) };
  }));
}

async function problemsOf(root, id) {
  const { componentPath } = await getProjectJson(root);
  const dir = path.resolve(root, componentPath[id]);
  const { parameterFile } = await readComponentJson(dir);
  if (typeof parameterFile !== "string")
    return ["the study's parameterFile property is not a file name"];
  const text = await readProjectFile(root, path.resolve(dir, parameterFile)).catch(()=>{
    return null;
  });
  if (text === null)
    return [`there is no file '${parameterFile}' in the study's directory`];
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (err) {
    return [`'${parameterFile}' is not JSON (${err.message})`];
  }
  return studyProblems(settings);
}
