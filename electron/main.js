import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../server/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let mainWindow = null;
let server = null;
let serverBaseUrl = null;

function readFlag(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1] ?? null;
}

function initialRepoFromArgs() {
  return readFlag(process.argv, "--repo") ?? process.env.INLINE_CHAT_REPO ?? "";
}

function initialPathFromArgs() {
  const tool = readFlag(process.argv, "--tool");
  if (tool === "paper" || process.argv.includes("--paper")) return "/paper";
  return "/";
}

async function startInlineChatServer() {
  if (server) return;
  server = await startServer({
    repoRoot: app.getPath("home"),
    port: 0,
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to resolve inline-chat server address.");
  }
  serverBaseUrl = `http://127.0.0.1:${address.port}`;
}

function reviewUrl({ pathname = "/", repo = "" } = {}) {
  const url = new URL(pathname, serverBaseUrl);
  if (repo) url.searchParams.set("repo", repo);
  return url.toString();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1020,
    minHeight: 700,
    title: "inline-chat",
    backgroundColor: "#f4fbfa",
    icon: path.join(__dirname, "../public/icon.svg"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.loadURL(reviewUrl({
    pathname: initialPathFromArgs(),
    repo: initialRepoFromArgs(),
  }));

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function chooseRepository() {
  const parent = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;
  const result = await dialog.showOpenDialog(parent, {
    title: "Open Repository",
    buttonLabel: "Open",
    properties: ["openDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
}

function sendOpenRepositoryRequest() {
  if (!mainWindow) return;
  mainWindow.webContents.send("inline-chat:open-repository");
}

function sendFindCodeRequest() {
  if (!mainWindow) return;
  mainWindow.webContents.send("inline-chat:find-code");
}

function loadTool(pathname) {
  if (!mainWindow) return;
  const currentUrl = new URL(mainWindow.webContents.getURL());
  const repo = currentUrl.searchParams.get("repo") ?? "";
  mainWindow.loadURL(reviewUrl({ pathname, repo }));
}

function buildMenu() {
  const template = [
    ...(process.platform === "darwin"
      ? [{
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      }]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "Open Repository...",
          accelerator: "CmdOrCtrl+O",
          click: sendOpenRepositoryRequest,
        },
        { type: "separator" },
        {
          label: "Code Review",
          accelerator: "CmdOrCtrl+1",
          click: () => loadTool("/"),
        },
        {
          label: "Paper Reader",
          accelerator: "CmdOrCtrl+2",
          click: () => loadTool("/paper"),
        },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { type: "separator" },
        {
          label: "Find in Code",
          accelerator: "CmdOrCtrl+F",
          click: sendFindCodeRequest,
        },
        { type: "separator" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(process.platform === "darwin"
          ? [{ type: "separator" }, { role: "front" }]
          : [{ role: "close" }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle("inline-chat:choose-repository", chooseRepository);

app.whenReady().then(async () => {
  await startInlineChatServer();
  buildMenu();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  if (server) server.close();
});
