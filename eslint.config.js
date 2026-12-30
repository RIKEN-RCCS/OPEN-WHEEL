"use strict";
import js from "@eslint/js";
import globals from "globals";
import stylistic from "@stylistic/eslint-plugin";
import jsdoc from "eslint-plugin-jsdoc";
import n from "eslint-plugin-n";
import chaiFriendly from "eslint-plugin-chai-friendly";
import vue from "eslint-plugin-vue";
import vueParser from "vue-eslint-parser";
import jsonc from "eslint-plugin-jsonc";
import jsoncParser from "jsonc-eslint-parser";

const jsdocRules = {
  "jsdoc/require-jsdoc": ["warn", { enableFixer: false }],
  "jsdoc/require-param": ["warn", { enableFixer: false }],
  "jsdoc/require-param-description": "warn",
  "jsdoc/require-param-name": "warn",
  "jsdoc/require-param-type": "warn",
  "jsdoc/require-hyphen-before-param-description": [
    "warn",
    "always"
  ],
  "jsdoc/require-returns": "warn",
  "jsdoc/require-returns-check": "error"
};

const styleRules = {
  "arrow-body-style": ["error", "always"],
  "@stylistic/no-trailing-spaces": "error",
  "@stylistic/arrow-spacing": [
    "error",
    {
      after: false,
      before: false
    }],
  "@stylistic/comma-dangle": [
    "error",
    "never"
  ],
  "@stylistic/spaced-comment": [
    "error",
    "never"
  ],
  "@stylistic/lines-around-comment": [
    "error",
    {
      beforeBlockComment: true,
      afterBlockComment: false,
      beforeLineComment: false,
      afterLineComment: false,
      allowBlockStart: true
    }
  ],
  "@stylistic/lines-between-class-members": [
    "error",
    "always",
    {
      exceptAfterSingleLine: true
    }
  ],
  "@stylistic/newline-per-chained-call": [
    "error",
    {
      ignoreChainWithDepth: 2
    }
  ],
  "@stylistic/padded-blocks": [
    "error",
    "never"
  ],
  "@stylistic/brace-style": [
    "error",
    "1tbs",
    {
      allowSingleLine: true
    }
  ],
  "@stylistic/padding-line-between-statements": [
    "error",
    {
      blankLine: "any",
      prev: [
        "const",
        "let",
        "var"
      ],
      next: "*"
    },
    {
      blankLine: "always",
      prev: "*",
      next: [
        "class",
        "do",
        "for",
        "function",
        "switch",
        "try",
        "while"
      ]
    },
    {
      blankLine: "any",
      prev: [
        "const",
        "let",
        "var",
        "for",
        "while",
        "do",
        "block-like",
        "multiline-block-like"
      ],
      next: [
        "block-like",
        "do",
        "for",
        "multiline-block-like",
        "switch",
        "try",
        "while"
      ]
    }
  ]
};

export default [
  js.configs.recommended,
  jsdoc.configs["flat/recommended"],
  stylistic.configs["disable-legacy"],
  ...vue.configs["flat/recommended"],
  ...jsonc.configs["flat/recommended-with-json"],
  {
    files: ["**/*.json"],
    languageOptions: {
      parser: jsoncParser
    }
  },
  stylistic.configs.customize({
    indent: 2,
    quotes: "double",
    semi: true,
    arrowParens: true
  }),
  {
    ignores: ["node_modules/", "server/app/public/", "documentMD/", "server/app/db/version.json", "server/coverage/", "test/coverage-output/", "test/playwright-results/", "test/playwright-report/", "test/playwright-ct-results/", "test/playwright-ct-report/"]
  },
  {
    files: ["client/**/*.js", "client/**/*.vue"],
    languageOptions: {
      globals: {
        ...globals.browser
      }
    }
  },
  {
    files: ["client/src/**/*.vue"],
    languageOptions: {
      parser: vueParser
    },
    plugins: {
      vue
    }
  },
  {
    files: ["client/test/**/*.js", "client/vitest.config.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.nodeBuiltin,
        ...globals.node
      },
      sourceType: "module"
    }
  },
  {
    files: ["server/app/**/*.js", "server/bin/*.js"],
    plugins: {
      n
    },
    languageOptions: {
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node
      },
      sourceType: "module"
    }
  },
  {
    //shared by the server and the signer page
    files: ["server/app/agent_relay/core/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node
      },
      sourceType: "module"
    }
  },
  {
    //code of pages, served or written into a page by the server
    files: ["server/app/agent_relay/badge.js", "server/app/agent_relay/core/browser/*.mjs", "server/app/mcp/reviewUI.js", "server/app/mcp/tokenLink.js", "server/app/mcp/tokenUI.js"],
    languageOptions: {
      globals: {
        ...globals.browser
      },
      sourceType: "module"
    }
  },
  {
    files: ["common/*.cjs"],
    plugins: {
      n
    },
    languageOptions: {
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node
      },
      sourceType: "commonjs"
    },
    rules: {
      "n/exports-style": [
        "error",
        "module.exports"
      ]
    }
  },
  {
    files: ["server/test/**/*.js"],
    plugins: {
      n,
      chaiFriendly
    },
    languageOptions: {
      sourceType: "module",
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node,
        ...globals.mocha
      }
    }
  },
  {
    files: ["server/test/**/*.cjs"],
    plugins: {
      n,
      chaiFriendly
    },
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node,
        ...globals.mocha
      }
    }
  },
  {
    files: ["test/**/*.js"],
    plugins: {
      chaiFriendly
    },
    languageOptions: {
      sourceType: "module",
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node,
        ...globals.mocha
      }
    }
  },
  {
    files: ["test/**/*.cjs"],
    plugins: {
      chaiFriendly
    },
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.nodeBuiltin,
        ...globals.node,
        ...globals.mocha
      }
    }
  },
  {
    files: ["*.js", "**/*.js", "**/*.vue", "**/*.ts"],
    plugins: {
      "@stylistic": stylistic,
      jsdoc
    },
    linterOptions: {
      reportUnusedDisableDirectives: true
    },
    rules: {
      ...styleRules,
      ...jsdocRules,
      "vue/multi-word-component-names": "off",
      "vue/valid-v-slot": ["error", {
        allowModifiers: true
      }],
      "vue/require-explicit-emits": "error",
      "no-nested-ternary": "off",
      "no-param-reassign": "warn",
      "camelcase": [
        "error",
        {
          properties: "never"
        }
      ],
      "eqeqeq": [
        "error",
        "always",
        {
          null: "ignore"
        }
      ],
      "func-style": [
        "error",
        "declaration",
        {
          allowArrowFunctions: true
        }
      ],
      "no-use-before-define": [
        "error",
        {
          functions: false
        }
      ],
      "no-warning-comments": "warn",
      "require-unicode-regexp": "off"
    }
  },
  {
    //the names of the arguments of MCP tools have underscores
    files: ["server/app/mcp/tools/*.js"],
    rules: {
      camelcase: [
        "error",
        {
          properties: "never",
          allow: ["^[a-z]+(_[a-z]+)+$"]
        }
      ]
    }
  }
];
