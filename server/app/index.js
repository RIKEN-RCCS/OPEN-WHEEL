/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See Licensethe project root for the license information.
 */
import path from "path";
import fs from "fs-extra";
import cors from "cors";
import express from "express";
import { IpFilter } from "express-ipfilter";
import passport from "passport";
import session from "express-session";
import connectSqlite3 from "connect-sqlite3";
import { ensureLoggedIn } from "connect-ensure-login";
import asyncHandler from "express-async-handler";
import cookieParser from "cookie-parser";
import Siofu from "socketio-file-upload";
import { createServer as createHTTPServer } from "http";
import { createServer as createHTTPSServer } from "https";
import { Server as SocketIOServer } from "socket.io";
import { port, projectList, keyFilename, certFilename, useHttp, acceptAddress, enableAuth, enableWebApi } from "./db/db.js";
import { reconcileProjectStates } from "./core/startupReconciliation.js";
import { onWorkflowScreenConnected } from "./handlers/projectController.js";
import { getLogger } from "./logSettings.js";
import { survivesClosedOutput } from "./mcp/closedOutput.js";
import { registerHandlers } from "./handlers/registerHandlers.js";
import { registerChangeOrigin } from "./mcp/changeNotice.js";
import { registerUnfinishedBatch } from "./mcp/unfinishedBatch.js";
import { registerEditHold } from "./mcp/editHold.js";
import { registerPersonMessage } from "./mcp/personMessage.js";
import { baseURL, setSio } from "./core/global.js";
import { tempdRoot } from "./core/tempd.js";
import { aboutWheel } from "./core/versionInfo.js";
import { hasEntry, hasCode, hasRefreshToken, storeCode, acquireAccessToken, getURLtoAcquireCode, getRemotehostIDFromState } from "./core/webAPI.js";
import checkAllCommands from "./core/commandCheck.js";
import { applySocketGuards, requireLogin } from "./core/socketAuth.js";
import { mountLocalOnly } from "./mcp/localOnly.js";
import { mountPages } from "./mcp/pageScripts.js";
import { mountAgentRelay } from "./agent_relay/mount.js";
import { mountMcp } from "./mcp/index.js";
import { mountMcpTokens } from "./mcp/userTokens.js";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SQLiteStore = connectSqlite3(session);
import { randomBytes } from "node:crypto";
const secret = randomBytes(32).toString("hex");
const sessionDBFilename = "session.db";
const sessionDBDir = process.env.WHEEL_SESSION_DB_DIR || path.resolve(__dirname, "db");

//setup logger
const logger = getLogger();
process.on("unhandledRejection", logger.debug.bind(logger));
process.on("uncaughtException", logger.debug.bind(logger));
survivesClosedOutput();

//check for essential commands
if (!await checkAllCommands()) {
  process.exit(1);
}

if (process.env.WHEEL_CLEAR_SESSION_DB) {
  try {
    fs.removeSync(path.resolve(sessionDBDir, sessionDBFilename));
  } catch (e) {
    logger.debug("remove session DB failed", e);
  }
}

/*
 * setup express, socketIO
 */

const app = express();
const address = acceptAddress;

const server = useHttp
  ? createHTTPServer(app)
  : createHTTPSServer({
      key: fs.readFileSync(keyFilename),
      cert: fs.readFileSync(certFilename)
    }, app);

const sio = new SocketIOServer(server, { path: path.normalize(`${baseURL}/socket.io/`) });
setSio(sio);

//
//do not call log functions above this line !!
//
aboutWheel();

//port number
const defaultPort = useHttp ? 80 : 443;
let portNumber = port || defaultPort;
portNumber = portNumber > 0 ? portNumber : defaultPort;
//middlewares
//Socket.IO bypasses express middlewares, so the same guards are applied to it as well
const socketGuards = [];
if (address) {
  const ips = [address];
  const ipFilter = IpFilter(ips, { mode: "allow", logF: logger.debug.bind(logger) });
  app.use(ipFilter);
  socketGuards.push(ipFilter);
}

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(Siofu.router);
const sessionMiddleware = session({
  secret,
  resave: false,
  saveUninitialized: false,
  store: new SQLiteStore({ db: sessionDBFilename, dir: sessionDBDir })
});
app.use(sessionMiddleware);

if (enableAuth) {
  app.use(passport.initialize());
  app.use(passport.session());
  app.use(passport.authenticate("session"));
  socketGuards.push(sessionMiddleware, passport.initialize(), passport.session(), requireLogin);
}
applySocketGuards(sio, socketGuards);
mountLocalOnly(app, baseURL);
await mountAgentRelay(app, server, baseURL, { enableAuth, useHttp, port: portNumber, acceptAddress });
mountMcp(app, baseURL, { enableAuth });
mountMcpTokens(app, baseURL, { enableAuth });

//global socket IO handler
sio.on("connection", (socket)=>{
  const projectRootDir = socket.handshake.auth.projectRootDir;
  if (typeof projectRootDir === "string") {
    socket.join(projectRootDir);
    //resume the monitoring of the jobs if the project is holding (holding state: a project whose jobs were monitored when the server stopped)
    onWorkflowScreenConnected(socket.id, projectRootDir).catch((e)=>{
      logger.error("resuming the job check of the holding project failed", e);
    });
  } else {
    socket.join("default");
  }
  socket.prependAny((eventName, ...args)=>{
    if (eventName.startsWith("siofu")) {
      return;
    }
    //get callback argument
    const cb = args.pop();

    //this must go to trace level(file only, never go to console)
    logger.debug(`[socketIO API] ${eventName} received.`);
    //sanity check for ack
    if (typeof cb !== "function") {
      throw new Error("socketIO API must be called with call back function");
    }
  });
  registerHandlers(socket, Siofu);
  registerChangeOrigin(socket);
  registerUnfinishedBatch(socket);
  registerEditHold(socket);
  registerPersonMessage(socket);
});

//routing
const router = express.Router();
mountPages(router);
router.use(express.static(path.resolve(__dirname, "public"), { index: false }));
logger.info(`${tempdRoot} is used as static content directory`);
logger.info("DEBUG: About to set up static routes...");
const filesAfterLogin = (name)=>{
  const serve = express.static(path.resolve(tempdRoot, name), { index: false });
  return (req, res, next)=>{
    if (enableAuth && !req.isAuthenticated()) {
      next();
      return;
    }
    serve(req, res, next);
  };
};
router.use(filesAfterLogin("viewer"));
router.use(filesAfterLogin("download"));
router.use(filesAfterLogin("exportProject"));
router.use("/exportComponent", filesAfterLogin("exportComponent"));
logger.info("DEBUG: Static routes configured, setting up web API routes...");
if (enableWebApi) {
  router.use(asyncHandler(async (req, res, next)=>{
    if (!req.query.code) {
      if (req.query.error) {
        logger.debug("failed to get authorization code", req.query);
      }
      logger.trace("not with code");
      next();
      return;
    }
    const state = req.query.state;
    if (!req.query.state) {
      logger.debug("state is not set");
    }
    const remotehostID = getRemotehostIDFromState(state);
    if (!hasEntry(remotehostID)) {
      logger.debug(`we have not started authorization process for ${remotehostID}`);
      next();
      return;
    }
    if (hasRefreshToken(remotehostID)) {
      logger.debug(`we already have refresh token for ${remotehostID}`);
      next();
      return;
    }
    //state, session-stateなどのクエリパラメータがauthに保存していたものと一致するかチェックする必要あり
    const rt = storeCode(remotehostID, req.query.code);
    if (!rt) {
      logger.trace(`request does not include authorization code: ${remotehostID}`);
    }
    await acquireAccessToken(remotehostID);
    next();
  }));
}

const routes = {
  home: await import("./routes/home.js"),
  workflow: await import("./routes/workflow.js"),
  login: await import("./routes/login.js"),
  viewer: await import("./routes/viewer.js")
};

logger.info("DEBUG: Routes imported successfully");

let checkLoggedIn = (req, res, next)=>{
  next();
};

if (enableAuth) {
  checkLoggedIn = ensureLoggedIn ("/login");
  router.route("/login").get(routes.login.get)
    .post(routes.login.post);
}
router.get("/", checkLoggedIn, routes.home.default);
router.get("/home", checkLoggedIn, routes.home.default);
router.route("/workflow").get(checkLoggedIn, routes.workflow.get)
  .post(checkLoggedIn, routes.workflow.post);
router.route("/graph").get(checkLoggedIn, routes.workflow.get)
  .post(checkLoggedIn, routes.workflow.post);
router.route("/list").get(checkLoggedIn, routes.workflow.get)
  .post(checkLoggedIn, routes.workflow.post);
router.route("/editor").get(checkLoggedIn, routes.workflow.get)
  .post(checkLoggedIn, routes.workflow.post);
router.route("/viewer").get(checkLoggedIn, routes.viewer.get)
  .post(checkLoggedIn, routes.viewer.post);

if (enableWebApi) {
  router.get("/webAPIauth", asyncHandler(async (req, res)=>{
    const projectRootDir = req.cookies.rootDir;
    if (!projectRootDir) {
      logger.warn("web authentication required without projectRootDir");
      return;
    }
    const remotehostID = req.query.remotehostID;
    if (hasEntry(remotehostID)) {
      logger.debug(`${remotehostID} found in authDB`);
      if (hasCode(remotehostID)) {
        logger.debug(`${remotehostID} already has code`);
        if (hasRefreshToken(remotehostID)) {
          logger.debug(`try to get access token for ${remotehostID}`);
        }
        res.redirect("/workflow");
        return;
      }
    }

    const referer = new URL(req.get("Referer"));
    const redirectURI = `${referer.origin}${referer.pathname}`;
    const url = await getURLtoAcquireCode(remotehostID, redirectURI);
    res.redirect(url);
  }));
}

logger.info("DEBUG: About to call app.use(baseURL, router)...");
app.use(baseURL, router);
logger.info("DEBUG: Routes configured, setting up error handlers...");

//handle 404 not found
app.use((req, res, next)=>{
  logger.debug("404 not found", req.url);
  res.status(404).send("reqested page is not found");
  next();
});
//error handler
app.use((err, req, res, next)=>{
  logger.trace("http(s) handler err", err);
  //render the error page
  logger.debug("server error", err);
  res.status(err.status || 500);
  res.send("something broken!");
  next();
});

logger.info("DEBUG: Error handlers configured, checking projects...");
//check each project has running job or not, and reconcile stale states left by a previous process
logger.info("About to check projects for running jobs...");
await reconcileProjectStates(projectList);

logger.info("Projects checked, about to start server...");
//Listen on provided port, on all network interfaces.
logger.info("Starting server on port", portNumber);
server.listen(portNumber, process.env.WHEEL_LISTEN_ADDRESS);
server.on("error", onError);
server.on("listening", onListening);
process.on("SIGINT", ()=>{
  if (logger) {
    logger.info("WHEEL will shut down because Control-C pressed");
  } else {
    console.log("WHEEL will shut down because Control-C pressed");
  }
  process.exit();
});

/**
 * Event listener for HTTP server "error" event.
 * @param {Error} error - exception raised from http(s) server
 */
function onError(error) {
  if (error.syscall !== "listen") {
    throw error;
  }
  const bind = typeof port === "string" ? `Pipe ${port}` : `Port ${port}`;
  //handle specific listen errors with friendly messages
  switch (error.code) {
    case "EACCES":
      logger.error(`${bind} requires elevated privileges`);
      process.exit(1);
      break;
    case "EADDRINUSE":
      logger.error(`${bind} is already in use`);
      process.exit(1);
      break;
    default:
      throw error;
  }
}

/**
 * Event listener for HTTP server "listening" event.
 */
function onListening() {
  const addr = server.address();
  const bind = typeof addr === "string"
    ? `pipe ${addr}`
    : `port ${addr.port}`;
  logger.info(`Listening on ${bind}`);
}
